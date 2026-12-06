import { QrScanRecord, SavedSignature, ScanDocument } from '../types/scanner';

const DB_NAME = 'scandesk_vault_db';
const DB_VERSION = 2;
const STORE_DOCS = 'documents';
const STORE_SIGS = 'signatures';
const STORE_QRS = 'qr_history';
const STORE_ASSETS = 'assets';
const IDB_ASSET_PREFIX = 'idb-asset://';

interface AssetRecord {
  key: string;
  blob: Blob;
}

// In-memory Blob <-> ObjectURL registries so repeat saves skip base64 re-encoding
const assetUrlToBlob = new Map<string, Blob>();
const assetKeyToUrl = new Map<string, string>();
const persistedDocVersions = new Map<string, number>();

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_DOCS)) {
        db.createObjectStore(STORE_DOCS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_SIGS)) {
        db.createObjectStore(STORE_SIGS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_QRS)) {
        db.createObjectStore(STORE_QRS, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(STORE_ASSETS)) {
        db.createObjectStore(STORE_ASSETS, { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const commaIdx = dataUrl.indexOf(',');
    if (commaIdx === -1) return null;
    const header = dataUrl.slice(0, commaIdx);
    const body = dataUrl.slice(commaIdx + 1);
    const mimeMatch = header.match(/data:([^;]+)/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';

    if (header.includes(';base64')) {
      const binary = atob(body);
      const len = binary.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(body)], { type: mime });
  } catch {
    return null;
  }
}

async function resolveBlobForSource(src: string): Promise<Blob | null> {
  if (!src) return null;
  const cached = assetUrlToBlob.get(src);
  if (cached) return cached;
  if (src.startsWith('data:image/')) {
    return dataUrlToBlob(src);
  }
  if (src.startsWith('blob:')) {
    try {
      const res = await fetch(src);
      if (res.ok) return await res.blob();
    } catch {
      return null;
    }
  }
  return null;
}

function getOrCreateObjectUrl(key: string, blob: Blob): string {
  const existing = assetKeyToUrl.get(key);
  if (existing) return existing;
  const objUrl = URL.createObjectURL(blob);
  assetKeyToUrl.set(key, objUrl);
  assetUrlToBlob.set(objUrl, blob);
  return objUrl;
}

async function readAllFromStore<T>(storeName: string): Promise<T[]> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve((req.result as T[]) || []);
    req.onerror = () => reject(req.error);
  });
}

async function replaceStoreItems<T extends { id: string }>(
  storeName: string,
  items: T[]
): Promise<void> {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function serializeDocumentWithBlobs(doc: ScanDocument): Promise<{
  serializedDoc: ScanDocument;
  blobsToWrite: AssetRecord[];
}> {
  const blobsToWrite: AssetRecord[] = [];
  const dedupSrcToKey = new Map<string, string>();

  const packUrl = async (src: string, slotKey: string): Promise<string> => {
    if (!src || src.startsWith('/')) return src;
    if (src.startsWith(IDB_ASSET_PREFIX)) return src;
    const prevKey = dedupSrcToKey.get(src);
    if (prevKey) {
      return `${IDB_ASSET_PREFIX}${prevKey}`;
    }
    const blob = await resolveBlobForSource(src);
    if (!blob) return src;
    dedupSrcToKey.set(src, slotKey);
    blobsToWrite.push({ key: slotKey, blob });
    return `${IDB_ASSET_PREFIX}${slotKey}`;
  };

  const packedPages = await Promise.all(
    doc.pages.map(async (pg) => {
      const originalUrl = await packUrl(pg.originalUrl, `${doc.id}::${pg.id}::orig`);
      const croppedUrl = await packUrl(pg.croppedUrl, `${doc.id}::${pg.id}::crop`);
      const processedUrl = await packUrl(pg.processedUrl, `${doc.id}::${pg.id}::proc`);
      return {
        ...pg,
        originalUrl,
        croppedUrl,
        processedUrl,
      };
    })
  );

  return {
    serializedDoc: { ...doc, pages: packedPages },
    blobsToWrite,
  };
}

function hydrateDocumentWithBlobs(
  doc: ScanDocument,
  assetMap: Map<string, Blob>
): ScanDocument {
  const unpack = (val: string): string => {
    if (!val || !val.startsWith(IDB_ASSET_PREFIX)) return val;
    const key = val.slice(IDB_ASSET_PREFIX.length);
    const blob = assetMap.get(key);
    if (!blob) return '';
    return getOrCreateObjectUrl(key, blob);
  };

  return {
    ...doc,
    pages: doc.pages.map((pg) => {
      const orig = unpack(pg.originalUrl);
      const crop = unpack(pg.croppedUrl) || orig;
      const proc = unpack(pg.processedUrl) || crop || orig;
      return {
        ...pg,
        originalUrl: orig,
        croppedUrl: crop,
        processedUrl: proc,
      };
    }),
  };
}

export async function loadVaultDocuments(
  fallbackDocs: ScanDocument[]
): Promise<ScanDocument[]> {
  try {
    const db = await openVaultDb();
    const [stored, assets] = await Promise.all([
      readAllFromStore<ScanDocument>(STORE_DOCS),
      readAllFromStore<AssetRecord>(STORE_ASSETS),
    ]);

    if (stored.length > 0) {
      const assetMap = new Map<string, Blob>();
      for (const a of assets) {
        assetMap.set(a.key, a.blob);
      }
      const hydrated = stored.map((d) => hydrateDocumentWithBlobs(d, assetMap));
      persistedDocVersions.clear();
      for (const d of hydrated) {
        persistedDocVersions.set(d.id, d.updatedAt);
      }
      return hydrated.sort((a, b) => b.updatedAt - a.updatedAt);
    }

    // Migrate legacy localStorage data if present
    const legacy = localStorage.getItem('scandesk_documents_v1');
    if (legacy) {
      const parsed = JSON.parse(legacy) as ScanDocument[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        await saveVaultDocuments(parsed);
        localStorage.removeItem('scandesk_documents_v1');
        return parsed;
      }
    }

    // Seed initial fallback documents differentially
    const tx = db.transaction(STORE_DOCS, 'readwrite');
    const docStore = tx.objectStore(STORE_DOCS);
    for (const d of fallbackDocs) {
      docStore.put(d);
      persistedDocVersions.set(d.id, d.updatedAt);
    }
    return fallbackDocs;
  } catch {
    return fallbackDocs;
  }
}

export async function saveVaultDocuments(docs: ScanDocument[]): Promise<void> {
  try {
    const db = await openVaultDb();
    const currentIdSet = new Set(docs.map((d) => d.id));
    const removedIds: string[] = [];
    for (const oldId of persistedDocVersions.keys()) {
      if (!currentIdSet.has(oldId)) {
        removedIds.push(oldId);
      }
    }

    const dirtyDocs = docs.filter(
      (d) => persistedDocVersions.get(d.id) !== d.updatedAt
    );

    if (dirtyDocs.length === 0 && removedIds.length === 0) {
      return;
    }

    const prepared = await Promise.all(
      dirtyDocs.map((d) => serializeDocumentWithBlobs(d))
    );

    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([STORE_DOCS, STORE_ASSETS], 'readwrite');
      const docStore = tx.objectStore(STORE_DOCS);
      const assetStore = tx.objectStore(STORE_ASSETS);

      for (const id of removedIds) {
        docStore.delete(id);
        persistedDocVersions.delete(id);
        // Remove orphaned binary assets matching removed doc prefix
        const prefix = `${id}::`;
        const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
        const cursorReq = assetStore.openCursor(range);
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            cursor.delete();
            cursor.continue();
          }
        };
      }

      for (const item of prepared) {
        docStore.put(item.serializedDoc);
        for (const rec of item.blobsToWrite) {
          assetStore.put(rec);
        }
        persistedDocVersions.set(item.serializedDoc.id, item.serializedDoc.updatedAt);
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful fallback if private browsing blocks IDB
  }
}

export async function loadVaultSignatures(): Promise<SavedSignature[]> {
  try {
    const stored = await readAllFromStore<SavedSignature>(STORE_SIGS);
    if (stored.length > 0) {
      return stored.sort((a, b) => b.createdAt - a.createdAt);
    }
    const legacy = localStorage.getItem('scandesk_signatures_v1');
    if (legacy) {
      const parsed = JSON.parse(legacy) as SavedSignature[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        await replaceStoreItems(STORE_SIGS, parsed);
        localStorage.removeItem('scandesk_signatures_v1');
        return parsed;
      }
    }
    return [];
  } catch {
    return [];
  }
}

export async function saveVaultSignatures(sigs: SavedSignature[]): Promise<void> {
  try {
    await replaceStoreItems(STORE_SIGS, sigs);
  } catch {
    // ignore
  }
}

export async function loadVaultQrHistory(): Promise<QrScanRecord[]> {
  try {
    const stored = await readAllFromStore<QrScanRecord>(STORE_QRS);
    return stored.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export async function saveVaultQrHistory(records: QrScanRecord[]): Promise<void> {
  try {
    await replaceStoreItems(STORE_QRS, records);
  } catch {
    // ignore
  }
}
