import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Calendar,
  Check,
  CheckSquare,
  ChevronLeft,
  Columns2,
  Copy,
  Crop,
  Download,
  Eraser,
  FileArchive,
  FileDown,
  FileSpreadsheet,
  FileText,
  GraduationCap,
  Highlighter,
  ImagePlus,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  PenTool,
  Plus,
  Redo2,
  RotateCw,
  ScanText,
  ScrollText,
  Share2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Type,
  Undo2,
  Wand2,
  ZoomIn,
} from 'lucide-react';
import {
  AppLanguage,
  BrushStroke,
  DocCategory,
  Point,
  SavedSignature,
  ScanDocument,
  ScanFilter,
  ScannedPage,
  TextAnnotation,
  WatermarkConfig,
} from '../types/scanner';
import { t } from '../utils/i18n';
import {
  applyScanFilterAndOverlays,
  composeLongScrollImage,
  composeNUpSheetImages,
  DEFAULT_WATERMARK,
  generateFilterThumbnails,
  inspectPageOpticalHealth,
  PageOpticalHealth,
  perspectiveWarp,
  splitBookSpread,
} from '../utils/imageProcessing';
import { compactImageForUpload, postApiJson } from '../utils/apiClient';
import {
  mapLanguageHintToTesseract,
  runOfflineWasmOcr,
} from '../utils/offlineOcr';
import {
  downloadBlob,
  downloadWordDocument,
  exportDocumentAsZip,
  exportDocumentToPdf,
  exportImageListToPdf,
  PdfExportOptions,
} from '../utils/pdfEngine';
import { BookSplitModal } from './BookSplitModal';
import { PerspectiveCropper } from './PerspectiveCropper';
import { SignaturePadModal } from './SignaturePadModal';

interface DocumentEditorProps {
  document: ScanDocument;
  language: AppLanguage;
  savedSignatures: SavedSignature[];
  onSaveSignature: (sig: SavedSignature) => void;
  onUpdateDocument: (doc: ScanDocument) => void;
  onShareDocument?: (doc: ScanDocument) => void;
  onOpenStudyQuiz?: (docId: string) => void;
  onBack: () => void;
  onAddPageFromCamera: () => void;
}

const FILTER_OPTIONS: Array<{ id: ScanFilter; label: string; desc: string }> = [
  { id: 'original', label: 'Original', desc: 'Unaltered' },
  { id: 'magic', label: 'Super Magic', desc: 'White paper & ink' },
  { id: 'bw', label: 'Crisp B&W', desc: 'Adaptive scan' },
  { id: 'clear', label: 'Clear Color', desc: 'Natural balance' },
  { id: 'deshadow', label: 'De-Shadow Pro', desc: 'Shadow killer' },
  { id: 'grayscale', label: 'Eco Gray', desc: 'Toner-friendly' },
];

const WATERMARK_PRESETS = ['CONFIDENTIAL', 'COPY ONLY', 'VERIFIED', 'DRAFT'];
const ANNOTATION_COLORS = ['#0f172a', '#0f766e', '#dc2626', '#1d4ed8'];
const VALID_FOLDERS: Array<Exclude<DocCategory, 'All'>> = [
  'Receipts',
  'Contracts',
  'ID Cards',
  'Notes',
];

export const DocumentEditor: React.FC<DocumentEditorProps> = ({
  document: doc,
  language,
  savedSignatures,
  onSaveSignature,
  onUpdateDocument,
  onShareDocument,
  onOpenStudyQuiz,
  onBack,
  onAddPageFromCamera,
}) => {
  const [activePageIdx, setActivePageIdx] = useState(0);
  const [inspectorTab, setInspectorTab] = useState<
    'enhance' | 'clean' | 'sign' | 'ocr'
  >('enhance');
  const [isProcessing, setIsProcessing] = useState(false);
  const [batchMessage, setBatchMessage] = useState<string | null>(null);
  const [showCropper, setShowCropper] = useState(false);
  const [showBookSplit, setShowBookSplit] = useState(false);
  const [showSignaturePad, setShowSignaturePad] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  // Split Before / After Compare slider
  const [compareMode, setCompareMode] = useState(false);
  const [compareSplit, setCompareSplit] = useState(50);

  // Magic Eraser / Redact / Highlighter Brush & Annotations
  const [brushTool, setBrushTool] = useState<
    'none' | 'erase' | 'redact' | 'highlight'
  >('none');
  const [brushSize, setBrushSize] = useState<number>(0.028);
  const [drawingPoints, setDrawingPoints] = useState<Point[] | null>(null);
  const [newAnnotationText, setNewAnnotationText] = useState('');
  const [newAnnotationColor, setNewAnnotationColor] = useState('#0f766e');
  const [draggingAnnId, setDraggingAnnId] = useState<string | null>(null);

  // Live miniature filter thumbnails for active page
  const [filterThumbs, setFilterThumbs] = useState<Partial<Record<ScanFilter, string>>>(
    {}
  );
  const [pageHealth, setPageHealth] = useState<PageOpticalHealth | null>(null);
  const [dismissedHealthPageId, setDismissedHealthPageId] = useState<string | null>(null);

  // Undo / Redo stacks (capped at 15 snapshots)
  const [undoStack, setUndoStack] = useState<ScannedPage[][]>([]);
  const [redoStack, setRedoStack] = useState<ScannedPage[][]>([]);

  const [pdfOptions, setPdfOptions] = useState<PdfExportOptions>({
    pageSize: 'a4',
    quality: 'high',
    marginMm: 8,
    password: '',
    includePageNumbers: false,
    searchablePdf: true,
  });
  const [isExporting, setIsExporting] = useState(false);
  const [stageZoom, setStageZoom] = useState<'fit' | 1 | 1.5 | 2>('fit');
  const [spacePeeking, setSpacePeeking] = useState(false);

  // OCR & AI Auto-Rename state
  const [ocrLoading, setOcrLoading] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<{ done: number; total: number } | null>(
    null
  );
  const [autoRenameLoading, setAutoRenameLoading] = useState(false);
  const [ocrError, setOcrError] = useState<string | null>(null);
  const [ocrLanguageHint, setOcrLanguageHint] = useState<string>('auto');
  const [ocrMode, setOcrMode] = useState<'text' | 'table' | 'translate'>('table');
  const [ocrTargetLang, setOcrTargetLang] = useState<string>('Bengali');
  const [offlineOcrStatus, setOfflineOcrStatus] = useState<string | null>(null);
  const [ocrSuggestedTitle, setOcrSuggestedTitle] = useState<string | null>(null);
  const [ocrSuggestedCategory, setOcrSuggestedCategory] = useState<
    Exclude<DocCategory, 'All'> | null
  >(null);
  const [ocrReceiptTotal, setOcrReceiptTotal] = useState<string | null>(null);
  const [ocrFields, setOcrFields] = useState<Array<{ label: string; value: string }>>(
    []
  );
  const [ocrCsv, setOcrCsv] = useState('');
  const [copiedText, setCopiedText] = useState(false);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const [sigAction, setSigAction] = useState<{
    id: string;
    mode: 'move' | 'resize';
  } | null>(null);

  const fileAddRef = useRef<HTMLInputElement | null>(null);

  const safeIdx = Math.min(activePageIdx, Math.max(0, doc.pages.length - 1));
  const activePage: ScannedPage | undefined = doc.pages[safeIdx];

  useEffect(() => {
    if (!activePage?.croppedUrl) return;
    let cancelled = false;
    generateFilterThumbnails(activePage.croppedUrl)
      .then((thumbs) => {
        if (!cancelled) setFilterThumbs(thumbs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePage?.croppedUrl]);

  useEffect(() => {
    if (!activePage?.processedUrl) {
      setPageHealth(null);
      return;
    }
    let cancelled = false;
    inspectPageOpticalHealth(activePage.processedUrl)
      .then((res) => {
        if (!cancelled) setPageHealth(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [activePage?.processedUrl]);

  const showToast = (msg: string) => {
    setBatchMessage(msg);
    setTimeout(() => setBatchMessage(null), 2400);
  };

  const commitPagesWithHistory = (nextPages: ScannedPage[]) => {
    setUndoStack((prev) => [...prev.slice(-14), doc.pages]);
    setRedoStack([]);
    onUpdateDocument({
      ...doc,
      updatedAt: Date.now(),
      pages: nextPages,
    });
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prevPages = undoStack[undoStack.length - 1];
    setUndoStack((prev) => prev.slice(0, -1));
    setRedoStack((prev) => [...prev.slice(-14), doc.pages]);
    onUpdateDocument({ ...doc, updatedAt: Date.now(), pages: prevPages });
  };

  const handleRedo = () => {
    if (redoStack.length === 0) return;
    const nextPages = redoStack[redoStack.length - 1];
    setRedoStack((prev) => prev.slice(0, -1));
    setUndoStack((prev) => [...prev.slice(-14), doc.pages]);
    onUpdateDocument({ ...doc, updatedAt: Date.now(), pages: nextPages });
  };

  useEffect(() => {
    const isTypingTarget = (target: EventTarget | null) => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }

      if (isTypingTarget(e.target)) return;

      if (e.code === 'Space') {
        e.preventDefault();
        setSpacePeeking(true);
      } else if (e.key === '[') {
        setActivePageIdx((idx) => Math.max(0, idx - 1));
      } else if (e.key === ']') {
        setActivePageIdx((idx) => Math.min(doc.pages.length - 1, idx + 1));
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePeeking(false);
      }
    };

    const onBlur = () => setSpacePeeking(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  const updatePageDirect = (
    pageId: string,
    updater: (p: ScannedPage) => ScannedPage
  ) => {
    const nextPages = doc.pages.map((p) => (p.id === pageId ? updater(p) : p));
    onUpdateDocument({
      ...doc,
      updatedAt: Date.now(),
      pages: nextPages,
    });
  };

  const reprocessPage = async (page: ScannedPage, recordHistory = false) => {
    setIsProcessing(true);
    try {
      const result = await applyScanFilterAndOverlays(page.croppedUrl, {
        filter: page.filter,
        brightness: page.brightness,
        contrast: page.contrast,
        sharpness: page.sharpness ?? 30,
        signatures: page.signatures,
        brushStrokes: page.brushStrokes || [],
        textAnnotations: page.textAnnotations || [],
        watermark: page.watermark,
      });
      const updatedPage: ScannedPage = {
        ...page,
        processedUrl: result.dataUrl,
        width: result.width,
        height: result.height,
      };
      const nextPages = doc.pages.map((p) =>
        p.id === page.id ? updatedPage : p
      );
      if (recordHistory) {
        commitPagesWithHistory(nextPages);
      } else {
        onUpdateDocument({ ...doc, updatedAt: Date.now(), pages: nextPages });
      }
    } catch {
      showToast('Unable to reprocess this page image.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleApplyCrop = async (
    corners: [Point, Point, Point, Point],
    rotation: number
  ) => {
    if (!activePage) return;
    setShowCropper(false);
    setIsProcessing(true);
    try {
      const warped = await perspectiveWarp(activePage.originalUrl, corners, rotation);
      const filtered = await applyScanFilterAndOverlays(warped.dataUrl, {
        filter: activePage.filter,
        brightness: activePage.brightness,
        contrast: activePage.contrast,
        sharpness: activePage.sharpness ?? 30,
        signatures: activePage.signatures,
        brushStrokes: activePage.brushStrokes || [],
        textAnnotations: activePage.textAnnotations || [],
        watermark: activePage.watermark,
      });
      const nextPages = doc.pages.map((p) =>
        p.id === activePage.id
          ? {
              ...p,
              corners,
              rotation,
              croppedUrl: warped.dataUrl,
              processedUrl: filtered.dataUrl,
              width: filtered.width,
              height: filtered.height,
            }
          : p
      );
      commitPagesWithHistory(nextPages);
    } catch {
      showToast('Unable to crop this page image.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleQuickRotate = async () => {
    if (!activePage) return;
    const nextRot = (activePage.rotation + 90) % 360;
    await handleApplyCrop(activePage.corners, nextRot);
  };

  const handleSplitBookSpread = () => {
    if (!activePage) return;
    setShowBookSplit(true);
  };

  const handleFilterChange = async (filter: ScanFilter) => {
    if (!activePage) return;
    const updated: ScannedPage = { ...activePage, filter };
    await reprocessPage(updated, true);
  };

  const handleApplyFilterAllPages = async () => {
    if (!activePage || doc.pages.length < 2) return;
    setIsProcessing(true);
    try {
      const nextPages = await Promise.all(
        doc.pages.map(async (p) => {
          const res = await applyScanFilterAndOverlays(p.croppedUrl, {
            filter: activePage.filter,
            brightness: activePage.brightness,
            contrast: activePage.contrast,
            sharpness: activePage.sharpness ?? 30,
            signatures: p.signatures,
            brushStrokes: p.brushStrokes || [],
            textAnnotations: p.textAnnotations || [],
            watermark: p.watermark,
          });
          return {
            ...p,
            filter: activePage.filter,
            brightness: activePage.brightness,
            contrast: activePage.contrast,
            sharpness: activePage.sharpness ?? 30,
            processedUrl: res.dataUrl,
            width: res.width,
            height: res.height,
          };
        })
      );
      commitPagesWithHistory(nextPages);
      showToast('Filter applied to all pages.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleApplyWatermarkAllPages = async () => {
    if (!activePage || doc.pages.length < 2) return;
    setIsProcessing(true);
    try {
      const nextPages = await Promise.all(
        doc.pages.map(async (p) => {
          const res = await applyScanFilterAndOverlays(p.croppedUrl, {
            filter: p.filter,
            brightness: p.brightness,
            contrast: p.contrast,
            sharpness: p.sharpness ?? 30,
            signatures: p.signatures,
            brushStrokes: p.brushStrokes || [],
            textAnnotations: p.textAnnotations || [],
            watermark: activePage.watermark,
          });
          return {
            ...p,
            watermark: { ...activePage.watermark },
            processedUrl: res.dataUrl,
            width: res.width,
            height: res.height,
          };
        })
      );
      commitPagesWithHistory(nextPages);
      showToast('Watermark applied to all pages.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAdjustmentCommit = async (
    brightness: number,
    contrast: number,
    sharpness: number
  ) => {
    if (!activePage) return;
    const updated: ScannedPage = { ...activePage, brightness, contrast, sharpness };
    await reprocessPage(updated, false);
  };

  // Signature handlers
  const handlePlaceSignature = async (dataUrl: string) => {
    if (!activePage) return;
    const newSig = {
      id: `sig-${Date.now()}`,
      dataUrl,
      x: 0.72,
      y: 0.82,
      width: 0.28,
      height: 0.12,
      rotation: 0,
    };
    const updated: ScannedPage = {
      ...activePage,
      signatures: [...activePage.signatures, newSig],
    };
    await reprocessPage(updated, true);
  };

  const handleRotateSignature = async (sigId: string) => {
    if (!activePage) return;
    const updated: ScannedPage = {
      ...activePage,
      signatures: activePage.signatures.map((s) =>
        s.id === sigId ? { ...s, rotation: ((s.rotation || 0) + 15) % 360 } : s
      ),
    };
    await reprocessPage(updated, true);
  };

  const handleRemoveSignature = async (sigId: string) => {
    if (!activePage) return;
    const updated: ScannedPage = {
      ...activePage,
      signatures: activePage.signatures.filter((s) => s.id !== sigId),
    };
    await reprocessPage(updated, true);
  };

  // Markup Brush & Text Annotation handlers
  const getNormalizedPoint = (clientX: number, clientY: number): Point | null => {
    if (!stageRef.current) return null;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0.01, Math.min(0.99, (clientX - rect.left) / rect.width)),
      y: Math.max(0.01, Math.min(0.99, (clientY - rect.top) / rect.height)),
    };
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (compareMode || inspectorTab !== 'clean' || brushTool === 'none') return;
    const pt = getNormalizedPoint(e.clientX, e.clientY);
    if (!pt) return;
    setDrawingPoints([pt]);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (drawingPoints && brushTool !== 'none' && inspectorTab === 'clean') {
      const pt = getNormalizedPoint(e.clientX, e.clientY);
      if (pt) {
        setDrawingPoints((prev) => (prev ? [...prev, pt] : [pt]));
      }
      return;
    }

    if (draggingAnnId && activePage && stageRef.current) {
      const pt = getNormalizedPoint(e.clientX, e.clientY);
      if (!pt) return;
      updatePageDirect(activePage.id, (curr) => ({
        ...curr,
        textAnnotations: (curr.textAnnotations || []).map((a) =>
          a.id === draggingAnnId ? { ...a, x: pt.x, y: pt.y } : a
        ),
      }));
      return;
    }

    if (!sigAction || !stageRef.current || !activePage) return;
    const rect = stageRef.current.getBoundingClientRect();
    const nx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / rect.height));

    updatePageDirect(activePage.id, (curr) => ({
      ...curr,
      signatures: curr.signatures.map((s) => {
        if (s.id !== sigAction.id) return s;
        if (sigAction.mode === 'move') {
          return { ...s, x: nx, y: ny };
        }
        const halfW = Math.max(0.06, Math.min(0.42, Math.abs(nx - s.x)));
        const halfH = Math.max(0.03, Math.min(0.28, Math.abs(ny - s.y)));
        return { ...s, width: halfW * 2, height: halfH * 2 };
      }),
    }));
  };

  const handleStagePointerUp = async () => {
    if (drawingPoints && brushTool !== 'none' && activePage) {
      const points = drawingPoints;
      const activeTool = brushTool;
      setDrawingPoints(null);
      const stroke: BrushStroke = {
        id: `stroke-${Date.now()}`,
        tool: activeTool,
        points,
        size: brushSize,
      };
      const updated: ScannedPage = {
        ...activePage,
        brushStrokes: [...(activePage.brushStrokes || []), stroke],
      };
      await reprocessPage(updated, true);
      return;
    }

    if (draggingAnnId && activePage) {
      setDraggingAnnId(null);
      await reprocessPage(activePage, true);
      return;
    }

    if (!sigAction || !activePage) return;
    setSigAction(null);
    await reprocessPage(activePage, true);
  };

  const handleUndoBrushStroke = async () => {
    if (!activePage || !(activePage.brushStrokes?.length)) return;
    const updated: ScannedPage = {
      ...activePage,
      brushStrokes: activePage.brushStrokes.slice(0, -1),
    };
    await reprocessPage(updated, true);
  };

  const handleClearBrushStrokes = async () => {
    if (!activePage || !(activePage.brushStrokes?.length)) return;
    const updated: ScannedPage = {
      ...activePage,
      brushStrokes: [],
    };
    await reprocessPage(updated, true);
  };

  const handleAddAnnotation = async (textVal: string, color = newAnnotationColor) => {
    if (!activePage || !textVal.trim()) return;
    const ann: TextAnnotation = {
      id: `ann-${Date.now()}`,
      text: textVal.trim(),
      x: 0.5,
      y: 0.45,
      fontSize: 22,
      color,
    };
    const updated: ScannedPage = {
      ...activePage,
      textAnnotations: [...(activePage.textAnnotations || []), ann],
    };
    setBrushTool('none');
    setNewAnnotationText('');
    await reprocessPage(updated, true);
  };

  const handleRemoveAnnotation = async (annId: string) => {
    if (!activePage) return;
    const updated: ScannedPage = {
      ...activePage,
      textAnnotations: (activePage.textAnnotations || []).filter(
        (a) => a.id !== annId
      ),
    };
    await reprocessPage(updated, true);
  };

  const handleWatermarkUpdate = async (patch: Partial<WatermarkConfig>) => {
    if (!activePage) return;
    const nextWm = { ...activePage.watermark, ...patch };
    const updated: ScannedPage = { ...activePage, watermark: nextWm };
    await reprocessPage(updated, false);
  };

  const handleMovePage = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= doc.pages.length) return;
    const next = [...doc.pages];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    commitPagesWithHistory(next);
    setActivePageIdx(target);
  };

  const handleDeletePage = (idx: number) => {
    if (doc.pages.length <= 1) return;
    const next = doc.pages.filter((_, i) => i !== idx);
    commitPagesWithHistory(next);
    setActivePageIdx(Math.max(0, Math.min(safeIdx, next.length - 1)));
  };

  const handleUploadExtraPages = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
    Promise.all(
      imgs.map(
        (file) =>
          new Promise<string>((resolve) => {
            const r = new FileReader();
            r.onload = () => resolve(String(readerResult(r.result)));
            r.readAsDataURL(file);
          })
      )
    ).then((urls) => {
      const created: ScannedPage[] = urls.map((url, i) => ({
        id: `page-${Date.now()}-${i}`,
        originalUrl: url,
        croppedUrl: url,
        processedUrl: url,
        corners: [
          { x: 0.04, y: 0.04 },
          { x: 0.96, y: 0.04 },
          { x: 0.96, y: 0.96 },
          { x: 0.04, y: 0.96 },
        ],
        rotation: 0,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        sharpness: 30,
        signatures: [],
        brushStrokes: [],
        textAnnotations: [],
        watermark: { ...DEFAULT_WATERMARK },
        width: 900,
        height: 1200,
      }));
      const nextPages = [...doc.pages, ...created];
      commitPagesWithHistory(nextPages);
      setActivePageIdx(nextPages.length - 1);
    });
  };

  function readerResult(res: string | ArrayBuffer | null): string {
    return typeof res === 'string' ? res : '';
  }

  const callOcrApiForPage = async (targetPage: ScannedPage) => {
    const { dataUrl, mimeType } = await compactImageForUpload(
      targetPage.processedUrl,
      1800,
      0.88
    );

    return postApiJson<{
      extractedText?: string;
      translatedText?: string;
      suggestedTitle?: string;
      detectedCategory?: string;
      receiptTotal?: string;
      keyFields?: Array<{ label: string; value: string }>;
      csvData?: string;
    }>('/api/ocr', {
      imageBase64: dataUrl,
      mimeType,
      languageHint: ocrLanguageHint,
      mode: ocrMode,
      targetLanguage: ocrTargetLang,
    });
  };

  const handleRunOfflineOcr = async () => {
    if (!activePage) return;
    setOcrLoading(true);
    setOcrError(null);
    setOfflineOcrStatus('Starting local WASM OCR...');
    try {
      const tessLang = mapLanguageHintToTesseract(ocrLanguageHint);
      const res = await runOfflineWasmOcr(
        activePage.processedUrl,
        tessLang,
        (pct, status) => setOfflineOcrStatus(`${status} (${pct}%)`)
      );
      updatePageDirect(activePage.id, (curr) => ({
        ...curr,
        ocrText: res.text,
      }));
      setOcrFields([
        { label: 'Engine', value: `Private WASM (${res.lang})` },
        { label: 'Confidence', value: `${res.confidence}%` },
      ]);
      if (res.isLowConfidence) {
        setOcrError(
          `Low offline confidence (${res.confidence}%). Private WASM OCR targets printed pages; cursive handwritten English+Bengali notes require AI Vision OCR (configure GEMINI_API_KEY in AI Studio Secrets).`
        );
      } else {
        showToast('Offline WASM OCR finished (0 bytes uploaded).');
      }
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : 'Offline OCR failed.');
    } finally {
      setOfflineOcrStatus(null);
      setOcrLoading(false);
    }
  };

  const handleRunOcr = async () => {
    if (!activePage) return;
    setOcrLoading(true);
    setOcrError(null);
    try {
      const payload = await callOcrApiForPage(activePage);
      const textResult =
        ocrMode === 'translate'
          ? payload.translatedText || payload.extractedText || ''
          : payload.extractedText || '';
      updatePageDirect(activePage.id, (curr) => ({
        ...curr,
        ocrText: textResult,
      }));
      setOcrSuggestedTitle(payload.suggestedTitle || null);
      const cat = payload.detectedCategory;
      setOcrSuggestedCategory(
        cat && VALID_FOLDERS.includes(cat as Exclude<DocCategory, 'All'>)
          ? (cat as Exclude<DocCategory, 'All'>)
          : null
      );
      setOcrReceiptTotal(payload.receiptTotal ? String(payload.receiptTotal) : null);
      setOcrFields(Array.isArray(payload.keyFields) ? payload.keyFields : []);
      setOcrCsv(typeof payload.csvData === 'string' ? payload.csvData.trim() : '');
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : 'Unable to extract text.');
    } finally {
      setOcrLoading(false);
    }
  };

  const handleRunOcrAllPages = async () => {
    if (doc.pages.length === 0) return;
    setOcrLoading(true);
    setOcrError(null);
    setOcrProgress({ done: 0, total: doc.pages.length });
    let workingPages = [...doc.pages];
    let firstTitle: string | null = null;
    let firstCat: Exclude<DocCategory, 'All'> | null = null;
    let firstTotal: string | null = null;

    try {
      for (let i = 0; i < workingPages.length; i++) {
        const pg = workingPages[i];
        setOcrProgress({ done: i + 1, total: workingPages.length });
        const payload = await callOcrApiForPage(pg);
        workingPages = workingPages.map((item) =>
          item.id === pg.id
            ? { ...item, ocrText: payload.extractedText || item.ocrText || '' }
            : item
        );
        if (i === 0) {
          firstTitle = payload.suggestedTitle || null;
          if (
            payload.detectedCategory &&
            VALID_FOLDERS.includes(payload.detectedCategory as Exclude<DocCategory, 'All'>)
          ) {
            firstCat = payload.detectedCategory as Exclude<DocCategory, 'All'>;
          }
          firstTotal = payload.receiptTotal ? String(payload.receiptTotal) : null;
        }
        onUpdateDocument({
          ...doc,
          updatedAt: Date.now(),
          pages: workingPages,
        });
      }
      if (firstTitle) setOcrSuggestedTitle(firstTitle);
      if (firstCat) setOcrSuggestedCategory(firstCat);
      if (firstTotal) setOcrReceiptTotal(firstTotal);
      showToast(
        `OCR complete for ${workingPages.length} pages — Searchable PDF layer ready.`
      );
    } catch (err) {
      setOcrError(err instanceof Error ? err.message : 'Batch OCR stopped early.');
    } finally {
      setOcrLoading(false);
      setOcrProgress(null);
    }
  };

  const handleAiAutoRename = async () => {
    if (!activePage) return;
    setAutoRenameLoading(true);
    try {
      const payload = await callOcrApiForPage(activePage);
      const nextPages = doc.pages.map((p) =>
        p.id === activePage.id
          ? { ...p, ocrText: payload.extractedText || p.ocrText || '' }
          : p
      );
      const nextCategory =
        payload.detectedCategory && VALID_FOLDERS.includes(payload.detectedCategory as Exclude<DocCategory, 'All'>)
          ? (payload.detectedCategory as Exclude<DocCategory, 'All'>)
          : doc.category;
      const nextTitle = payload.suggestedTitle?.trim() || doc.title;
      const nextTotal = payload.receiptTotal ? String(payload.receiptTotal) : doc.receiptTotal;

      onUpdateDocument({
        ...doc,
        title: nextTitle,
        category: nextCategory,
        receiptTotal: nextTotal,
        updatedAt: Date.now(),
        pages: nextPages,
      });
      setOcrSuggestedTitle(nextTitle);
      setOcrSuggestedCategory(nextCategory);
      setOcrReceiptTotal(nextTotal || null);
      showToast(`AI renamed to "${nextTitle}" (${nextCategory})`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'AI Auto-Rename failed');
    } finally {
      setAutoRenameLoading(false);
    }
  };

  const getSafeFileBase = (fallback = 'scanned-document') =>
    (doc.title || fallback)
      .trim()
      .replace(/[^a-zA-Z0-9-_ ]/g, '')
      .replace(/\s+/g, '_') || fallback;

  const handleExportPdf = async () => {
    setIsExporting(true);
    try {
      const blob = await exportDocumentToPdf(doc, pdfOptions);
      downloadBlob(blob, `${getSafeFileBase()}.pdf`);
      setShowExportMenu(false);
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportNUpPdf = async (perSheet: 2 | 4) => {
    setIsExporting(true);
    try {
      const urls = doc.pages.map((p) => p.processedUrl);
      const sheets = await composeNUpSheetImages(urls, perSheet);
      const blob = await exportImageListToPdf(sheets);
      downloadBlob(blob, `${getSafeFileBase()}_${perSheet}up_sheet.pdf`);
      setShowExportMenu(false);
      showToast(`Exported ${perSheet}-up study PDF (${sheets.length} sheets).`);
    } catch {
      showToast('Unable to compose N-up study PDF.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportLongScroll = async () => {
    setIsExporting(true);
    try {
      const urls = doc.pages.map((p) => p.processedUrl);
      const { blob } = await composeLongScrollImage(urls, 1440);
      downloadBlob(blob, `${getSafeFileBase()}_long_scroll.jpg`);
      setShowExportMenu(false);
      showToast('Exported seamless HD long-scroll JPG.');
    } catch {
      showToast('Unable to stitch long-scroll JPG.');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportZip = async () => {
    setIsExporting(true);
    try {
      const blob = await exportDocumentAsZip(doc);
      downloadBlob(blob, `${getSafeFileBase()}.zip`);
    } finally {
      setIsExporting(false);
    }
  };

  const handleDownloadJpg = async () => {
    if (!activePage) return;
    const res = await fetch(activePage.processedUrl);
    const blob = await res.blob();
    downloadBlob(blob, `${getSafeFileBase('page')}_page_${safeIdx + 1}.jpg`);
  };

  if (!activePage) return null;

  const activeStrokeColor =
    brushTool === 'highlight'
      ? 'rgba(253, 224, 71, 0.55)'
      : brushTool === 'redact'
      ? '#090d16'
      : 'rgba(20, 184, 166, 0.38)';

  return (
    <div className="min-h-[calc(100vh-3.5rem)] flex flex-col bg-slate-100 dark:bg-[#070b13]">
      {/* Studio Top Bar */}
      <div className="bg-white dark:bg-[#0b1120] border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <button
            type="button"
            onClick={onBack}
            className="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 shrink-0 cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span>{t(language, 'libraryBack')}</span>
          </button>

          <div className="h-5 w-px bg-slate-200 dark:bg-slate-800 hidden sm:block" />

          <input
            type="text"
            value={doc.title}
            onChange={(e) =>
              onUpdateDocument({ ...doc, title: e.target.value, updatedAt: Date.now() })
            }
            aria-label="Document title"
            className="text-sm font-semibold text-slate-900 dark:text-white bg-transparent border border-transparent hover:border-slate-200 dark:hover:border-slate-700 focus:border-teal-600 focus:bg-white dark:focus:bg-slate-900 rounded-lg px-2 py-1 min-w-[120px] flex-1 max-w-sm focus:outline-none"
          />

          <button
            type="button"
            disabled={autoRenameLoading}
            onClick={handleAiAutoRename}
            title="Auto-rename, categorize & detect receipt total using AI"
            className="hidden sm:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-[11px] font-semibold text-teal-700 dark:text-teal-400 cursor-pointer disabled:opacity-50 shrink-0 whitespace-nowrap"
          >
            {autoRenameLoading ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Wand2 className="w-3.5 h-3.5" />
            )}
            <span>AI Rename</span>
          </button>

          <select
            value={doc.category}
            onChange={(e) =>
              onUpdateDocument({
                ...doc,
                category: e.target.value as Exclude<DocCategory, 'All'>,
                updatedAt: Date.now(),
              })
            }
            aria-label="Document folder"
            className="hidden md:block text-xs font-medium text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-lg px-2 py-1.5 cursor-pointer focus:outline-none focus:border-teal-600"
          >
            <option value="Receipts">Receipts</option>
            <option value="Contracts">Contracts</option>
            <option value="ID Cards">ID Cards</option>
            <option value="Notes">Notes</option>
          </select>
        </div>

        {/* Undo/Redo + Share + Export */}
        <div className="flex items-center gap-1.5 relative shrink-0">
          <div className="hidden md:flex items-center gap-1 mr-1">
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              title={t(language, 'undo')}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              aria-label={t(language, 'undo')}
            >
              <Undo2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={redoStack.length === 0}
              onClick={handleRedo}
              title={t(language, 'redo')}
              className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-35 cursor-pointer"
              aria-label={t(language, 'redo')}
            >
              <Redo2 className="w-4 h-4" />
            </button>
          </div>

          {onShareDocument && (
            <button
              type="button"
              onClick={() => onShareDocument(doc)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Share2 className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span className="hidden sm:inline">{t(language, 'shareLink')}</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleDownloadJpg}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{t(language, 'saveJpg')}</span>
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={handleExportZip}
            title="Download all pages + OCR as .ZIP"
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            <FileArchive className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
            <span className="hidden sm:inline">{t(language, 'saveZip')}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowExportMenu((v) => !v)}
            className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shadow-sm"
          >
            <FileDown className="w-3.5 h-3.5" />
            <span>{t(language, 'exportPdf')}</span>
          </button>

          {showExportMenu && (
            <div className="absolute right-0 top-11 z-40 w-80 bg-white dark:bg-[#111827] rounded-xl border border-slate-200 dark:border-slate-700 shadow-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-bold text-slate-900 dark:text-white">
                  PDF Export Settings
                </h4>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {doc.pages.length} page{doc.pages.length > 1 ? 's' : ''}
                </span>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Page Format
                </label>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                  {(['a4', 'letter', 'fit'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setPdfOptions((o) => ({ ...o, pageSize: sz }))}
                      className={`py-1.5 rounded-md text-xs font-medium uppercase cursor-pointer ${
                        pdfOptions.pageSize === sz
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Compression Quality
                </label>
                <div className="grid grid-cols-3 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                  {(['high', 'medium', 'compact'] as const).map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => setPdfOptions((o) => ({ ...o, quality: q }))}
                      className={`py-1.5 rounded-md text-xs font-medium capitalize cursor-pointer ${
                        pdfOptions.quality === q
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={pdfOptions.searchablePdf ?? true}
                  onChange={(e) =>
                    setPdfOptions((o) => ({
                      ...o,
                      searchablePdf: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                />
                <span>Searchable Dual-Layer PDF (OCR Text)</span>
              </label>

              <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={!!pdfOptions.includePageNumbers}
                  onChange={(e) =>
                    setPdfOptions((o) => ({
                      ...o,
                      includePageNumbers: e.target.checked,
                    }))
                  }
                  className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                />
                <span>Print page numbers in footer</span>
              </label>

              <div>
                <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  Target File Size Limit (Portals)
                </label>
                <div className="grid grid-cols-4 gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                  {(
                    [
                      { label: 'Auto', kb: 0 },
                      { label: '500 KB', kb: 500 },
                      { label: '1 MB', kb: 1024 },
                      { label: '2 MB', kb: 2048 },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.kb}
                      type="button"
                      onClick={() =>
                        setPdfOptions((o) => ({ ...o, targetSizeKb: opt.kb }))
                      }
                      className={`py-1.5 rounded-md text-[11px] font-semibold cursor-pointer ${
                        (pdfOptions.targetSizeKb || 0) === opt.kb
                          ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                  <Lock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <span>{t(language, 'passwordOptional')}</span>
                </label>
                <input
                  type="password"
                  value={pdfOptions.password || ''}
                  onChange={(e) =>
                    setPdfOptions((o) => ({ ...o, password: e.target.value }))
                  }
                  placeholder="Leave blank for open PDF"
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-teal-500"
                />
              </div>

              <button
                type="button"
                disabled={isExporting}
                onClick={handleExportPdf}
                className="w-full py-2.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
              >
                {isExporting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>Building PDF...</span>
                  </>
                ) : (
                  <>
                    <FileDown className="w-4 h-4" />
                    <span>
                      {pdfOptions.password?.trim()
                        ? 'Download Encrypted PDF'
                        : 'Download PDF File'}
                    </span>
                  </>
                )}
              </button>

              <div className="pt-2.5 border-t border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                  Study &amp; Sharing Formats
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => handleExportNUpPdf(2)}
                    className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    title="Pack 2 pages per landscape A4 sheet"
                  >
                    <LayoutGrid className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                    <span>2-Up PDF</span>
                  </button>
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={() => handleExportNUpPdf(4)}
                    className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    title="Pack 4 pages per portrait A4 sheet"
                  >
                    <LayoutGrid className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                    <span>4-Up PDF</span>
                  </button>
                  <button
                    type="button"
                    disabled={isExporting}
                    onClick={handleExportLongScroll}
                    className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50 whitespace-nowrap"
                    title="Stitch all pages into one seamless HD long JPG"
                  >
                    <ScrollText className="w-3 h-3 text-teal-600 dark:text-teal-400" />
                    <span>Long JPG</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[1fr_380px] min-h-0">
        {/* Left/Center Paper Viewport */}
        <div className="flex flex-col min-w-0 bg-slate-900 dark:bg-[#050811]">
          <div className="px-4 py-2.5 bg-slate-900/90 dark:bg-[#090d16] border-b border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="tabular-nums">
                Page {safeIdx + 1} of {doc.pages.length} · {activePage.width} ×{' '}
                {activePage.height}px
              </span>
              <span className="hidden xl:inline text-[11px] text-slate-400">
                {t(language, 'spacePeekHint')}
              </span>
              <div className="inline-flex items-center gap-0.5 bg-slate-800 p-0.5 rounded-lg border border-slate-700">
                <ZoomIn className="w-3 h-3 text-teal-400 mx-1" />
                {(['fit', 1, 1.5, 2] as const).map((z) => (
                  <button
                    key={String(z)}
                    type="button"
                    onClick={() => setStageZoom(z)}
                    className={`px-2 py-0.5 rounded-md text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                      stageZoom === z
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {z === 'fit' ? 'Fit' : `${Math.round(z * 100)}%`}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setCompareMode((v) => !v);
                  setBrushTool('none');
                }}
                className={`px-2.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 cursor-pointer transition-colors ${
                  compareMode
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-800 hover:bg-slate-700 text-slate-200'
                }`}
              >
                <Columns2 className="w-3.5 h-3.5" />
                <span>Compare</span>
              </button>
              <button
                type="button"
                onClick={() => setShowCropper(true)}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <Crop className="w-3.5 h-3.5 text-teal-400" />
                <span>{t(language, 'cropEdges')}</span>
              </button>
              <button
                type="button"
                onClick={handleQuickRotate}
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <RotateCw className="w-3.5 h-3.5 text-teal-400" />
                <span>{t(language, 'rotate')}</span>
              </button>
              <button
                type="button"
                onClick={handleSplitBookSpread}
                title="Split 2-page book photo into Left & Right pages"
                className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white font-medium flex items-center gap-1.5 cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5 text-teal-400" />
                <span>{t(language, 'splitBook')}</span>
              </button>
            </div>
          </div>

          <div
            className="flex-1 flex p-4 sm:p-8 overflow-auto relative bg-cutting-mat pb-20 lg:pb-8"
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
          >
            {pageHealth && !pageHealth.healthy && dismissedHealthPageId !== activePage.id && (
              <div className="absolute top-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-2.5 px-3.5 py-2 rounded-xl bg-white/95 dark:bg-slate-900/95 border border-amber-300 dark:border-amber-700 shadow-lg text-xs max-w-[92%]">
                <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                <span className="text-slate-700 dark:text-slate-200 truncate">
                  {pageHealth.issues.join(' · ')}
                </span>
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => {
                    const boosted: ScannedPage = {
                      ...activePage,
                      filter:
                        activePage.filter === 'original' ? 'deshadow' : activePage.filter,
                      brightness: Math.max(
                        activePage.brightness,
                        pageHealth.dark ? 12 : activePage.brightness
                      ),
                      contrast: Math.max(
                        activePage.contrast,
                        pageHealth.lowContrast ? 16 : 6
                      ),
                      sharpness: Math.max(
                        activePage.sharpness ?? 30,
                        pageHealth.blurry ? 65 : 40
                      ),
                    };
                    setDismissedHealthPageId(activePage.id);
                    reprocessPage(boosted, true);
                  }}
                  className="px-2.5 py-1 rounded-lg bg-teal-600 hover:bg-teal-500 text-white font-semibold shrink-0 cursor-pointer"
                >
                  Auto-Fix
                </button>
                <button
                  type="button"
                  onClick={() => setDismissedHealthPageId(activePage.id)}
                  aria-label="Dismiss page suggestion"
                  className="text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 px-1 cursor-pointer"
                >
                  ×
                </button>
              </div>
            )}

            <div
              ref={stageRef}
              onPointerDown={handleStagePointerDown}
              className={`m-auto relative inline-block shadow-2xl rounded-sm overflow-hidden bg-white select-none shrink-0 ${
                inspectorTab === 'clean' && brushTool !== 'none' && !compareMode
                  ? 'cursor-crosshair touch-none'
                  : ''
              }`}
            >
              <img
                src={spacePeeking ? activePage.originalUrl : activePage.processedUrl}
                alt={`${doc.title} page ${safeIdx + 1}`}
                referrerPolicy="no-referrer"
                draggable={false}
                style={
                  stageZoom === 'fit'
                    ? undefined
                    : {
                        width: `${Math.round(
                          Math.min(1000, Math.max(500, activePage.width * 0.5)) *
                            stageZoom
                        )}px`,
                        maxWidth: 'none',
                        maxHeight: 'none',
                        height: 'auto',
                      }
                }
                className={
                  stageZoom === 'fit'
                    ? 'max-h-[58vh] lg:max-h-[64vh] w-auto object-contain block'
                    : 'block object-contain'
                }
              />

              {/* Live SVG Brush Drawing Preview */}
              {drawingPoints && drawingPoints.length > 0 && (
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="absolute inset-0 w-full h-full pointer-events-none"
                >
                  <polyline
                    fill="none"
                    stroke={activeStrokeColor}
                    strokeWidth={brushSize * 100}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={drawingPoints
                      .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
                      .join(' ')}
                  />
                </svg>
              )}

              {/* Split Before/After Comparison Overlay */}
              {compareMode && (
                <>
                  <img
                    src={activePage.croppedUrl}
                    alt="Original unenhanced crop"
                    referrerPolicy="no-referrer"
                    draggable={false}
                    style={{
                      clipPath: `inset(0 ${100 - compareSplit}% 0 0)`,
                    }}
                    className="absolute inset-0 w-full h-full object-contain pointer-events-none"
                  />
                  <div
                    style={{ left: `${compareSplit}%` }}
                    className="absolute inset-y-0 w-0.5 bg-teal-400 shadow-[0_0_12px_rgba(20,184,166,0.9)] pointer-events-none"
                  >
                    <span className="absolute top-3 -left-16 px-2 py-0.5 rounded bg-slate-950/85 text-[10px] font-semibold text-white">
                      Original
                    </span>
                    <span className="absolute top-3 left-2 px-2 py-0.5 rounded bg-teal-600/95 text-[10px] font-semibold text-white">
                      Enhanced
                    </span>
                  </div>
                  <input
                    type="range"
                    min={5}
                    max={95}
                    value={compareSplit}
                    onChange={(e) => setCompareSplit(Number(e.target.value))}
                    aria-label="Before and after split slider"
                    className="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize"
                  />
                </>
              )}

              {/* Interactive Draggable Text/Stamp Annotations */}
              {inspectorTab === 'clean' &&
                !compareMode &&
                brushTool === 'none' &&
                (activePage.textAnnotations || []).map((ann) => (
                  <div
                    key={ann.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setDraggingAnnId(ann.id);
                    }}
                    style={{
                      left: `${ann.x * 100}%`,
                      top: `${ann.y * 100}%`,
                      transform: 'translate(-50%, -50%)',
                    }}
                    className="absolute px-2 py-1 border border-dashed border-teal-500 bg-teal-500/10 rounded cursor-move group"
                    title="Drag stamp/text to reposition"
                  >
                    <span className="text-[11px] font-bold text-transparent select-none">
                      {ann.text}
                    </span>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleRemoveAnnotation(ann.id)}
                      aria-label="Remove text annotation"
                      className="absolute -top-2.5 -right-2.5 w-5 h-5 rounded-full bg-rose-600 text-white text-[10px] flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shadow"
                    >
                      ×
                    </button>
                  </div>
                ))}

              {/* Interactive Signature Handles */}
              {inspectorTab === 'sign' &&
                !compareMode &&
                activePage.signatures.map((sig) => (
                  <div
                    key={sig.id}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSigAction({ id: sig.id, mode: 'move' });
                    }}
                    style={{
                      left: `${sig.x * 100}%`,
                      top: `${sig.y * 100}%`,
                      width: `${sig.width * 100}%`,
                      height: `${sig.height * 100}%`,
                      transform: `translate(-50%, -50%) rotate(${sig.rotation || 0}deg)`,
                    }}
                    className="absolute border-2 border-dashed border-teal-500 bg-teal-500/10 rounded cursor-move flex items-center justify-center group"
                    title="Drag to move, corner handle to resize"
                  >
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleRotateSignature(sig.id)}
                      className="absolute -top-3 -left-3 w-6 h-6 rounded-full bg-slate-900 text-white flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shadow"
                      aria-label="Rotate signature 15 degrees"
                    >
                      <RotateCw className="w-3 h-3" />
                    </button>

                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => handleRemoveSignature(sig.id)}
                      className="absolute -top-3 -right-3 w-6 h-6 rounded-full bg-rose-600 text-white text-xs flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer shadow"
                      aria-label="Remove signature"
                    >
                      ×
                    </button>

                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSigAction({ id: sig.id, mode: 'resize' });
                      }}
                      aria-label="Resize signature"
                      className="absolute -bottom-2 -right-2 w-4 h-4 rounded-sm bg-teal-500 border-2 border-white cursor-nwse-resize shadow"
                    />
                  </div>
                ))}

              {spacePeeking && (
                <div className="pointer-events-none absolute top-3 left-3 px-2.5 py-1 rounded bg-slate-950/85 text-white text-[11px] font-semibold shadow">
                  Original Raw Capture · Release Space
                </div>
              )}

              {isProcessing && (
                <div className="absolute inset-0 bg-slate-950/35 overflow-hidden pointer-events-none flex items-center justify-center">
                  <div className="absolute inset-x-0 top-0 h-24 bg-gradient-to-b from-transparent via-teal-400/35 to-teal-400/80 border-b-2 border-teal-300 animate-scan-sweep" />
                  <div className="relative bg-slate-950/90 text-white px-4 py-2 rounded-lg text-xs font-medium flex items-center gap-2 shadow-lg border border-teal-500/40">
                    <Loader2 className="w-4 h-4 animate-spin text-teal-400" />
                    <span>Optical Enhancement...</span>
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Multi-Page Thumbnail Strip */}
          <div className="bg-slate-900 dark:bg-[#090d16] border-t border-slate-800 px-4 py-3 flex items-center gap-3 overflow-x-auto">
            {doc.pages.map((p, idx) => {
              const active = idx === safeIdx;
              return (
                <div
                  key={p.id}
                  className={`relative shrink-0 rounded-lg border-2 p-1 transition-all ${
                    active
                      ? 'border-teal-500 bg-slate-800'
                      : 'border-slate-700 bg-slate-800/50 hover:border-slate-500'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => setActivePageIdx(idx)}
                    className="block w-14 h-20 overflow-hidden rounded cursor-pointer"
                  >
                    <img
                      src={p.processedUrl}
                      alt={`Page ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </button>
                  <div className="mt-1 flex items-center justify-between text-[10px] text-slate-300 tabular-nums px-0.5">
                    <span>#{idx + 1}</span>
                    {active && doc.pages.length > 1 && (
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => handleMovePage(idx, -1)}
                          disabled={idx === 0}
                          className="p-0.5 hover:text-white disabled:opacity-30 cursor-pointer"
                          aria-label="Move page left"
                        >
                          <ArrowLeft className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleMovePage(idx, 1)}
                          disabled={idx === doc.pages.length - 1}
                          className="p-0.5 hover:text-white disabled:opacity-30 cursor-pointer"
                          aria-label="Move page right"
                        >
                          <ArrowRight className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeletePage(idx)}
                          className="p-0.5 text-rose-400 hover:text-rose-300 cursor-pointer"
                          aria-label="Delete page"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            <button
              type="button"
              onClick={onAddPageFromCamera}
              className="shrink-0 w-16 h-24 rounded-lg border-2 border-dashed border-slate-700 hover:border-teal-500 text-slate-400 hover:text-teal-400 flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
            >
              <Plus className="w-5 h-5" />
              <span>Camera</span>
            </button>

            <button
              type="button"
              onClick={() => fileAddRef.current?.click()}
              className="shrink-0 w-16 h-24 rounded-lg border-2 border-dashed border-slate-700 hover:border-teal-500 text-slate-400 hover:text-teal-400 flex flex-col items-center justify-center gap-1 text-[11px] font-medium transition-colors cursor-pointer"
            >
              <ImagePlus className="w-5 h-5" />
              <span>Upload</span>
            </button>
            <input
              ref={fileAddRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                handleUploadExtraPages(e.target.files);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {/* Right Inspector Panel */}
        <aside className="bg-white dark:bg-[#0b1120] border-l border-slate-200 dark:border-slate-800 flex flex-col min-h-0 pb-16 lg:pb-0">
          <div className="grid grid-cols-4 border-b border-slate-200 dark:border-slate-800 p-1.5 bg-slate-50 dark:bg-[#0f172a] gap-1">
            {(
              [
                { id: 'enhance', label: t(language, 'enhanceTab'), icon: Sliders },
                { id: 'clean', label: t(language, 'cleanTab'), icon: Eraser },
                { id: 'sign', label: t(language, 'signTab'), icon: PenTool },
                { id: 'ocr', label: t(language, 'ocrTab'), icon: ScanText },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              const active = inspectorTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setInspectorTab(tab.id);
                    if (tab.id !== 'clean') setBrushTool('none');
                  }}
                  className={`py-2 px-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-white dark:bg-[#1e293b] text-teal-700 dark:text-teal-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex-1 overflow-y-auto p-5 space-y-6">
            {batchMessage && (
              <div className="px-3 py-2 rounded-xl bg-teal-50 dark:bg-teal-950/60 border border-teal-200 dark:border-teal-800 text-xs font-medium text-teal-800 dark:text-teal-300">
                {batchMessage}
              </div>
            )}

            {inspectorTab === 'enhance' && (
              <>
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-white mb-3">
                    Optical Scanner Filters (Live Previews)
                  </h4>
                  <div className="grid grid-cols-3 gap-2.5">
                    {FILTER_OPTIONS.map((f) => {
                      const active = activePage.filter === f.id;
                      const thumbUrl = filterThumbs[f.id] || activePage.croppedUrl;
                      return (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => handleFilterChange(f.id)}
                          className={`rounded-xl border overflow-hidden text-left transition-all cursor-pointer ${
                            active
                              ? 'border-teal-600 dark:border-teal-400 ring-2 ring-teal-500/20'
                              : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
                          }`}
                        >
                          <div className="aspect-[4/5] bg-slate-100 dark:bg-slate-900 overflow-hidden">
                            <img
                              src={thumbUrl}
                              alt={f.label}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          </div>
                          <div className="p-2 bg-white dark:bg-[#111827]">
                            <div
                              className={`text-[11px] font-bold truncate ${
                                active
                                  ? 'text-teal-700 dark:text-teal-400'
                                  : 'text-slate-900 dark:text-white'
                              }`}
                            >
                              {f.label}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {f.desc}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-4 pt-4 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Brightness
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {activePage.brightness > 0
                          ? `+${activePage.brightness}`
                          : activePage.brightness}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      value={activePage.brightness}
                      onChange={(e) =>
                        handleAdjustmentCommit(
                          Number(e.target.value),
                          activePage.contrast,
                          activePage.sharpness ?? 30
                        )
                      }
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Contrast
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {activePage.contrast > 0
                          ? `+${activePage.contrast}`
                          : activePage.contrast}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-40}
                      max={40}
                      value={activePage.contrast}
                      onChange={(e) =>
                        handleAdjustmentCommit(
                          activePage.brightness,
                          Number(e.target.value),
                          activePage.sharpness ?? 30
                        )
                      }
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="font-medium text-slate-700 dark:text-slate-300">
                        Ink Sharpness
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {activePage.sharpness ?? 30}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={90}
                      value={activePage.sharpness ?? 30}
                      onChange={(e) =>
                        handleAdjustmentCommit(
                          activePage.brightness,
                          activePage.contrast,
                          Number(e.target.value)
                        )
                      }
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2.5">
                  <button
                    type="button"
                    onClick={() => setShowCropper(true)}
                    className="w-full py-2.5 px-4 rounded-xl border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <Crop className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                    <span>Adjust 8-Point Perspective Crop</span>
                  </button>

                  {doc.pages.length > 1 && (
                    <button
                      type="button"
                      onClick={handleApplyFilterAllPages}
                      className="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <Layers className="w-4 h-4 text-teal-400" />
                      <span>{t(language, 'applyFilterAll')}</span>
                    </button>
                  )}
                </div>
              </>
            )}

            {inspectorTab === 'clean' && (
              <div className="space-y-5">
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Magic Eraser, Highlight &amp; Redact
                    </h4>
                    {(activePage.brushStrokes?.length || 0) > 0 && (
                      <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {activePage.brushStrokes?.length} stroke
                        {(activePage.brushStrokes?.length || 0) > 1 ? 's' : ''}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Draw directly over the page. Magic Eraser uses content-aware paper tone sampling for cream, ruled, or off-white paper.
                  </p>

                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: 'none', label: 'Move / Pan', icon: Check },
                      { id: 'erase', label: 'Magic Eraser', icon: Eraser },
                      { id: 'redact', label: 'Blackout Redact', icon: ShieldAlert },
                      { id: 'highlight', label: 'Highlighter', icon: Highlighter },
                    ].map((tool) => {
                      const Icon = tool.icon;
                      const active = brushTool === tool.id;
                      return (
                        <button
                          key={tool.id}
                          type="button"
                          onClick={() => {
                            setBrushTool(tool.id as typeof brushTool);
                            if (tool.id !== 'none') setCompareMode(false);
                          }}
                          className={`py-2 px-3 rounded-xl border text-xs font-semibold flex items-center gap-2 transition-colors cursor-pointer ${
                            active
                              ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/60 text-teal-800 dark:text-teal-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-slate-400'
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{tool.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs mb-1">
                      <span className="text-slate-600 dark:text-slate-300 font-medium">
                        Brush Size
                      </span>
                      <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                        {Math.round(brushSize * 1000)}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={12}
                      max={60}
                      value={Math.round(brushSize * 1000)}
                      onChange={(e) => setBrushSize(Number(e.target.value) / 1000)}
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                  </div>

                  {(activePage.brushStrokes?.length || 0) > 0 && (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={handleUndoBrushStroke}
                        className="flex-1 py-2 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                      >
                        Undo Stroke
                      </button>
                      <button
                        type="button"
                        onClick={handleClearBrushStrokes}
                        className="py-2 px-3 rounded-xl border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                      >
                        Clear All
                      </button>
                    </div>
                  )}
                </div>

                {/* Text & Stamp Annotations */}
                <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-3">
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-white flex items-center gap-1.5">
                    <Type className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>Add Text &amp; Stamps</span>
                  </h4>

                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={newAnnotationText}
                      onChange={(e) => setNewAnnotationText(e.target.value)}
                      placeholder="Type label or note..."
                      className="flex-1 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-600"
                    />
                    <button
                      type="button"
                      disabled={!newAnnotationText.trim()}
                      onClick={() => handleAddAnnotation(newAnnotationText)}
                      className="px-3 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-45 text-white text-xs font-semibold cursor-pointer shrink-0"
                    >
                      Add
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    {ANNOTATION_COLORS.map((c) => (
                      <button
                        key={c}
                        type="button"
                        onClick={() => setNewAnnotationColor(c)}
                        style={{ backgroundColor: c }}
                        aria-label={`Color ${c}`}
                        className={`w-6 h-6 rounded-full cursor-pointer border-2 ${
                          newAnnotationColor === c
                            ? 'border-teal-400 scale-110'
                            : 'border-white dark:border-slate-800'
                        }`}
                      />
                    ))}
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => handleAddAnnotation('✓ APPROVED', '#0f766e')}
                      className="py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <CheckSquare className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      <span>✓ Approved</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleAddAnnotation(
                          new Date().toLocaleDateString(),
                          '#0f172a'
                        )
                      }
                      className="py-2 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <Calendar className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                      <span>Today Date</span>
                    </button>
                  </div>

                  {(activePage.textAnnotations?.length || 0) > 0 && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Switch brush to <strong>Move / Pan</strong> and drag any text stamp directly on the page.
                    </p>
                  )}
                </div>
              </div>
            )}

            {inspectorTab === 'sign' && (
              <>
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                      Electronic Signatures
                    </h4>
                    <button
                      type="button"
                      onClick={() => setShowSignaturePad(true)}
                      className="text-xs font-semibold text-teal-700 dark:text-teal-400 hover:text-teal-600 flex items-center gap-1 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>New Signature</span>
                    </button>
                  </div>

                  {savedSignatures.length === 0 ? (
                    <button
                      type="button"
                      onClick={() => setShowSignaturePad(true)}
                      className="w-full py-6 rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-teal-500 text-slate-500 dark:text-slate-400 hover:text-teal-600 dark:hover:text-teal-400 text-xs font-medium flex flex-col items-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <PenTool className="w-5 h-5" />
                      <span>Draw &amp; Place Your Signature</span>
                    </button>
                  ) : (
                    <div className="grid grid-cols-2 gap-2">
                      {savedSignatures.map((sig) => (
                        <button
                          key={sig.id}
                          type="button"
                          onClick={() => handlePlaceSignature(sig.dataUrl)}
                          className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-checkered h-16 flex items-center justify-center transition-colors cursor-pointer"
                          title="Click to place on page"
                        >
                          <img
                            src={sig.dataUrl}
                            alt="Saved signature"
                            referrerPolicy="no-referrer"
                            className="max-h-12 w-auto object-contain"
                          />
                        </button>
                      ))}
                    </div>
                  )}

                  {activePage.signatures.length > 0 && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Drag signature to move, pull bottom-right corner to resize, or click top-left rotate icon.
                    </p>
                  )}
                </div>

                <div className="pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-teal-600 dark:text-teal-400" />
                      <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                        Security Watermark
                      </h4>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={activePage.watermark.enabled}
                      onClick={() =>
                        handleWatermarkUpdate({ enabled: !activePage.watermark.enabled })
                      }
                      className={`w-10 h-5 rounded-full transition-colors p-0.5 cursor-pointer ${
                        activePage.watermark.enabled
                          ? 'bg-teal-600'
                          : 'bg-slate-300 dark:bg-slate-700'
                      }`}
                    >
                      <span
                        className={`block w-4 h-4 rounded-full bg-white transition-transform ${
                          activePage.watermark.enabled ? 'translate-x-5' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                        Watermark Text
                      </label>
                      <input
                        type="text"
                        value={activePage.watermark.text}
                        onChange={(e) =>
                          handleWatermarkUpdate({
                            text: e.target.value,
                            enabled: true,
                          })
                        }
                        placeholder="CONFIDENTIAL"
                        className="w-full px-3 py-2 text-xs border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-lg focus:outline-none focus:border-teal-600"
                      />
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      {WATERMARK_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() =>
                            handleWatermarkUpdate({ text: preset, enabled: true })
                          }
                          className="px-2.5 py-1 rounded-md bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                        >
                          {preset}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      {(['diagonal', 'center'] as const).map((layout) => (
                        <button
                          key={layout}
                          type="button"
                          onClick={() =>
                            handleWatermarkUpdate({ layout, enabled: true })
                          }
                          className={`py-1.5 rounded-lg text-xs font-medium border capitalize cursor-pointer ${
                            activePage.watermark.layout === layout
                              ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-800 dark:text-teal-300'
                              : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                          }`}
                        >
                          {layout}
                        </button>
                      ))}
                    </div>

                    <div>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="text-slate-600 dark:text-slate-300">Opacity</span>
                        <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                          {Math.round(activePage.watermark.opacity * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={8}
                        max={55}
                        value={Math.round(activePage.watermark.opacity * 100)}
                        onChange={(e) =>
                          handleWatermarkUpdate({
                            opacity: Number(e.target.value) / 100,
                            enabled: true,
                          })
                        }
                        className="w-full accent-teal-600 cursor-pointer"
                      />
                    </div>

                    {doc.pages.length > 1 && (
                      <button
                        type="button"
                        onClick={handleApplyWatermarkAllPages}
                        className="w-full py-2.5 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <Layers className="w-4 h-4 text-teal-400" />
                        <span>{t(language, 'applyWatermarkAll')}</span>
                      </button>
                    )}
                  </div>
                </div>
              </>
            )}

            {inspectorTab === 'ocr' && (
              <div className="space-y-4">
                <div>
                  <h4 className="text-xs font-semibold text-slate-900 dark:text-white">
                    Optical Character, Tables &amp; Smart Receipt AI
                  </h4>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Extract handwritten Bengali/English notes, tables, or run 100% private offline OCR.
                  </p>
                </div>

                {/* Language & Mode Controls */}
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      Script / Language
                    </label>
                    <select
                      value={ocrLanguageHint}
                      onChange={(e) => setOcrLanguageHint(e.target.value)}
                      aria-label="OCR language hint"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
                    >
                      <option value="auto">Auto Detect</option>
                      <option value="Bengali and English">বাংলা + English</option>
                      <option value="Bengali">Bengali Only</option>
                      <option value="English">English Only</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1">
                      AI Mode
                    </label>
                    <select
                      value={ocrMode}
                      onChange={(e) =>
                        setOcrMode(e.target.value as 'text' | 'table' | 'translate')
                      }
                      aria-label="OCR mode"
                      className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
                    >
                      <option value="table">Text + Tables (CSV)</option>
                      <option value="text">Clean Handwriting / Notes</option>
                      <option value="translate">Translate Page</option>
                    </select>
                  </div>
                </div>

                {ocrMode === 'translate' && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                      Translate into:
                    </span>
                    <select
                      value={ocrTargetLang}
                      onChange={(e) => setOcrTargetLang(e.target.value)}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-800 dark:text-slate-200"
                    >
                      <option value="Bengali">Bengali / বাংলা</option>
                      <option value="English">English</option>
                      <option value="Hindi">Hindi</option>
                      <option value="Arabic">Arabic</option>
                    </select>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    disabled={ocrLoading}
                    onClick={handleRunOcr}
                    className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {ocrLoading && !ocrProgress && !offlineOcrStatus ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Extracting Text &amp; Tables...</span>
                      </>
                    ) : (
                      <>
                        <ScanText className="w-4 h-4" />
                        <span>Extract Page Text, Total &amp; Tables</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    disabled={ocrLoading}
                    onClick={handleRunOfflineOcr}
                    className="w-full py-2 px-4 rounded-xl border border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/30 hover:bg-emerald-100 dark:hover:bg-emerald-950/50 disabled:opacity-60 text-emerald-800 dark:text-emerald-300 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {offlineOcrStatus ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        <span className="truncate">{offlineOcrStatus}</span>
                      </>
                    ) : (
                      <>
                        <ShieldCheck className="w-3.5 h-3.5" />
                        <span>Private Offline OCR (0 Bytes Sent)</span>
                      </>
                    )}
                  </button>

                  {doc.pages.length > 1 && (
                    <button
                      type="button"
                      disabled={ocrLoading}
                      onClick={handleRunOcrAllPages}
                      className="w-full py-2 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer tabular-nums"
                    >
                      {ocrProgress ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-teal-400" />
                          <span>
                            OCR All Pages ({ocrProgress.done} / {ocrProgress.total})
                          </span>
                        </>
                      ) : (
                        <>
                          <Layers className="w-3.5 h-3.5 text-teal-400" />
                          <span>OCR All {doc.pages.length} Pages (Searchable PDF)</span>
                        </>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={autoRenameLoading}
                    onClick={handleAiAutoRename}
                    className="w-full py-2 px-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>Auto-Rename &amp; Categorize Folder</span>
                  </button>

                  {onOpenStudyQuiz && (
                    <button
                      type="button"
                      onClick={() => onOpenStudyQuiz(doc.id)}
                      className="w-full py-2 px-4 rounded-xl border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/30 hover:border-indigo-500 text-indigo-800 dark:text-indigo-200 text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <GraduationCap className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" />
                      <span>Generate MCQ Quiz &amp; Study Notes</span>
                    </button>
                  )}
                </div>

                {ocrError && (
                  <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300 space-y-2">
                    <div>{ocrError}</div>
                    <button
                      type="button"
                      disabled={ocrLoading}
                      onClick={handleRunOfflineOcr}
                      className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>Switch to Private Offline OCR</span>
                    </button>
                  </div>
                )}

                {(ocrSuggestedTitle || ocrReceiptTotal) && (
                  <div className="p-3 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 flex items-center justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-[11px] text-teal-800 dark:text-teal-300 font-medium">
                        AI Smart Metadata
                        {ocrSuggestedCategory ? ` · ${ocrSuggestedCategory}` : ''}
                      </div>
                      {ocrSuggestedTitle && (
                        <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          {ocrSuggestedTitle}
                        </div>
                      )}
                      {ocrReceiptTotal && (
                        <div className="text-[11px] font-mono text-teal-700 dark:text-teal-400 tabular-nums">
                          Detected Total: {ocrReceiptTotal}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateDocument({
                          ...doc,
                          title: ocrSuggestedTitle || doc.title,
                          category: ocrSuggestedCategory || doc.category,
                          receiptTotal: ocrReceiptTotal || doc.receiptTotal,
                          updatedAt: Date.now(),
                        })
                      }
                      className="px-2.5 py-1.5 rounded-lg bg-white dark:bg-slate-900 border border-teal-200 dark:border-teal-700 text-xs font-semibold text-teal-700 dark:text-teal-300 hover:bg-teal-100 shrink-0 cursor-pointer"
                    >
                      Apply
                    </button>
                  </div>
                )}

                {ocrFields.length > 0 && (
                  <div className="border border-slate-200 dark:border-slate-800 rounded-xl divide-y divide-slate-100 dark:divide-slate-800">
                    {ocrFields.map((field, idx) => (
                      <div
                        key={idx}
                        className="px-3 py-2 flex items-center justify-between gap-3 text-xs"
                      >
                        <span className="text-slate-500 dark:text-slate-400">
                          {field.label}
                        </span>
                        <span className="font-medium text-slate-900 dark:text-white text-right tabular-nums">
                          {field.value}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {activePage.ocrText !== undefined && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Transcript
                      </span>
                      <div className="flex items-center gap-2 flex-wrap">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(activePage.ocrText || '');
                            setCopiedText(true);
                            setTimeout(() => setCopiedText(false), 1800);
                          }}
                          className="text-xs text-teal-700 dark:text-teal-400 font-medium flex items-center gap-1 cursor-pointer"
                        >
                          {copiedText ? (
                            <>
                              <Check className="w-3.5 h-3.5" />
                              <span>Copied</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3.5 h-3.5" />
                              <span>Copy</span>
                            </>
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            downloadWordDocument(
                              doc.title || 'Scanned Document',
                              activePage.ocrText || ''
                            )
                          }
                          className="text-xs text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white font-medium flex items-center gap-1 cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          <span>Page .DOC</span>
                        </button>
                        {doc.pages.length > 1 &&
                          doc.pages.some((p) => (p.ocrText || '').trim().length > 0) && (
                            <button
                              type="button"
                              onClick={() => {
                                const combined = doc.pages
                                  .map((p, idx) =>
                                    p.ocrText?.trim()
                                      ? `--- Page ${idx + 1} ---\n${p.ocrText.trim()}`
                                      : ''
                                  )
                                  .filter(Boolean)
                                  .join('\n\n');
                                downloadWordDocument(
                                  `${doc.title || 'Scanned Document'} (Full)`,
                                  combined || activePage.ocrText || ''
                                );
                              }}
                              className="text-xs text-teal-700 dark:text-teal-400 hover:underline font-semibold flex items-center gap-1 cursor-pointer"
                            >
                              <FileText className="w-3.5 h-3.5" />
                              <span>Full .DOC</span>
                            </button>
                          )}
                        {ocrCsv && (
                          <button
                            type="button"
                            onClick={() => {
                              const blob = new Blob([ocrCsv], {
                                type: 'text/csv;charset=utf-8',
                              });
                              downloadBlob(blob, `${doc.title || 'table'}.csv`);
                            }}
                            className="text-xs text-teal-700 dark:text-teal-400 font-medium flex items-center gap-1 cursor-pointer"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            <span>Excel .CSV</span>
                          </button>
                        )}
                      </div>
                    </div>

                    <textarea
                      value={activePage.ocrText}
                      onChange={(e) =>
                        updatePageDirect(activePage.id, (curr) => ({
                          ...curr,
                          ocrText: e.target.value,
                        }))
                      }
                      rows={9}
                      className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 leading-relaxed focus:outline-none focus:border-teal-600 font-mono"
                    />
                  </div>
                )}
              </div>
            )}
          </div>
        </aside>
      </div>

      {/* Mobile One-Thumb Bottom Action Dock */}
      <div className="lg:hidden sticky bottom-0 z-30 bg-white/95 dark:bg-[#0b1120]/95 backdrop-blur border-t border-slate-200 dark:border-slate-800 px-3 py-2 flex items-center justify-around gap-1">
        <button
          type="button"
          disabled={safeIdx === 0}
          onClick={() => setActivePageIdx((i) => Math.max(0, i - 1))}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-medium text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Prev</span>
        </button>

        <button
          type="button"
          onClick={() => setShowCropper(true)}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
        >
          <Crop className="w-4 h-4 text-teal-600 dark:text-teal-400" />
          <span>Crop</span>
        </button>

        <button
          type="button"
          disabled={isProcessing}
          onClick={() =>
            reprocessPage(
              {
                ...activePage,
                filter: activePage.filter === 'deshadow' ? 'magic' : 'deshadow',
              },
              true
            )
          }
          className="flex flex-col items-center gap-0.5 px-3 py-1 rounded-lg text-[10px] font-semibold text-teal-700 dark:text-teal-300 bg-teal-50 dark:bg-teal-950/50 cursor-pointer"
        >
          <Sparkles className="w-4 h-4" />
          <span>Clean</span>
        </button>

        <button
          type="button"
          onClick={handleQuickRotate}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
        >
          <RotateCw className="w-4 h-4" />
          <span>Rotate</span>
        </button>

        <button
          type="button"
          onClick={() => setShowExportMenu(true)}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-semibold text-white bg-teal-600 cursor-pointer"
        >
          <FileDown className="w-4 h-4" />
          <span>PDF</span>
        </button>

        <button
          type="button"
          disabled={safeIdx >= doc.pages.length - 1}
          onClick={() => setActivePageIdx((i) => Math.min(doc.pages.length - 1, i + 1))}
          className="flex flex-col items-center gap-0.5 px-2.5 py-1 rounded-lg text-[10px] font-medium text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
        >
          <ArrowRight className="w-4 h-4" />
          <span>Next</span>
        </button>
      </div>

      {showCropper && (
        <PerspectiveCropper
          imageUrl={activePage.originalUrl}
          initialCorners={activePage.corners}
          initialRotation={activePage.rotation}
          onCancel={() => setShowCropper(false)}
          onApply={handleApplyCrop}
        />
      )}

      {showBookSplit && (
        <BookSplitModal
          spreadImages={[activePage.croppedUrl]}
          initialFilter={activePage.filter}
          confirmLabel="Split Into 2 Pages"
          onCancel={() => setShowBookSplit(false)}
          onConfirm={(halves) => {
            setShowBookSplit(false);
            if (halves.length === 0) return;
            const splitPages: ScannedPage[] = halves.map((h, i) => ({
              ...activePage,
              id: `page-${Date.now()}-split-${i}`,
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
              signatures: [],
              brushStrokes: [],
              textAnnotations: [],
              width: h.width,
              height: h.height,
            }));
            const nextPages = [...doc.pages];
            nextPages.splice(safeIdx, 1, ...splitPages);
            commitPagesWithHistory(nextPages);
            showToast(`Book spread split into ${splitPages.length} pages.`);
          }}
        />
      )}

      {showSignaturePad && (
        <SignaturePadModal
          onClose={() => setShowSignaturePad(false)}
          onSave={(dataUrl) => {
            onSaveSignature({
              id: `saved-sig-${Date.now()}`,
              dataUrl,
              createdAt: Date.now(),
            });
            setShowSignaturePad(false);
            handlePlaceSignature(dataUrl);
          }}
        />
      )}
    </div>
  );
};
