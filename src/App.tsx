import React, { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  AlertCircle,
  BookOpen,
  Camera,
  Check,
  CheckSquare,
  Command,
  CreditCard,
  FileArchive,
  FileDown,
  FilePlus2,
  FileStack,
  FolderOpen,
  Gauge,
  GraduationCap,
  LayoutGrid,
  List,
  Loader2,
  MoveHorizontal,
  PenTool,
  QrCode,
  RotateCcw,
  ScanText,
  Search,
  Share2,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import type { ScanCaptureMode } from './components/CameraScannerModal';
import { CommandPaletteModal } from './components/CommandPaletteModal';
import type { PdfToolTab } from './components/PdfToolsView';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ShareModal } from './components/ShareModal';
import type { DroppedPayload } from './components/SmartDropDock';
import type { PreloadedStudySource } from './components/StudyRevisionView';
import { TopBar } from './components/TopBar';
import { WorkspaceSidebar } from './components/WorkspaceSidebar';
import { INITIAL_DOCUMENTS } from './data/initialDocuments';
import {
  auth,
  formatFirebaseAuthError,
  signInWithGoogle,
  signOutAccount,
} from './firebase';
import {
  ActiveView,
  AppLanguage,
  DocCategory,
  Point,
  QrScanRecord,
  SavedSignature,
  ScanDocument,
  ScannedPage,
} from './types/scanner';
import {
  deleteCloudDocument,
  ensureUserProfile,
  loadCloudDocuments,
  syncDocumentToCloud,
} from './utils/cloudVault';
import { t } from './utils/i18n';
import {
  applyScanFilterAndOverlays,
  DEFAULT_WATERMARK,
  detectDocumentCorners,
  loadImage,
  perspectiveWarp,
} from './utils/imageProcessing';
import {
  loadVaultDocuments,
  loadVaultQrHistory,
  loadVaultSignatures,
  saveVaultDocuments,
  saveVaultQrHistory,
  saveVaultSignatures,
} from './utils/storageDb';

const BatchReviewModal = lazy(() =>
  import('./components/BatchReviewModal').then((m) => ({ default: m.BatchReviewModal }))
);
const BookSplitModal = lazy(() =>
  import('./components/BookSplitModal').then((m) => ({ default: m.BookSplitModal }))
);
const CameraScannerModal = lazy(() =>
  import('./components/CameraScannerModal').then((m) => ({ default: m.CameraScannerModal }))
);
const DocumentEditor = lazy(() =>
  import('./components/DocumentEditor').then((m) => ({ default: m.DocumentEditor }))
);
const IdSignView = lazy(() =>
  import('./components/IdSignView').then((m) => ({ default: m.IdSignView }))
);
const OcrReaderView = lazy(() =>
  import('./components/OcrReaderView').then((m) => ({ default: m.OcrReaderView }))
);
const PdfToolsView = lazy(() =>
  import('./components/PdfToolsView').then((m) => ({ default: m.PdfToolsView }))
);
const PerspectiveCropper = lazy(() =>
  import('./components/PerspectiveCropper').then((m) => ({ default: m.PerspectiveCropper }))
);
const SharedDocumentView = lazy(() =>
  import('./components/SharedDocumentView').then((m) => ({ default: m.SharedDocumentView }))
);
const SmartDropDock = lazy(() =>
  import('./components/SmartDropDock').then((m) => ({ default: m.SmartDropDock }))
);
const StudyRevisionView = lazy(() =>
  import('./components/StudyRevisionView').then((m) => ({ default: m.StudyRevisionView }))
);

const LazyFallback = () => (
  <div className="min-h-[45vh] flex items-center justify-center p-8 text-xs text-slate-500 dark:text-slate-400 gap-2">
    <Loader2 className="w-4 h-4 text-teal-600 animate-spin" />
    <span>Loading Studio module...</span>
  </div>
);

const CATEGORIES: DocCategory[] = ['All', 'Receipts', 'Contracts', 'ID Cards', 'Notes'];

function formatDate(ts: number): string {
  const diffMin = Math.floor((Date.now() - ts) / 60000);
  if (diffMin < 2) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export default function App() {
  const [sharedLinkId, setSharedLinkId] = useState<string | null>(() => {
    if (typeof window === 'undefined') return null;
    return new URLSearchParams(window.location.search).get('share');
  });

  const [documents, setDocuments] = useState<ScanDocument[]>(INITIAL_DOCUMENTS);
  const [savedSignatures, setSavedSignatures] = useState<SavedSignature[]>([]);
  const [qrHistory, setQrHistory] = useState<QrScanRecord[]>([]);
  const [vaultReady, setVaultReady] = useState(false);

  // Firebase Auth & Cloud Sync state
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isSigningIn, setIsSigningIn] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const lastSyncedMapRef = useRef<Map<string, number>>(new Map());

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('scandesk_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [language, setLanguage] = useState<AppLanguage>(() => {
    try {
      return localStorage.getItem('scandesk_lang') === 'bn' ? 'bn' : 'en';
    } catch {
      return 'en';
    }
  });

  const isEmbedMode =
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('embed') === '1';

  const [activeView, setActiveView] = useState<ActiveView>('documents');
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [sharingDoc, setSharingDoc] = useState<ScanDocument | null>(null);

  // Library filters
  const [selectedCategory, setSelectedCategory] = useState<DocCategory>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'pages'>('recent');
  const [layoutMode, setLayoutMode] = useState<'grid' | 'list'>('grid');

  // Multi-select bulk actions & Soft Delete Undo Toast
  const [selectedDocIds, setSelectedDocIds] = useState<string[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmEmptyTrash, setConfirmEmptyTrash] = useState(false);
  const [undoTrashToast, setUndoTrashToast] = useState<{
    ids: string[];
    label: string;
  } | null>(null);
  const undoToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Camera, batch review, book split & cropper
  const [cameraModalMode, setCameraModalMode] = useState<ScanCaptureMode | null>(null);
  const [appendTargetDocId, setAppendTargetDocId] = useState<string | null>(null);
  const [pendingBatchImages, setPendingBatchImages] = useState<string[] | null>(null);
  const [pendingBookSpreads, setPendingBookSpreads] = useState<string[] | null>(null);
  const [pendingCrop, setPendingCrop] = useState<{
    imageUrl: string;
    corners: [Point, Point, Point, Point];
    mode: ScanCaptureMode;
  } | null>(null);

  const quickSmartDropRef = useRef<HTMLInputElement | null>(null);
  const quickPdfImportRef = useRef<HTMLInputElement | null>(null);
  const dragDepthRef = useRef(0);

  // Command Palette, Global Smart Drop & Atelier Interactive Showcase
  const [showCommandPalette, setShowCommandPalette] = useState(false);
  const [globalDragActive, setGlobalDragActive] = useState(false);
  const [smartDropPayload, setSmartDropPayload] = useState<DroppedPayload | null>(null);
  const [pdfToolTarget, setPdfToolTarget] = useState<PdfToolTab>('merge');
  const [preloadedPdfForTools, setPreloadedPdfForTools] = useState<{
    name: string;
    bytes: ArrayBuffer;
    sizeBytes: number;
    key: number;
  } | null>(null);
  const [preloadedStudySource, setPreloadedStudySource] =
    useState<PreloadedStudySource | null>(null);
  const [deskCompareSplit, setDeskCompareSplit] = useState(50);
  const [enhancedSamplePreview, setEnhancedSamplePreview] = useState<string | null>(null);

  // Sync theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('scandesk_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    try {
      localStorage.setItem('scandesk_lang', language);
    } catch {
      // ignore
    }
  }, [language]);

  // Global Ctrl/Cmd+K Command Palette shortcut
  useEffect(() => {
    const handleGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowCommandPalette((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleGlobalKey);
    return () => window.removeEventListener('keydown', handleGlobalKey);
  }, []);

  // Pre-compute live optical warp + Super-Magic proof for Interactive Workbench Showcase
  useEffect(() => {
    let active = true;
    const sampleUrl = '/src/assets/images/sample_invoice_desk_1796496396693.jpg';
    const sampleCorners: [Point, Point, Point, Point] = [
      { x: 0.23, y: 0.25 },
      { x: 0.77, y: 0.26 },
      { x: 0.90, y: 0.79 },
      { x: 0.18, y: 0.81 },
    ];
    perspectiveWarp(sampleUrl, sampleCorners, 0)
      .then((warped) =>
        applyScanFilterAndOverlays(warped.dataUrl, {
          filter: 'magic',
          brightness: 4,
          contrast: 8,
          signatures: [],
          watermark: { ...DEFAULT_WATERMARK },
        })
      )
      .then((enhanced) => {
        if (active) setEnhancedSamplePreview(enhanced.dataUrl);
      })
      .catch(() => {
        // Keep clean fallback preview if canvas decode is skipped
      });
    return () => {
      active = false;
    };
  }, []);

  // Hydrate from IndexedDB & auto-purge expired >30-day Trash items
  useEffect(() => {
    let active = true;
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
    Promise.all([
      loadVaultDocuments(INITIAL_DOCUMENTS),
      loadVaultSignatures(),
      loadVaultQrHistory(),
    ]).then(([docs, sigs, qrs]) => {
      if (!active) return;
      const now = Date.now();
      const nonExpired = docs.filter(
        (d) => !d.deletedAt || now - d.deletedAt < THIRTY_DAYS_MS
      );
      setDocuments(nonExpired);
      setSavedSignatures(sigs);
      setQrHistory(qrs);
      setVaultReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Listen to Firebase Auth state and merge Cloud Vault documents on login
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (user) => {
      setCurrentUser(user);
      if (!user) return;
      setIsSyncing(true);
      try {
        await ensureUserProfile(user);
        const cloudDocs = await loadCloudDocuments(user.uid);
        for (const cd of cloudDocs) {
          lastSyncedMapRef.current.set(cd.id, cd.updatedAt);
        }
        if (cloudDocs.length > 0) {
          setDocuments((localDocs) => {
            const merged = new Map<string, ScanDocument>();
            for (const d of localDocs) merged.set(d.id, d);
            for (const cd of cloudDocs) {
              const existing = merged.get(cd.id);
              if (!existing || cd.updatedAt > existing.updatedAt) {
                merged.set(cd.id, cd);
              }
            }
            return Array.from(merged.values()).sort(
              (a, b) => b.updatedAt - a.updatedAt
            );
          });
        }
      } catch (err) {
        console.error('Cloud vault sync skipped:', err);
      } finally {
        setIsSyncing(false);
      }
    });
    return () => unsub();
  }, []);

  // Debounced background sync to Firestore for modified documents when signed in
  useEffect(() => {
    if (!vaultReady || !currentUser) return;
    const dirtyDocs = documents.filter((d) => {
      if (d.id.startsWith('demo-')) return false;
      const syncedAt = lastSyncedMapRef.current.get(d.id);
      return !syncedAt || d.updatedAt > syncedAt;
    });
    if (dirtyDocs.length === 0) return;

    const timer = setTimeout(async () => {
      setIsSyncing(true);
      try {
        for (const doc of dirtyDocs.slice(0, 6)) {
          await syncDocumentToCloud(currentUser.uid, doc);
          lastSyncedMapRef.current.set(doc.id, doc.updatedAt);
        }
      } catch (err) {
        console.error('Background cloud sync error:', err);
      } finally {
        setIsSyncing(false);
      }
    }, 1600);

    return () => clearTimeout(timer);
  }, [documents, vaultReady, currentUser]);

  // Persist changes to IndexedDB
  useEffect(() => {
    if (!vaultReady) return;
    saveVaultDocuments(documents);
  }, [documents, vaultReady]);

  useEffect(() => {
    if (!vaultReady) return;
    saveVaultSignatures(savedSignatures);
  }, [savedSignatures, vaultReady]);

  useEffect(() => {
    if (!vaultReady) return;
    saveVaultQrHistory(qrHistory);
  }, [qrHistory, vaultReady]);

  const activeDocuments = useMemo(
    () => documents.filter((d) => !d.deletedAt),
    [documents]
  );

  const trashedDocuments = useMemo(
    () =>
      documents
        .filter((d) => Boolean(d.deletedAt))
        .sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0)),
    [documents]
  );

  const categoryCounts = useMemo(() => {
    const counts: Record<DocCategory, number> = {
      All: activeDocuments.length,
      Receipts: 0,
      Contracts: 0,
      'ID Cards': 0,
      Notes: 0,
    };
    for (const d of activeDocuments) {
      counts[d.category] = (counts[d.category] || 0) + 1;
    }
    return counts;
  }, [activeDocuments]);

  const filteredDocs = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeDocuments
      .filter((doc) =>
        selectedCategory === 'All' ? true : doc.category === selectedCategory
      )
      .filter((doc) => {
        if (!q) return true;
        if (doc.title.toLowerCase().includes(q)) return true;
        if (doc.receiptTotal?.toLowerCase().includes(q)) return true;
        return doc.pages.some((p) => p.ocrText?.toLowerCase().includes(q));
      })
      .sort((a, b) => {
        if (sortBy === 'name') return a.title.localeCompare(b.title);
        if (sortBy === 'pages') return b.pages.length - a.pages.length;
        return b.updatedAt - a.updatedAt;
      });
  }, [activeDocuments, selectedCategory, searchQuery, sortBy]);

  const activeEditingDoc = useMemo(
    () => activeDocuments.find((d) => d.id === editingDocId) || null,
    [activeDocuments, editingDocId]
  );

  const handleGoogleSignIn = async (options?: {
    rethrow?: boolean;
  }): Promise<User | null> => {
    setAuthError(null);
    setIsSigningIn(true);
    try {
      return await signInWithGoogle();
    } catch (err) {
      const formatted = formatFirebaseAuthError(err);
      if (!formatted.isUserCancelled) {
        setAuthError(formatted.message);
      }
      if (options?.rethrow) {
        throw new Error(formatted.message);
      }
      return null;
    } finally {
      setIsSigningIn(false);
    }
  };

  const handleSyncNow = async () => {
    if (!currentUser) return;
    setIsSyncing(true);
    try {
      for (const d of documents.filter((doc) => !doc.id.startsWith('demo-'))) {
        await syncDocumentToCloud(currentUser.uid, d);
        lastSyncedMapRef.current.set(d.id, d.updatedAt);
      }
    } catch (err) {
      console.error('Manual cloud sync error:', err);
    } finally {
      setIsSyncing(false);
    }
  };

  const buildPageFromImage = async (
    url: string,
    autoEnhance: boolean
  ): Promise<ScannedPage> => {
    const corners: [Point, Point, Point, Point] = [
      { x: 0.01, y: 0.01 },
      { x: 0.99, y: 0.01 },
      { x: 0.99, y: 0.99 },
      { x: 0.01, y: 0.99 },
    ];
    let processedUrl = url;
    let width = 900;
    let height = 1200;

    try {
      const img = await loadImage(url);
      width = img.naturalWidth || 900;
      height = img.naturalHeight || 1200;

      if (autoEnhance) {
        const enhanced = await applyScanFilterAndOverlays(url, {
          filter: 'magic',
          brightness: 0,
          contrast: 0,
          signatures: [],
          watermark: { ...DEFAULT_WATERMARK },
        });
        processedUrl = enhanced.dataUrl;
        width = enhanced.width;
        height = enhanced.height;
      }
    } catch {
      // Fall back to original source if image enhancement cannot decode in canvas
    }

    return {
      id: `page-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      originalUrl: url,
      croppedUrl: url,
      processedUrl,
      corners,
      rotation: 0,
      filter: autoEnhance ? 'magic' : 'original',
      brightness: 0,
      contrast: 0,
      signatures: [],
      brushStrokes: [],
      textAnnotations: [],
      watermark: { ...DEFAULT_WATERMARK },
      width,
      height,
    };
  };

  const handleCameraComplete = async (images: string[], mode: ScanCaptureMode) => {
    setCameraModalMode(null);
    if (images.length === 0) return;

    if (appendTargetDocId) {
      const targetId = appendTargetDocId;
      setAppendTargetDocId(null);
      const newPages = await Promise.all(
        images.map((src) => buildPageFromImage(src, true))
      );
      setDocuments((prev) =>
        prev.map((d) =>
          d.id === targetId
            ? { ...d, updatedAt: Date.now(), pages: [...d.pages, ...newPages] }
            : d
        )
      );
      return;
    }

    if (mode === 'book') {
      setPendingBookSpreads(images);
      return;
    }

    if (mode === 'document' && images.length === 1) {
      let detected: [Point, Point, Point, Point] = [
        { x: 0.06, y: 0.06 },
        { x: 0.94, y: 0.06 },
        { x: 0.94, y: 0.94 },
        { x: 0.06, y: 0.94 },
      ];
      try {
        const img = await loadImage(images[0]);
        detected = detectDocumentCorners(img);
      } catch {
        // Use safe default inset corners if auto-detection fails
      }
      setPendingCrop({ imageUrl: images[0], corners: detected, mode });
      return;
    }

    if (mode === 'batch') {
      setPendingBatchImages(images);
      return;
    }

    const pages = await Promise.all(
      images.map((src) => buildPageFromImage(src, mode !== 'id-card'))
    );
    const newDoc: ScanDocument = {
      id: `doc-${Date.now()}`,
      title:
        mode === 'id-card'
          ? `ID Card Scan ${new Date().toLocaleDateString()}`
          : `Scanned Batch (${pages.length} pages)`,
      category: mode === 'id-card' ? 'ID Cards' : 'Notes',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages,
      isIdCard: mode === 'id-card',
    };
    setDocuments((prev) => [newDoc, ...prev]);
    setEditingDocId(newDoc.id);
  };

  const handlePendingCropApply = async (
    corners: [Point, Point, Point, Point],
    rotation: number
  ) => {
    if (!pendingCrop) return;
    const { imageUrl } = pendingCrop;
    setPendingCrop(null);

    let croppedUrl = imageUrl;
    let processedUrl = imageUrl;
    let width = 900;
    let height = 1200;

    try {
      const warped = await perspectiveWarp(imageUrl, corners, rotation);
      croppedUrl = warped.dataUrl;
      const enhanced = await applyScanFilterAndOverlays(warped.dataUrl, {
        filter: 'magic',
        brightness: 0,
        contrast: 0,
        signatures: [],
        watermark: { ...DEFAULT_WATERMARK },
      });
      processedUrl = enhanced.dataUrl;
      width = enhanced.width;
      height = enhanced.height;
    } catch {
      // Fallback to raw image if perspective warp fails
    }

    const page: ScannedPage = {
      id: `page-${Date.now()}`,
      originalUrl: imageUrl,
      croppedUrl,
      processedUrl,
      corners,
      rotation,
      filter: 'magic',
      brightness: 0,
      contrast: 0,
      signatures: [],
      brushStrokes: [],
      textAnnotations: [],
      watermark: { ...DEFAULT_WATERMARK },
      width,
      height,
    };

    const newDoc: ScanDocument = {
      id: `doc-${Date.now()}`,
      title: `Scan ${new Date().toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })}`,
      category: 'Notes',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages: [page],
    };

    setDocuments((prev) => [newDoc, ...prev]);
    setEditingDocId(newDoc.id);
  };

  const handleQuickFileUpload = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const imgs = Array.from(files).filter(
      (f) => f.type.startsWith('image/') && f.size > 0
    );
    if (imgs.length === 0) return;

    Promise.all(
      imgs.map(
        (file) =>
          new Promise<string | null>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
              const res = typeof reader.result === 'string' ? reader.result : '';
              resolve(res.startsWith('data:image/') ? res : null);
            };
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(file);
          })
      )
    ).then((urls) => {
      const valid = urls.filter((u): u is string => Boolean(u));
      if (valid.length > 0) {
        handleCameraComplete(valid, valid.length > 1 ? 'batch' : 'document');
      }
    });
  };

  const handleImportPdfFile = async (file: File | undefined) => {
    if (!file) return;
    const { renderPdfToImages } = await import('./utils/pdfEngine');
    const bytes = await file.arrayBuffer();
    const pages = await renderPdfToImages(bytes, 1.8, 20);
    if (pages.length === 0) return;
    const builtPages = await Promise.all(
      pages.map((p) => buildPageFromImage(p.dataUrl, false))
    );
    const newDoc: ScanDocument = {
      id: `doc-${Date.now()}`,
      title: file.name.replace(/\.pdf$/i, ''),
      category: 'Contracts',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      pages: builtPages,
    };
    setDocuments((prev) => [newDoc, ...prev]);
    setEditingDocId(newDoc.id);
  };

  const handleQuickExportPdf = async (doc: ScanDocument, e: React.MouseEvent) => {
    e.stopPropagation();
    const { exportDocumentToPdf, downloadBlob } = await import('./utils/pdfEngine');
    const blob = await exportDocumentToPdf(doc, {
      pageSize: 'a4',
      quality: 'high',
      marginMm: 8,
      searchablePdf: true,
    });
    const clean = doc.title.replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '_');
    downloadBlob(blob, `${clean || 'document'}.pdf`);
  };

  const handleQuickExportZip = async (doc: ScanDocument, e: React.MouseEvent) => {
    e.stopPropagation();
    const { exportDocumentAsZip, downloadBlob } = await import('./utils/pdfEngine');
    const blob = await exportDocumentAsZip(doc);
    const clean = doc.title.replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '_');
    downloadBlob(blob, `${clean || 'document'}.zip`);
  };

  const triggerUndoToast = (ids: string[], label: string) => {
    if (undoToastTimerRef.current) clearTimeout(undoToastTimerRef.current);
    setUndoTrashToast({ ids, label });
    undoToastTimerRef.current = setTimeout(() => {
      setUndoTrashToast(null);
    }, 5500);
  };

  const handleDeleteDoc = (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const target = documents.find((d) => d.id === docId);
    const now = Date.now();
    setDocuments((prev) =>
      prev.map((d) =>
        d.id === docId ? { ...d, deletedAt: now, updatedAt: now } : d
      )
    );
    setSelectedDocIds((prev) => prev.filter((id) => id !== docId));
    if (editingDocId === docId) setEditingDocId(null);
    triggerUndoToast([docId], target?.title || 'Document');
  };

  const handleRestoreDocs = (ids: string[]) => {
    const idSet = new Set(ids);
    const now = Date.now();
    setDocuments((prev) =>
      prev.map((d) =>
        idSet.has(d.id) ? { ...d, deletedAt: null, updatedAt: now } : d
      )
    );
    setUndoTrashToast(null);
  };

  const handlePermanentDeleteDoc = (docId: string) => {
    setDocuments((prev) => prev.filter((d) => d.id !== docId));
    if (currentUser && !docId.startsWith('demo-')) {
      deleteCloudDocument(docId, currentUser.uid).catch(() => {});
    }
  };

  const handleEmptyTrash = () => {
    const toPurge = trashedDocuments;
    const purgeSet = new Set(toPurge.map((d) => d.id));
    setDocuments((prev) => prev.filter((d) => !purgeSet.has(d.id)));
    setConfirmEmptyTrash(false);
    if (currentUser) {
      for (const d of toPurge) {
        if (!d.id.startsWith('demo-')) {
          deleteCloudDocument(d.id, currentUser.uid).catch(() => {});
        }
      }
    }
  };

  const toggleSelectDoc = (docId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setSelectedDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId]
    );
  };

  const selectedDocs = useMemo(() => {
    const idSet = new Set(selectedDocIds);
    return activeDocuments.filter((d) => idSet.has(d.id));
  }, [activeDocuments, selectedDocIds]);

  const handleBulkMergePdf = async () => {
    if (selectedDocs.length === 0) return;
    setBulkBusy(true);
    try {
      const { mergePdfSources, downloadBlob } = await import('./utils/pdfEngine');
      const mergedBytes = await mergePdfSources(
        selectedDocs.map((doc) => ({ kind: 'doc', doc }))
      );
      const blob = new Blob([mergedBytes as Uint8Array<ArrayBuffer>], {
        type: 'application/pdf',
      });
      downloadBlob(blob, `ScanDesk_Merged_${selectedDocs.length}_Docs.pdf`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkZipExport = async () => {
    if (selectedDocs.length === 0) return;
    setBulkBusy(true);
    try {
      const { exportBulkDocumentsAsZip, downloadBlob } = await import('./utils/pdfEngine');
      const blob = await exportBulkDocumentsAsZip(selectedDocs);
      downloadBlob(blob, `ScanDesk_Bundle_${selectedDocs.length}_Docs.zip`);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkMoveFolder = (cat: Exclude<DocCategory, 'All'>) => {
    if (selectedDocIds.length === 0) return;
    const idSet = new Set(selectedDocIds);
    const now = Date.now();
    setDocuments((prev) =>
      prev.map((d) =>
        idSet.has(d.id) ? { ...d, category: cat, updatedAt: now } : d
      )
    );
    setSelectedDocIds([]);
  };

  const handleBulkMoveToTrash = () => {
    if (selectedDocIds.length === 0) return;
    const ids = [...selectedDocIds];
    const idSet = new Set(ids);
    const now = Date.now();
    setDocuments((prev) =>
      prev.map((d) =>
        idSet.has(d.id) ? { ...d, deletedAt: now, updatedAt: now } : d
      )
    );
    setSelectedDocIds([]);
    triggerUndoToast(ids, `${ids.length} documents`);
  };

  if (sharedLinkId) {
    return (
      <Suspense fallback={<LazyFallback />}>
        <SharedDocumentView
          shareId={sharedLinkId}
          onExitShare={() => {
            setSharedLinkId(null);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete('share');
              window.history.replaceState({}, '', url.pathname + url.search);
            } catch {
              // ignore
            }
          }}
        />
      </Suspense>
    );
  }

  const canHandleGlobalDrop =
    !activeEditingDoc &&
    !cameraModalMode &&
    !pendingCrop &&
    !pendingBatchImages &&
    !showCommandPalette &&
    !smartDropPayload;

  const handleGlobalFilesIncoming = async (files: FileList | File[] | null) => {
    if (!files || files.length === 0) return;
    const { inspectDroppedFiles } = await import('./components/SmartDropDock');
    const payload = await inspectDroppedFiles(files);
    if (payload) {
      setSmartDropPayload(payload);
    }
  };

  return (
    <div
      onDragEnter={(e) => {
        if (!canHandleGlobalDrop) return;
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
        dragDepthRef.current += 1;
        setGlobalDragActive(true);
      }}
      onDragOver={(e) => {
        if (!canHandleGlobalDrop) return;
        if (!e.dataTransfer?.types?.includes('Files')) return;
        e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!canHandleGlobalDrop) return;
        e.preventDefault();
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
          setGlobalDragActive(false);
        }
      }}
      onDrop={(e) => {
        if (!canHandleGlobalDrop) return;
        e.preventDefault();
        dragDepthRef.current = 0;
        setGlobalDragActive(false);
        void handleGlobalFilesIncoming(e.dataTransfer.files);
      }}
      className="min-h-screen bg-[#f5f4ef] dark:bg-[#080b10] bg-cutting-mat text-slate-900 dark:text-slate-100 flex transition-colors relative"
    >
      {/* Desktop Atelier Workspace Sidebar */}
      {!isEmbedMode && !activeEditingDoc && (
        <WorkspaceSidebar
          activeView={activeView}
          selectedCategory={selectedCategory}
          categoryCounts={categoryCounts}
          trashCount={trashedDocuments.length}
          language={language}
          theme={theme}
          currentUser={currentUser}
          isSyncing={isSyncing}
          isSigningIn={isSigningIn}
          onNavigate={(v) => {
            setEditingDocId(null);
            setSelectedDocIds([]);
            setConfirmEmptyTrash(false);
            setActiveView(v);
          }}
          onSelectCategory={setSelectedCategory}
          onStartScan={() => {
            setAppendTargetDocId(null);
            setCameraModalMode('document');
          }}
          onToggleLanguage={() => setLanguage((l) => (l === 'en' ? 'bn' : 'en'))}
          onToggleTheme={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
          onSignIn={() => void handleGoogleSignIn()}
          onSignOut={() => signOutAccount()}
          onSyncNow={handleSyncNow}
          onOpenCommandPalette={() => setShowCommandPalette(true)}
        />
      )}

      {/* Main Content Shell */}
      <div className="flex-1 min-w-0 flex flex-col">
        {!isEmbedMode && !activeEditingDoc && (
          <TopBar
            activeView={activeView}
            language={language}
            theme={theme}
            searchQuery={searchQuery}
            trashCount={trashedDocuments.length}
            onSearchChange={setSearchQuery}
            onNavigate={(v) => {
              setEditingDocId(null);
              setSelectedDocIds([]);
              setConfirmEmptyTrash(false);
              setActiveView(v);
            }}
            onStartScan={() => {
              setAppendTargetDocId(null);
              setCameraModalMode('document');
            }}
            onToggleLanguage={() => setLanguage((l) => (l === 'en' ? 'bn' : 'en'))}
            onToggleTheme={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
            onOpenCommandPalette={() => setShowCommandPalette(true)}
          />
        )}

        {activeEditingDoc ? (
          <Suspense fallback={<LazyFallback />}>
            <DocumentEditor
              document={activeEditingDoc}
              language={language}
              savedSignatures={savedSignatures}
              onSaveSignature={(sig) =>
                setSavedSignatures((prev) => [sig, ...prev])
              }
              onUpdateDocument={(updated) =>
                setDocuments((prev) =>
                  prev.map((d) => (d.id === updated.id ? updated : d))
                )
              }
              onShareDocument={(d) => setSharingDoc(d)}
              onOpenStudyQuiz={(docId) => {
                setPreloadedStudySource({ kind: 'doc', docId, key: Date.now() });
                setEditingDocId(null);
                setActiveView('study');
              }}
              onBack={() => setEditingDocId(null)}
              onAddPageFromCamera={() => {
                setAppendTargetDocId(activeEditingDoc.id);
                setCameraModalMode('batch');
              }}
            />
          </Suspense>
        ) : (
          <main className="flex-1">
            {activeView === 'documents' && (
              <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-12 space-y-6">
                {/* Tactile Paper Atelier Workbench Hero */}
                <section className="bg-[#faf9f5] dark:bg-[#0f1520] border border-stone-200 dark:border-slate-800 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-[1.3fr_1fr]">
                  {/* Left: Editorial Action Surface & Precision Shortcut Strip */}
                  <div className="p-5 sm:p-6 flex flex-col justify-between gap-5">
                    <div className="space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-teal-700 dark:text-teal-400 font-semibold">
                          Optical Atelier · Offline-Ready
                        </span>
                        <div className="flex items-center gap-2 lg:hidden">
                          {!currentUser && (
                            <button
                              type="button"
                              disabled={isSigningIn}
                              onClick={() => void handleGoogleSignIn()}
                              className="px-2.5 py-1 rounded-lg border border-stone-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-200 disabled:opacity-60 flex items-center gap-1.5 cursor-pointer"
                            >
                              {isSigningIn && (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              )}
                              <span>{isSigningIn ? 'Signing in...' : 'Sign In'}</span>
                            </button>
                          )}
                          <PWAInstallButton compact />
                        </div>
                      </div>

                      <div>
                        <h1 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
                          {t(language, 'heroTitle')}
                        </h1>
                        <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-400 mt-1 leading-relaxed">
                          {t(language, 'dropDeskHint')}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => setCameraModalMode('document')}
                          className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer shadow-sm whitespace-nowrap"
                        >
                          <Camera className="w-4 h-4" />
                          <span>{t(language, 'smartScan')}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => quickSmartDropRef.current?.click()}
                          className="px-3.5 py-2.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <Upload className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>Drop PDF / Photo</span>
                        </button>
                        <input
                          ref={quickSmartDropRef}
                          type="file"
                          accept="image/*,application/pdf"
                          multiple
                          className="hidden"
                          onChange={(e) => {
                            void handleGlobalFilesIncoming(e.target.files);
                            e.target.value = '';
                          }}
                        />

                        <button
                          type="button"
                          onClick={() => quickPdfImportRef.current?.click()}
                          className="px-3.5 py-2.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] hover:border-teal-500 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                        >
                          <FilePlus2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>{t(language, 'importPdf')}</span>
                        </button>
                        <input
                          ref={quickPdfImportRef}
                          type="file"
                          accept="application/pdf"
                          className="hidden"
                          onChange={(e) => {
                            handleImportPdfFile(e.target.files?.[0]);
                            e.target.value = '';
                          }}
                        />

                        <button
                          type="button"
                          onClick={() => setShowCommandPalette(true)}
                          className="sm:hidden px-3 py-2.5 rounded-xl border border-stone-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-700 dark:text-slate-200 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          <Command className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>{t(language, 'quickCommand')}</span>
                        </button>
                      </div>
                    </div>

                    {/* Studio & Portal Shortcut Strip */}
                    <div className="pt-4 border-t border-stone-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {[
                        {
                          label: t(language, 'bookScan'),
                          sub: 'Interactive L+R split',
                          icon: BookOpen,
                          action: () => setCameraModalMode('book'),
                        },
                        {
                          label: t(language, 'batchMode'),
                          sub: 'Multi-page notes',
                          icon: FileStack,
                          action: () => setCameraModalMode('batch'),
                        },
                        {
                          label: t(language, 'studyCard'),
                          sub: t(language, 'studyCardDesc'),
                          icon: GraduationCap,
                          action: () => setActiveView('study'),
                        },
                        {
                          label: 'Vector Sign PDF',
                          sub: 'Zero-blur fill/sign',
                          icon: PenTool,
                          action: () => {
                            setPdfToolTarget('fillsign');
                            setActiveView('tools');
                          },
                        },
                        {
                          label: '1-Click App Pack',
                          sub: '300px+PDF ≤500KB',
                          icon: FileArchive,
                          action: () => setActiveView('id-sign'),
                        },
                        {
                          label: 'Portal 300×300',
                          sub: 'Job photo ≤100KB',
                          icon: UserCheck,
                          action: () => setActiveView('id-sign'),
                        },
                        {
                          label: 'PDF ≤500 KB',
                          sub: 'Target compress',
                          icon: Gauge,
                          action: () => {
                            setPdfToolTarget('compress');
                            setActiveView('tools');
                          },
                        },
                        {
                          label: t(language, 'ocrText'),
                          sub: 'AI + Private WASM',
                          icon: ScanText,
                          action: () => setActiveView('ocr'),
                        },
                        {
                          label: t(language, 'idCard'),
                          sub: 'Front/Back & QR',
                          icon: CreditCard,
                          action: () => setCameraModalMode('id-card'),
                        },
                      ].map((tool) => {
                        const Icon = tool.icon;
                        return (
                          <button
                            key={tool.label}
                            type="button"
                            onClick={tool.action}
                            className="p-2.5 rounded-xl border border-stone-200/90 dark:border-slate-800 bg-white dark:bg-[#111622] hover:border-teal-500 text-left transition-colors cursor-pointer group flex items-center gap-2.5"
                          >
                            <Icon className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                                {tool.label}
                              </div>
                              <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                                {tool.sub}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Right: Interactive Before/After Optical Proof */}
                  <div className="border-t lg:border-t-0 lg:border-l border-stone-200 dark:border-slate-800 bg-stone-100/75 dark:bg-[#090d14] p-4 sm:p-5 flex flex-col justify-between gap-3">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">
                        Optical Desk Proof
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        Raw Desk ↔ Clean Scan
                      </span>
                    </div>

                    <div className="relative aspect-[4/3] w-full rounded-xl overflow-hidden border border-stone-300 dark:border-slate-800 bg-slate-900 select-none">
                      {/* Base Layer: Angled Raw Desk Capture */}
                      <img
                        src="/src/assets/images/sample_invoice_desk_1796496396693.jpg"
                        alt="Raw desk invoice before perspective correction"
                        referrerPolicy="no-referrer"
                        className="absolute inset-0 w-full h-full object-cover"
                      />

                      {/* Clipped Right Layer: Flattened Super-Magic Scan */}
                      <div
                        className="absolute inset-0 overflow-hidden bg-white"
                        style={{ clipPath: `inset(0 0 0 ${deskCompareSplit}%)` }}
                      >
                        <img
                          src={
                            enhancedSamplePreview ||
                            '/src/assets/images/sample_invoice_desk_1796496396693.jpg'
                          }
                          alt="Flattened Super-Magic optical scan"
                          referrerPolicy="no-referrer"
                          className={`w-full h-full object-contain ${
                            enhancedSamplePreview ? '' : 'grayscale contrast-150 brightness-110'
                          }`}
                        />
                      </div>

                      {/* Divider & Drag Handle */}
                      <div
                        className="absolute top-0 bottom-0 w-0.5 bg-teal-400 pointer-events-none"
                        style={{ left: `${deskCompareSplit}%` }}
                      >
                        <div className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-7 h-7 rounded-full bg-teal-600 text-white border-2 border-white shadow-md flex items-center justify-center">
                          <MoveHorizontal className="w-3.5 h-3.5" />
                        </div>
                      </div>

                      <input
                        type="range"
                        min={8}
                        max={92}
                        value={deskCompareSplit}
                        onChange={(e) => setDeskCompareSplit(Number(e.target.value))}
                        aria-label="Compare raw desk capture and flattened optical scan"
                        className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                      />
                    </div>

                    <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Slide to inspect warp &amp; shadow cleanup</span>
                      {activeDocuments.some((d) => d.id === 'doc-sample-invoice') && (
                        <button
                          type="button"
                          onClick={() => setEditingDocId('doc-sample-invoice')}
                          className="font-semibold text-teal-700 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          Open Sample →
                        </button>
                      )}
                    </div>
                  </div>
                </section>

                {/* Document Library Controls */}
                <section className="space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-1 p-1 bg-slate-200/70 dark:bg-[#111827] border border-slate-200/80 dark:border-slate-800 rounded-xl overflow-x-auto">
                      {CATEGORIES.map((cat) => {
                        const active = selectedCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setSelectedCategory(cat)}
                            className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                              active
                                ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                                : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                            }`}
                          >
                            {cat}
                          </button>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-2">
                      {/* Mobile-only search input */}
                      <div className="relative flex-1 sm:hidden">
                        <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                        <input
                          type="search"
                          value={searchQuery}
                          onChange={(e) => setSearchQuery(e.target.value)}
                          placeholder={t(language, 'searchPlaceholder')}
                          aria-label="Search documents"
                          className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs focus:outline-none focus:border-teal-600"
                        />
                      </div>

                      <select
                        value={sortBy}
                        onChange={(e) =>
                          setSortBy(e.target.value as 'recent' | 'name' | 'pages')
                        }
                        aria-label="Sort documents"
                        className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
                      >
                        <option value="recent">{t(language, 'sortNewest')}</option>
                        <option value="name">{t(language, 'sortName')}</option>
                        <option value="pages">{t(language, 'sortPages')}</option>
                      </select>

                      {filteredDocs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            if (
                              selectedDocIds.length === filteredDocs.length &&
                              filteredDocs.length > 0
                            ) {
                              setSelectedDocIds([]);
                            } else {
                              setSelectedDocIds(filteredDocs.map((d) => d.id));
                            }
                          }}
                          className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap ${
                            selectedDocIds.length > 0
                              ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                              : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] text-slate-700 dark:text-slate-200 hover:border-teal-500'
                          }`}
                        >
                          <CheckSquare className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                          <span>
                            {selectedDocIds.length === filteredDocs.length &&
                            filteredDocs.length > 0
                              ? t(language, 'clearSelection')
                              : t(language, 'selectAll')}
                          </span>
                        </button>
                      )}

                      <div className="flex items-center bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg p-0.5">
                        <button
                          type="button"
                          onClick={() => setLayoutMode('grid')}
                          aria-label="Grid view"
                          className={`p-1.5 rounded-md cursor-pointer ${
                            layoutMode === 'grid'
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                              : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                          }`}
                        >
                          <LayoutGrid className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setLayoutMode('list')}
                          aria-label="List view"
                          className={`p-1.5 rounded-md cursor-pointer ${
                            layoutMode === 'list'
                              ? 'bg-slate-100 dark:bg-slate-800 text-slate-900 dark:text-white'
                              : 'text-slate-400 hover:text-slate-700 dark:hover:text-slate-200'
                          }`}
                        >
                          <List className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {filteredDocs.length === 0 ? (
                    <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-3">
                      <div className="w-12 h-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center mx-auto">
                        <FolderOpen className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-slate-900 dark:text-white">
                        {t(language, 'emptyTitle')}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                        {t(language, 'emptySubtitle')}
                      </p>
                      <button
                        type="button"
                        onClick={() => setCameraModalMode('document')}
                        className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
                      >
                        <Camera className="w-4 h-4" />
                        <span>{t(language, 'scanFirst')}</span>
                      </button>
                    </div>
                  ) : layoutMode === 'grid' ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-5">
                      {filteredDocs.map((doc) => {
                        const cover = doc.pages[0]?.processedUrl;
                        const isSelected = selectedDocIds.includes(doc.id);
                        const hasStack = doc.pages.length > 1;
                        return (
                          <div
                            key={doc.id}
                            className={`relative ${hasStack ? 'pb-1.5 pr-1.5' : ''}`}
                          >
                            {hasStack && (
                              <div
                                aria-hidden="true"
                                className="absolute inset-0 top-1.5 left-1.5 rounded-xl bg-stone-200/80 dark:bg-slate-800/70 border border-stone-300 dark:border-slate-700"
                              />
                            )}
                            <div
                              onClick={() => setEditingDocId(doc.id)}
                              role="button"
                              tabIndex={0}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  setEditingDocId(doc.id);
                                }
                              }}
                              className={`relative group bg-[#faf9f5] dark:bg-[#111622] rounded-xl border overflow-hidden transition-colors cursor-pointer flex flex-col ${
                                isSelected
                                  ? 'border-teal-600 ring-2 ring-teal-500/25'
                                  : 'border-stone-200 dark:border-slate-800 hover:border-teal-500 dark:hover:border-teal-500'
                              }`}
                            >
                              <div className="aspect-[4/3] bg-stone-100 dark:bg-slate-900 overflow-hidden relative">
                                {cover && (
                                  <img
                                    src={cover}
                                    alt={doc.title}
                                    referrerPolicy="no-referrer"
                                    className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                                  />
                                )}
                              <button
                                type="button"
                                onClick={(e) => toggleSelectDoc(doc.id, e)}
                                aria-label={`Select ${doc.title}`}
                                className={`absolute top-2.5 left-2.5 w-6 h-6 rounded-md border flex items-center justify-center transition-opacity cursor-pointer shadow-sm ${
                                  isSelected
                                    ? 'bg-teal-600 border-teal-500 text-white opacity-100'
                                    : selectedDocIds.length > 0
                                    ? 'bg-white/95 dark:bg-slate-900/95 border-slate-300 dark:border-slate-600 text-transparent opacity-100'
                                    : 'bg-white/95 dark:bg-slate-900/95 border-slate-300 dark:border-slate-600 text-transparent opacity-0 group-hover:opacity-100'
                                }`}
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                            </div>

                            <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                    {doc.title}
                                  </h3>
                                  {doc.receiptTotal && (
                                    <span className="text-xs font-mono font-semibold text-teal-700 dark:text-teal-400 tabular-nums shrink-0">
                                      {doc.receiptTotal}
                                    </span>
                                  )}
                                </div>
                                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                                  <span>{doc.category}</span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {doc.pages.length}{' '}
                                    {doc.pages.length > 1
                                      ? t(language, 'pagesLabel')
                                      : t(language, 'pageLabel')}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>{formatDate(doc.updatedAt)}</span>
                                </div>
                              </div>

                              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                                <span className="text-xs font-semibold text-teal-700 dark:text-teal-400">
                                  {t(language, 'openStudio')}
                                </span>

                                <div className="flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSharingDoc(doc);
                                    }}
                                    title="Create shareable link"
                                    className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/60 transition-colors cursor-pointer"
                                    aria-label={`Share ${doc.title}`}
                                  >
                                    <Share2 className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => handleQuickExportPdf(doc, e)}
                                    title="Download PDF"
                                    className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/60 transition-colors cursor-pointer"
                                    aria-label={`Export ${doc.title} as PDF`}
                                  >
                                    <FileDown className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => handleQuickExportZip(doc, e)}
                                    title="Download .ZIP archive"
                                    className="p-1.5 rounded-lg text-slate-500 dark:text-slate-400 hover:text-teal-700 dark:hover:text-teal-400 hover:bg-teal-50 dark:hover:bg-teal-950/60 transition-colors cursor-pointer"
                                    aria-label={`Export ${doc.title} as ZIP`}
                                  >
                                    <FileArchive className="w-3.5 h-3.5" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={(e) => handleDeleteDoc(doc.id, e)}
                                    title="Delete document"
                                    className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 transition-colors cursor-pointer"
                                    aria-label={`Delete ${doc.title}`}
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </div>
                            </div>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="bg-white dark:bg-[#111827] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
                      {filteredDocs.map((doc) => {
                        const isSelected = selectedDocIds.includes(doc.id);
                        return (
                        <div
                          key={doc.id}
                          onClick={() => setEditingDocId(doc.id)}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              setEditingDocId(doc.id);
                            }
                          }}
                          className={`px-4 py-3 flex items-center justify-between gap-4 transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-teal-50/70 dark:bg-teal-950/30'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                          }`}
                        >
                          <div className="flex items-center gap-3.5 min-w-0">
                            <button
                              type="button"
                              onClick={(e) => toggleSelectDoc(doc.id, e)}
                              aria-label={`Select ${doc.title}`}
                              className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 cursor-pointer transition-colors ${
                                isSelected
                                  ? 'bg-teal-600 border-teal-600 text-white'
                                  : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-transparent hover:border-teal-500'
                              }`}
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <img
                              src={doc.pages[0]?.processedUrl}
                              alt={doc.title}
                              referrerPolicy="no-referrer"
                              className="w-10 h-13 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                            />
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                                  {doc.title}
                                </h3>
                                {doc.receiptTotal && (
                                  <span className="text-xs font-mono font-semibold text-teal-700 dark:text-teal-400 tabular-nums">
                                    {doc.receiptTotal}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                                <span>{doc.category}</span>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {doc.pages.length}{' '}
                                  {doc.pages.length > 1
                                    ? t(language, 'pagesLabel')
                                    : t(language, 'pageLabel')}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span>{formatDate(doc.updatedAt)}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSharingDoc(doc);
                              }}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                            >
                              <Share2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                              <span className="hidden sm:inline">Share</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleQuickExportPdf(doc, e)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                            >
                              <FileDown className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                              <span className="hidden sm:inline">PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleQuickExportZip(doc, e)}
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                            >
                              <FileArchive className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                              <span className="hidden sm:inline">ZIP</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => handleDeleteDoc(doc.id, e)}
                              className="p-2 rounded-lg text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 cursor-pointer"
                              aria-label={`Delete ${doc.title}`}
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}

            {activeView === 'tools' && (
              <Suspense fallback={<LazyFallback />}>
                <PdfToolsView
                  documents={activeDocuments}
                  savedSignatures={savedSignatures}
                  onSaveSignature={(sig) =>
                    setSavedSignatures((prev) => [sig, ...prev.slice(0, 11)])
                  }
                  initialTool={pdfToolTarget}
                  preloadedPdf={preloadedPdfForTools}
                  onImportPdfAsDocument={async (title, renderedPages) => {
                    const pages = await Promise.all(
                      renderedPages.map((pg) => buildPageFromImage(pg.dataUrl, false))
                    );
                    const newDoc: ScanDocument = {
                      id: `doc-${Date.now()}`,
                      title,
                      category: 'Contracts',
                      createdAt: Date.now(),
                      updatedAt: Date.now(),
                      pages,
                    };
                    setDocuments((prev) => [newDoc, ...prev]);
                    setEditingDocId(newDoc.id);
                  }}
                />
              </Suspense>
            )}

            {activeView === 'ocr' && (
              <Suspense fallback={<LazyFallback />}>
                <OcrReaderView documents={activeDocuments} />
              </Suspense>
            )}

            {activeView === 'study' && (
              <Suspense fallback={<LazyFallback />}>
                <StudyRevisionView
                  documents={activeDocuments}
                  preloadedSource={preloadedStudySource}
                  onUpdateDocument={(updated) =>
                    setDocuments((prev) =>
                      prev.map((d) => (d.id === updated.id ? updated : d))
                    )
                  }
                  onSaveNotesAsDocument={(title, markdown) => {
                    const canvas = document.createElement('canvas');
                    canvas.width = 1240;
                    canvas.height = 1754;
                    const ctx = canvas.getContext('2d');
                    if (ctx) {
                      ctx.fillStyle = '#faf9f5';
                      ctx.fillRect(0, 0, canvas.width, canvas.height);
                      ctx.fillStyle = '#0f766e';
                      ctx.fillRect(0, 0, canvas.width, 16);
                      ctx.fillStyle = '#0f172a';
                      ctx.font = 'bold 34px "Plus Jakarta Sans", sans-serif';
                      ctx.fillText(title.slice(0, 64), 64, 96);
                      ctx.fillStyle = '#334155';
                      ctx.font = '21px "DM Sans", sans-serif';
                      let y = 158;
                      const lines = markdown.split('\n');
                      for (const raw of lines) {
                        if (y > 1680) break;
                        const clean = raw.replace(/^#+\s*/, '').replace(/\*\*/g, '');
                        const words = clean.split(' ');
                        let curr = '';
                        for (const w of words) {
                          const test = curr ? `${curr} ${w}` : w;
                          if (ctx.measureText(test).width > 1100) {
                            ctx.fillText(curr, 64, y);
                            y += 32;
                            curr = w;
                            if (y > 1680) break;
                          } else {
                            curr = test;
                          }
                        }
                        if (curr && y <= 1680) {
                          ctx.fillText(curr, 64, y);
                          y += raw.startsWith('#') ? 40 : 30;
                        } else if (!raw.trim()) {
                          y += 14;
                        }
                      }
                    }
                    const sheetUrl = canvas.toDataURL('image/jpeg', 0.9);
                    const page: ScannedPage = {
                      id: `page-study-${Date.now()}`,
                      originalUrl: sheetUrl,
                      croppedUrl: sheetUrl,
                      processedUrl: sheetUrl,
                      corners: [
                        { x: 0.01, y: 0.01 },
                        { x: 0.99, y: 0.01 },
                        { x: 0.99, y: 0.99 },
                        { x: 0.01, y: 0.99 },
                      ],
                      rotation: 0,
                      filter: 'original',
                      brightness: 0,
                      contrast: 0,
                      signatures: [],
                      brushStrokes: [],
                      textAnnotations: [],
                      watermark: { ...DEFAULT_WATERMARK },
                      ocrText: markdown,
                      width: 1240,
                      height: 1754,
                    };
                    const newDoc: ScanDocument = {
                      id: `doc-${Date.now()}`,
                      title,
                      category: 'Notes',
                      createdAt: Date.now(),
                      updatedAt: Date.now(),
                      pages: [page],
                    };
                    setDocuments((prev) => [newDoc, ...prev]);
                  }}
                />
              </Suspense>
            )}

            {activeView === 'trash' && (
              <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 py-6 pb-24 lg:pb-12 space-y-6">
                <div className="flex flex-wrap items-center justify-between gap-4 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl p-5">
                  <div>
                    <h1 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      <Trash2 className="w-5 h-5 text-rose-500" />
                      <span>{t(language, 'navTrash')}</span>
                      <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        ({trashedDocuments.length})
                      </span>
                    </h1>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                      {t(language, 'trashSubtitle')}
                    </p>
                  </div>

                  {trashedDocuments.length > 0 && (
                    <div className="flex items-center gap-2">
                      {!confirmEmptyTrash ? (
                        <button
                          type="button"
                          onClick={() => setConfirmEmptyTrash(true)}
                          className="px-3.5 py-2 rounded-lg border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/50 text-xs font-semibold cursor-pointer"
                        >
                          {t(language, 'emptyTrash')}
                        </button>
                      ) : (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={handleEmptyTrash}
                            className="px-3 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            Confirm Delete All
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmEmptyTrash(false)}
                            className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {trashedDocuments.length === 0 ? (
                  <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-12 text-center space-y-2">
                    <Trash2 className="w-8 h-8 text-slate-400 mx-auto" />
                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {t(language, 'trashEmpty')}
                    </h3>
                  </div>
                ) : (
                  <div className="bg-white dark:bg-[#111827] rounded-xl border border-slate-200 dark:border-slate-800 divide-y divide-slate-100 dark:divide-slate-800 overflow-hidden">
                    {trashedDocuments.map((doc) => (
                      <div
                        key={doc.id}
                        className="px-4 py-3.5 flex flex-wrap items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-3.5 min-w-0">
                          <img
                            src={doc.pages[0]?.processedUrl}
                            alt={doc.title}
                            referrerPolicy="no-referrer"
                            className="w-10 h-13 rounded-lg object-cover border border-slate-200 dark:border-slate-700 shrink-0 opacity-75"
                          />
                          <div className="min-w-0">
                            <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                              {doc.title}
                            </h3>
                            <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                              {doc.category} · {doc.pages.length}{' '}
                              {doc.pages.length > 1
                                ? t(language, 'pagesLabel')
                                : t(language, 'pageLabel')}{' '}
                              · Deleted {formatDate(doc.deletedAt || doc.updatedAt)}
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleRestoreDocs([doc.id])}
                            className="px-3 py-1.5 rounded-lg border border-teal-200 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/40 text-teal-700 dark:text-teal-300 hover:bg-teal-100 dark:hover:bg-teal-900/50 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{t(language, 'restoreDoc')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handlePermanentDeleteDoc(doc.id)}
                            className="px-3 py-1.5 rounded-lg border border-rose-200 dark:border-rose-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 text-xs font-semibold cursor-pointer"
                          >
                            {t(language, 'deleteForever')}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {activeView === 'id-sign' && (
              <Suspense fallback={<LazyFallback />}>
                <IdSignView
                  documents={activeDocuments}
                  savedSignatures={savedSignatures}
                  qrHistory={qrHistory}
                  onSaveSignature={(sig) =>
                    setSavedSignatures((prev) => [sig, ...prev])
                  }
                  onDeleteSignature={(id) =>
                    setSavedSignatures((prev) => prev.filter((s) => s.id !== id))
                  }
                  onCreateIdDocument={async (sheetUrl, title) => {
                    const page = await buildPageFromImage(sheetUrl, false);
                    const newDoc: ScanDocument = {
                      id: `doc-${Date.now()}`,
                      title,
                      category: 'ID Cards',
                      createdAt: Date.now(),
                      updatedAt: Date.now(),
                      pages: [page],
                      isIdCard: true,
                    };
                    setDocuments((prev) => [newDoc, ...prev]);
                    setEditingDocId(newDoc.id);
                  }}
                  onOpenIdCamera={() => setCameraModalMode('id-card')}
                  onOpenQrCamera={() => setCameraModalMode('qr')}
                  onDeleteQrRecord={(id) =>
                    setQrHistory((prev) => prev.filter((q) => q.id !== id))
                  }
                />
              </Suspense>
            )}
          </main>
        )}
      </div>

      {/* Floating Multi-Document Bulk Action Bar */}
      {activeView === 'documents' && !activeEditingDoc && selectedDocIds.length > 0 && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-2xl bg-slate-900 dark:bg-[#0f172a] border border-teal-500/50 text-white rounded-2xl shadow-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <span className="text-xs font-bold text-teal-400 tabular-nums">
              {selectedDocIds.length} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedDocIds([])}
              className="text-[11px] text-slate-300 hover:text-white underline cursor-pointer"
            >
              {t(language, 'clearSelection')}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleBulkMergePdf}
              className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              {bulkBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <FileDown className="w-3.5 h-3.5" />
              )}
              <span>{t(language, 'mergeSelectedPdf')}</span>
            </button>

            <button
              type="button"
              disabled={bulkBusy}
              onClick={handleBulkZipExport}
              className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-50 text-slate-100 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FileArchive className="w-3.5 h-3.5 text-teal-400" />
              <span>{t(language, 'bulkZip')}</span>
            </button>

            <select
              value=""
              onChange={(e) => {
                if (e.target.value) {
                  handleBulkMoveFolder(
                    e.target.value as Exclude<DocCategory, 'All'>
                  );
                }
              }}
              aria-label="Move selected documents to folder"
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-semibold cursor-pointer focus:outline-none"
            >
              <option value="">Move to...</option>
              <option value="Notes">Notes</option>
              <option value="Receipts">Receipts</option>
              <option value="Contracts">Contracts</option>
              <option value="ID Cards">ID Cards</option>
            </select>

            <button
              type="button"
              onClick={handleBulkMoveToTrash}
              className="px-3 py-1.5 rounded-lg bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{t(language, 'moveToTrash')}</span>
            </button>
          </div>
        </div>
      )}

      {/* Undo Soft Delete Toast */}
      {undoTrashToast && (
        <div className="fixed bottom-20 lg:bottom-6 right-5 z-50 bg-slate-900 dark:bg-[#111827] border border-slate-700 text-white rounded-xl shadow-2xl px-4 py-3 flex items-center gap-3 text-xs">
          <span className="truncate max-w-[200px]">
            <strong>{undoTrashToast.label}</strong> · {t(language, 'movedToTrash')}
          </span>
          <button
            type="button"
            onClick={() => handleRestoreDocs(undoTrashToast.ids)}
            className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-semibold flex items-center gap-1 cursor-pointer shrink-0"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{t(language, 'undoAction')}</span>
          </button>
          <button
            type="button"
            onClick={() => setUndoTrashToast(null)}
            className="text-slate-400 hover:text-white cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {authError && (
        <div
          role="alert"
          className="fixed bottom-20 lg:bottom-6 left-5 z-50 max-w-md bg-rose-950/95 border border-rose-700/80 text-rose-100 rounded-xl shadow-2xl px-4 py-3 flex items-start gap-3 text-xs"
        >
          <AlertCircle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
          <span className="leading-relaxed flex-1">{authError}</span>
          <button
            type="button"
            onClick={() => setAuthError(null)}
            className="text-rose-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Dismiss auth error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <OfflineIndicator />

      {sharingDoc && (
        <ShareModal
          document={sharingDoc}
          currentUser={currentUser}
          onSignIn={() => handleGoogleSignIn({ rethrow: true })}
          onClose={() => setSharingDoc(null)}
        />
      )}

      {cameraModalMode && (
        <Suspense fallback={<LazyFallback />}>
          <CameraScannerModal
            initialMode={cameraModalMode}
            onClose={() => {
              setCameraModalMode(null);
              setAppendTargetDocId(null);
            }}
            onComplete={handleCameraComplete}
            onQrDecoded={(content) =>
              setQrHistory((prev) => [
                { id: `qr-${Date.now()}`, content, createdAt: Date.now() },
                ...prev.filter((q) => q.content !== content),
              ])
            }
          />
        </Suspense>
      )}

      {pendingCrop && (
        <Suspense fallback={<LazyFallback />}>
          <PerspectiveCropper
            imageUrl={pendingCrop.imageUrl}
            initialCorners={pendingCrop.corners}
            initialRotation={0}
            onCancel={() => setPendingCrop(null)}
            onApply={handlePendingCropApply}
          />
        </Suspense>
      )}

      {pendingBatchImages && (
        <Suspense fallback={<LazyFallback />}>
          <BatchReviewModal
            rawImages={pendingBatchImages}
            onCancel={() => setPendingBatchImages(null)}
            onConfirm={(title, pages) => {
              setPendingBatchImages(null);
              const newDoc: ScanDocument = {
                id: `doc-${Date.now()}`,
                title,
                category: 'Notes',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                pages,
              };
              setDocuments((prev) => [newDoc, ...prev]);
              setEditingDocId(newDoc.id);
            }}
          />
        </Suspense>
      )}

      {pendingBookSpreads && (
        <Suspense fallback={<LazyFallback />}>
          <BookSplitModal
            spreadImages={pendingBookSpreads}
            onCancel={() => setPendingBookSpreads(null)}
            onConfirm={(halves, titleSuggestion) => {
              setPendingBookSpreads(null);
              const pages: ScannedPage[] = halves.map((h, i) => ({
                id: `page-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
                originalUrl: h.croppedUrl,
                croppedUrl: h.croppedUrl,
                processedUrl: h.processedUrl,
                corners: [
                  { x: 0.01, y: 0.01 },
                  { x: 0.99, y: 0.01 },
                  { x: 0.99, y: 0.99 },
                  { x: 0.01, y: 0.99 },
                ],
                rotation: 0,
                filter: h.filter,
                brightness: 0,
                contrast: 0,
                signatures: [],
                brushStrokes: [],
                textAnnotations: [],
                watermark: { ...DEFAULT_WATERMARK },
                width: h.width,
                height: h.height,
              }));
              if (pages.length > 0) {
                const newDoc: ScanDocument = {
                  id: `doc-${Date.now()}`,
                  title: titleSuggestion,
                  category: 'Notes',
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                  pages,
                };
                setDocuments((prev) => [newDoc, ...prev]);
                setEditingDocId(newDoc.id);
              }
            }}
          />
        </Suspense>
      )}

      {/* Global Drag-and-Drop Overlay Scrim */}
      {globalDragActive && (
        <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-6 pointer-events-none">
          <div className="max-w-md w-full rounded-2xl border-2 border-dashed border-teal-400 bg-[#0c1018]/95 p-8 text-center space-y-2.5 shadow-2xl">
            <div className="w-12 h-12 rounded-2xl bg-teal-600/20 text-teal-400 flex items-center justify-center mx-auto">
              <Upload className="w-6 h-6" />
            </div>
            <h3 className="text-base font-bold text-white">
              Drop PDF or Image onto Desk
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Compress under 500 KB, extract offline text, format 300×300 portal photos, or scan in Studio.
            </p>
          </div>
        </div>
      )}

      {/* Ctrl/Cmd+K Universal Command Palette */}
      {showCommandPalette && (
        <CommandPaletteModal
          documents={activeDocuments}
          theme={theme}
          onClose={() => setShowCommandPalette(false)}
          onStartCamera={(mode) => {
            setAppendTargetDocId(null);
            setCameraModalMode(mode);
          }}
          onOpenPdfTool={(tool) => {
            setPdfToolTarget(tool);
            setEditingDocId(null);
            setActiveView('tools');
          }}
          onNavigateView={(view) => {
            setEditingDocId(null);
            setActiveView(view);
          }}
          onOpenDocument={(docId) => {
            setActiveView('documents');
            setEditingDocId(docId);
          }}
          onToggleTheme={() => setTheme((th) => (th === 'dark' ? 'light' : 'dark'))}
          onToggleLanguage={() => setLanguage((l) => (l === 'en' ? 'bn' : 'en'))}
        />
      )}

      {/* Global Dropped File Smart Action Dock */}
      {smartDropPayload && (
        <Suspense fallback={<LazyFallback />}>
          <SmartDropDock
            payload={smartDropPayload}
            onClose={() => setSmartDropPayload(null)}
            onOpenPdfInEditor={async (bytes, title) => {
              const { renderPdfToImages } = await import('./utils/pdfEngine');
              const pages = await renderPdfToImages(bytes, 1.8, 25);
              if (pages.length === 0) return;
              const builtPages = await Promise.all(
                pages.map((p) => buildPageFromImage(p.dataUrl, false))
              );
              const newDoc: ScanDocument = {
                id: `doc-${Date.now()}`,
                title: title.replace(/\.pdf$/i, ''),
                category: 'Contracts',
                createdAt: Date.now(),
                updatedAt: Date.now(),
                pages: builtPages,
              };
              setDocuments((prev) => [newDoc, ...prev]);
              setActiveView('documents');
              setEditingDocId(newDoc.id);
            }}
            onRoutePdfToTool={(tool, fileInfo) => {
              setPdfToolTarget(tool);
              setPreloadedPdfForTools({ ...fileInfo, key: Date.now() });
              setEditingDocId(null);
              setActiveView('tools');
            }}
            onRouteImagesToScanner={(files) => {
              const dt = new DataTransfer();
              files.forEach((f) => dt.items.add(f));
              handleQuickFileUpload(dt.files);
            }}
            onRouteToStudy={(dropped) => {
              if (dropped.kind === 'pdf' && dropped.pdfBytes) {
                setPreloadedStudySource({
                  kind: 'pdfBytes',
                  name: dropped.name,
                  bytes: dropped.pdfBytes,
                  sizeBytes: dropped.sizeBytes,
                  key: Date.now(),
                });
              } else if (dropped.kind === 'images' && dropped.imageFiles) {
                setPreloadedStudySource({
                  kind: 'images',
                  name: dropped.name,
                  files: dropped.imageFiles,
                  key: Date.now(),
                });
              }
              setEditingDocId(null);
              setActiveView('study');
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
