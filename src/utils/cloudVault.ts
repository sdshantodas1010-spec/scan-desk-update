import { User } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { ScanDocument, ScannedPage } from '../types/scanner';
import { DEFAULT_WATERMARK, loadImage } from './imageProcessing';

interface CloudPagePayload {
  pageId: string;
  pageIndex?: number;
  previewUrl: string;
  filter: string;
  ocrText: string;
  width: number;
  height: number;
}

export interface SharedSnapshot {
  shareId: string;
  title: string;
  category: Exclude<ScanDocument['category'], 'All'>;
  allowDownload: boolean;
  expiresAtMs: number;
  pages: CloudPagePayload[];
}

function createPlaceholderDataUrl(label = 'Page'): string {
  const c = document.createElement('canvas');
  c.width = 400;
  c.height = 540;
  const ctx = c.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, 400, 540);
    ctx.fillStyle = '#64748b';
    ctx.font = '600 18px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, 200, 270);
  }
  return c.toDataURL('image/jpeg', 0.7);
}

async function downscaleForCloud(
  src: string,
  maxW = 1440,
  quality = 0.78
): Promise<string> {
  try {
    const img = await loadImage(src);
    const ratio = Math.min(1, maxW / Math.max(1, img.naturalWidth));
    const w = Math.max(100, Math.round(img.naturalWidth * ratio));
    const h = Math.max(100, Math.round(img.naturalHeight * ratio));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return createPlaceholderDataUrl();
    ctx.drawImage(img, 0, 0, w, h);
    let dataUrl = canvas.toDataURL('image/jpeg', quality);
    // Guarantee individual CloudPage image stays safely under Firestore rules 750KB bound
    if (dataUrl.length > 700000) {
      dataUrl = canvas.toDataURL('image/jpeg', Math.min(0.62, quality - 0.14));
    }
    if (dataUrl.length > 700000) {
      const c2 = document.createElement('canvas');
      c2.width = Math.round(w * 0.75);
      c2.height = Math.round(h * 0.75);
      const ctx2 = c2.getContext('2d');
      if (ctx2) {
        ctx2.drawImage(canvas, 0, 0, c2.width, c2.height);
        dataUrl = c2.toDataURL('image/jpeg', 0.6);
      }
    }
    return dataUrl;
  } catch {
    if (src.startsWith('data:image/') && src.length <= 680000) {
      return src;
    }
    return createPlaceholderDataUrl('Scan Preview');
  }
}

function sanitizePageId(rawId: string, idx: number): string {
  const cleaned = (rawId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 96);
  return cleaned || `pg_${Date.now()}_${idx}`;
}

async function buildCompactPages(
  pages: ScannedPage[],
  maxPages = 25
): Promise<CloudPagePayload[]> {
  const capped = pages.slice(0, maxPages);
  let q = capped.length > 10 ? 0.44 : capped.length > 5 ? 0.52 : 0.62;
  let maxW = capped.length > 10 ? 600 : capped.length > 5 ? 720 : 860;

  let built = await Promise.all(
    capped.map(async (p, idx) => ({
      pageId: sanitizePageId(p.id, idx),
      previewUrl: await downscaleForCloud(p.processedUrl, maxW, q),
      filter: (p.filter || 'original').slice(0, 32),
      ocrText: (p.ocrText || '').slice(0, 6000),
      width: Math.max(1, Math.min(10000, Math.round(p.width || 800))),
      height: Math.max(1, Math.min(10000, Math.round(p.height || 1100))),
    }))
  );

  // Ensure single-document share payload stays safely below 1MB Firestore doc limit
  if (JSON.stringify(built).length > 740000) {
    q = 0.34;
    maxW = 460;
    built = await Promise.all(
      capped.map(async (p, idx) => ({
        pageId: sanitizePageId(p.id, idx),
        previewUrl: await downscaleForCloud(p.processedUrl, maxW, q),
        filter: (p.filter || 'original').slice(0, 32),
        ocrText: (p.ocrText || '').slice(0, 2500),
        width: Math.max(1, Math.min(10000, Math.round(p.width || 800))),
        height: Math.max(1, Math.min(10000, Math.round(p.height || 1100))),
      }))
    );
  }

  return built;
}

export async function ensureUserProfile(user: User): Promise<void> {
  const path = `users/${user.uid}/private/profile`;
  const ref = doc(db, 'users', user.uid, 'private', 'profile');
  try {
    const existingSnap = await getDoc(ref);
    const displayName =
      (user.displayName || user.email?.split('@')[0] || 'User')
        .trim()
        .slice(0, 120) || 'User';
    const email = (user.email || 'user@scandesk.app').trim().slice(0, 200);
    const photoURL = (user.photoURL || '').slice(0, 500);

    if (!existingSnap.exists()) {
      await setDoc(ref, {
        uid: user.uid,
        displayName,
        email,
        photoURL,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        displayName,
        email,
        photoURL,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function syncDocumentToCloud(
  userId: string,
  scanDoc: ScanDocument
): Promise<void> {
  const safeId = scanDoc.id.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const path = `cloudDocuments/${safeId}`;
  const ref = doc(db, 'cloudDocuments', safeId);

  try {
    const cappedPages = scanDoc.pages.slice(0, 100);
    if (cappedPages.length === 0) return;

    // Parent document stores compact cover preview + metadata (fast library listing)
    const coverPreview = await downscaleForCloud(cappedPages[0].processedUrl, 720, 0.62);
    const coverPayload: CloudPagePayload = {
      pageId: sanitizePageId(cappedPages[0].id, 0),
      previewUrl: coverPreview,
      filter: (cappedPages[0].filter || 'original').slice(0, 32),
      ocrText: (cappedPages[0].ocrText || '').slice(0, 4000),
      width: Math.max(1, Math.min(10000, Math.round(cappedPages[0].width || 800))),
      height: Math.max(1, Math.min(10000, Math.round(cappedPages[0].height || 1100))),
    };

    const cleanTitle =
      ((scanDoc.title || '').trim() || 'Untitled Scan').slice(0, 160);
    const receiptTotal = (scanDoc.receiptTotal || '').slice(0, 64);
    const deletedAtValue =
      scanDoc.deletedAt && scanDoc.deletedAt > 0 ? Math.round(scanDoc.deletedAt) : 0;

    const existingSnap = await getDoc(ref);
    if (!existingSnap.exists()) {
      await setDoc(ref, {
        docId: safeId,
        ownerId: userId,
        title: cleanTitle,
        category: scanDoc.category,
        isIdCard: Boolean(scanDoc.isIdCard),
        receiptTotal,
        deletedAt: deletedAtValue,
        pageCount: cappedPages.length,
        pages: [coverPayload],
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(ref, {
        title: cleanTitle,
        category: scanDoc.category,
        isIdCard: Boolean(scanDoc.isIdCard),
        receiptTotal,
        deletedAt: deletedAtValue,
        pageCount: cappedPages.length,
        pages: [coverPayload],
        updatedAt: serverTimestamp(),
      });
    }

    // Sync up to 100 HD (1440px) pages in `/cloudDocuments/{docId}/pages/{pageId}`
    const pagesColRef = collection(db, 'cloudDocuments', safeId, 'pages');
    const existingPagesSnap = await getDocs(
      query(pagesColRef, where('ownerId', '==', userId), limit(120))
    );
    const existingPageIds = new Set(existingPagesSnap.docs.map((d) => d.id));
    const desiredPageIds = new Set<string>();

    const BATCH_SIZE = 6;
    for (let start = 0; start < cappedPages.length; start += BATCH_SIZE) {
      const slice = cappedPages.slice(start, start + BATCH_SIZE);
      await Promise.all(
        slice.map(async (p, offset) => {
          const idx = start + offset;
          const pageId = sanitizePageId(p.id, idx);
          desiredPageIds.add(pageId);
          const hdUrl = await downscaleForCloud(p.processedUrl, 1440, 0.78);
          const pageRef = doc(db, 'cloudDocuments', safeId, 'pages', pageId);
          const payload = {
            docId: safeId,
            pageId,
            ownerId: userId,
            pageIndex: idx,
            previewUrl: hdUrl,
            filter: (p.filter || 'original').slice(0, 32),
            ocrText: (p.ocrText || '').slice(0, 18000),
            width: Math.max(1, Math.min(10000, Math.round(p.width || 900))),
            height: Math.max(1, Math.min(10000, Math.round(p.height || 1200))),
            updatedAt: serverTimestamp(),
          };
          if (existingPageIds.has(pageId)) {
            await updateDoc(pageRef, {
              pageIndex: payload.pageIndex,
              previewUrl: payload.previewUrl,
              filter: payload.filter,
              ocrText: payload.ocrText,
              width: payload.width,
              height: payload.height,
              updatedAt: serverTimestamp(),
            });
          } else {
            await setDoc(pageRef, {
              ...payload,
              createdAt: serverTimestamp(),
            });
          }
        })
      );
    }

    // Remove deleted trailing/old subcollection pages
    const staleDeletes = existingPagesSnap.docs
      .filter((d) => !desiredPageIds.has(d.id))
      .map((d) => deleteDoc(doc(db, 'cloudDocuments', safeId, 'pages', d.id)));
    if (staleDeletes.length > 0) {
      await Promise.all(staleDeletes);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function loadCloudDocuments(userId: string): Promise<ScanDocument[]> {
  const path = 'cloudDocuments';
  try {
    const q = query(
      collection(db, path),
      where('ownerId', '==', userId),
      limit(60)
    );
    const snap = await getDocs(q);

    const results = await Promise.all(
      snap.docs.map(async (d) => {
        const data = d.data();
        let rawPages: CloudPagePayload[] = [];

        try {
          const pagesSnap = await getDocs(
            query(
              collection(db, 'cloudDocuments', d.id, 'pages'),
              where('ownerId', '==', userId),
              limit(120)
            )
          );
          if (!pagesSnap.empty) {
            rawPages = pagesSnap.docs
              .map((pd) => pd.data() as CloudPagePayload)
              .sort((a, b) => (a.pageIndex ?? 0) - (b.pageIndex ?? 0));
          }
        } catch {
          // Fall back cleanly to parent pages array if subcollection fetch fails
        }

        if (rawPages.length === 0 && Array.isArray(data.pages)) {
          rawPages = data.pages as CloudPagePayload[];
        }

        const pages: ScannedPage[] = rawPages.map((cp, idx) => ({
          id: cp.pageId || `cloud-pg-${idx}`,
          originalUrl: cp.previewUrl,
          croppedUrl: cp.previewUrl,
          processedUrl: cp.previewUrl,
          corners: [
            { x: 0.01, y: 0.01 },
            { x: 0.99, y: 0.01 },
            { x: 0.99, y: 0.99 },
            { x: 0.01, y: 0.99 },
          ],
          rotation: 0,
          filter: (cp.filter as ScannedPage['filter']) || 'original',
          brightness: 0,
          contrast: 0,
          sharpness: 30,
          signatures: [],
          brushStrokes: [],
          textAnnotations: [],
          watermark: { ...DEFAULT_WATERMARK },
          ocrText: cp.ocrText || '',
          width: cp.width || 800,
          height: cp.height || 1100,
        }));

        const ts = (data.updatedAt as Timestamp | undefined)?.toMillis?.() || Date.now();
        const cts = (data.createdAt as Timestamp | undefined)?.toMillis?.() || ts;
        const deletedNum = Number(data.deletedAt || 0);

        return {
          id: String(data.docId || d.id),
          title: String(data.title || 'Cloud Document'),
          category: (data.category as ScanDocument['category']) || 'Notes',
          createdAt: cts,
          updatedAt: ts,
          deletedAt: deletedNum > 0 ? deletedNum : undefined,
          pages,
          isIdCard: Boolean(data.isIdCard),
          receiptTotal: data.receiptTotal ? String(data.receiptTotal) : undefined,
          cloudSynced: true,
        };
      })
    );

    return results;
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function deleteCloudDocument(
  docId: string,
  userId?: string
): Promise<void> {
  const safeId = docId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  const path = `cloudDocuments/${safeId}`;
  try {
    if (userId) {
      const subSnap = await getDocs(
        query(
          collection(db, 'cloudDocuments', safeId, 'pages'),
          where('ownerId', '==', userId),
          limit(120)
        )
      );
      if (!subSnap.empty) {
        await Promise.all(
          subSnap.docs.map((pDoc) =>
            deleteDoc(doc(db, 'cloudDocuments', safeId, 'pages', pDoc.id))
          )
        );
      }
    }
    await deleteDoc(doc(db, 'cloudDocuments', safeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

export async function createShareableLink(
  userId: string,
  scanDoc: ScanDocument,
  daysValid: number,
  allowDownload: boolean
): Promise<string> {
  const shareId = `sd_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 8)}`;
  const path = `sharedLinks/${shareId}`;
  try {
    const compactPages = await buildCompactPages(scanDoc.pages, 25);
    const expiresAtMs = Date.now() + Math.max(1, daysValid) * 24 * 60 * 60 * 1000;
    const cleanTitle =
      ((scanDoc.title || '').trim() || 'Shared Scan').slice(0, 160);
    await setDoc(doc(db, 'sharedLinks', shareId), {
      shareId,
      ownerId: userId,
      title: cleanTitle,
      category: scanDoc.category,
      allowDownload,
      expiresAtMs,
      pageCount: compactPages.length,
      pages: compactPages,
      createdAt: serverTimestamp(),
    });
    return shareId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function fetchSharedLink(shareId: string): Promise<SharedSnapshot | null> {
  const safeId = shareId.replace(/[^a-zA-Z0-9_-]/g, '');
  const path = `sharedLinks/${safeId}`;
  try {
    const snap = await getDoc(doc(db, 'sharedLinks', safeId));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      shareId: String(data.shareId || safeId),
      title: String(data.title || 'Shared Document'),
      category: (data.category as SharedSnapshot['category']) || 'Notes',
      allowDownload: Boolean(data.allowDownload),
      expiresAtMs: Number(data.expiresAtMs || 0),
      pages: Array.isArray(data.pages) ? (data.pages as CloudPagePayload[]) : [],
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}
