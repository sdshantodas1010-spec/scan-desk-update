import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ArrowUp,
  Calendar,
  Check,
  Code2,
  Copy,
  Download,
  FileArchive,
  FileDown,
  FilePlus2,
  FileText,
  Gauge,
  Image as ImageIcon,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  PenTool,
  Plus,
  RotateCcw,
  RotateCw,
  Scissors,
  ShieldCheck,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { SignaturePadModal } from './SignaturePadModal';
import { SavedSignature, ScanDocument } from '../types/scanner';
import {
  compressPdfBytes,
  compressPdfToTargetSize,
  downloadBlob,
  downloadWordDocument,
  exportDocumentToPdf,
  exportRenderedImagesAsZip,
  extractPdfTextOffline,
  fillAndSignVectorPdf,
  getPdfPageCount,
  mergePdfSources,
  parsePageRange,
  protectAndStampPdfBytes,
  renderPdfToImages,
  reorganizePdfPages,
  splitPdfByIndices,
  VectorPdfOverlay,
} from '../utils/pdfEngine';

export type PdfToolTab =
  | 'merge'
  | 'compress'
  | 'organize'
  | 'split'
  | 'fillsign'
  | 'protect'
  | 'pdf2img'
  | 'pdf2text'
  | 'embed';

interface PdfToolsViewProps {
  documents: ScanDocument[];
  savedSignatures?: SavedSignature[];
  onSaveSignature?: (sig: SavedSignature) => void;
  initialTool?: PdfToolTab;
  preloadedPdf?: {
    name: string;
    bytes: ArrayBuffer;
    sizeBytes: number;
    key: number;
  } | null;
  onImportPdfAsDocument: (
    title: string,
    renderedPages: Array<{ dataUrl: string; width: number; height: number }>
  ) => void;
}

type MergeItem =
  | { id: string; kind: 'doc'; name: string; pageCount: number; doc: ScanDocument }
  | { id: string; kind: 'pdf'; name: string; bytes: ArrayBuffer; sizeKb: number };

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const PdfToolsView: React.FC<PdfToolsViewProps> = ({
  documents,
  savedSignatures = [],
  onSaveSignature,
  initialTool,
  preloadedPdf,
  onImportPdfAsDocument,
}) => {
  const [activeTool, setActiveTool] = useState<PdfToolTab>(initialTool || 'merge');

  // Merge State
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const [mergeQueue, setMergeQueue] = useState<MergeItem[]>([]);
  const [outputName, setOutputName] = useState('Merged_Documents');
  const [merging, setMerging] = useState(false);
  const [mergeError, setMergeError] = useState<string | null>(null);

  // Compress State
  const compressInputRef = useRef<HTMLInputElement | null>(null);
  const [compressMode, setCompressMode] = useState<'preset' | 'target'>('preset');
  const [compressPreset, setCompressPreset] = useState<'extreme' | 'balanced' | 'high'>(
    'balanced'
  );
  const [targetSizeKb, setTargetSizeKb] = useState<number>(500);
  const [compressSource, setCompressSource] = useState<{
    name: string;
    bytes: ArrayBuffer;
    originalSize: number;
  } | null>(null);
  const [compressedResult, setCompressedResult] = useState<{
    blob: Blob;
    pageCount: number;
    newSize: number;
    savedPct: number;
    matchedTarget?: boolean;
    targetKb?: number;
  } | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [compressError, setCompressError] = useState<string | null>(null);

  // Visual Page Organizer State
  const organizeInputRef = useRef<HTMLInputElement | null>(null);
  const [organizeSource, setOrganizeSource] = useState<{
    name: string;
    bytes: ArrayBuffer;
  } | null>(null);
  const [organizePages, setOrganizePages] = useState<
    Array<{ uid: string; origIndex: number; thumb: string; rotateDeg: number }>
  >([]);
  const [organizingLoad, setOrganizingLoad] = useState(false);
  const [organizingSave, setOrganizingSave] = useState(false);
  const [organizeError, setOrganizeError] = useState<string | null>(null);

  // Split State
  const splitInputRef = useRef<HTMLInputElement | null>(null);
  const [splitFile, setSplitFile] = useState<{
    name: string;
    bytes: ArrayBuffer;
    pageCount: number;
  } | null>(null);
  const [splitRange, setSplitRange] = useState('1-2');
  const [splitting, setSplitting] = useState(false);
  const [splitError, setSplitError] = useState<string | null>(null);

  // Protect & Stamp State
  const protectInputRef = useRef<HTMLInputElement | null>(null);
  const [protectFile, setProtectFile] = useState<{
    name: string;
    bytes: ArrayBuffer;
    pageCount: number;
  } | null>(null);
  const [protectWatermark, setProtectWatermark] = useState('CONFIDENTIAL');
  const [protectOpacity, setProtectOpacity] = useState(0.22);
  const [protectPageNumbers, setProtectPageNumbers] = useState(true);
  const [protectPassword, setProtectPassword] = useState('');
  const [protecting, setProtecting] = useState(false);
  const [protectError, setProtectError] = useState<string | null>(null);

  // PDF to Images State
  const pdf2ImgInputRef = useRef<HTMLInputElement | null>(null);
  const [pdfImagesTitle, setPdfImagesTitle] = useState('');
  const [pdf2ImgScale, setPdf2ImgScale] = useState<1.5 | 2.2 | 3.0>(2.2);
  const [renderedPages, setRenderedPages] = useState<
    Array<{ pageNumber: number; dataUrl: string; width: number; height: number }>
  >([]);
  const [renderingPdf, setRenderingPdf] = useState(false);
  const [zippingImages, setZippingImages] = useState(false);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Offline PDF Text Extractor State
  const pdfTextInputRef = useRef<HTMLInputElement | null>(null);
  const [pdfTextResult, setPdfTextResult] = useState<{
    title: string;
    text: string;
    pageCount: number;
    hasText: boolean;
  } | null>(null);
  const [extractingText, setExtractingText] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [copiedExtracted, setCopiedExtracted] = useState(false);

  // Embed snippet state
  const [copiedEmbed, setCopiedEmbed] = useState(false);

  const embedUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/?embed=1`
      : 'https://your-scandesk-url/?embed=1';

  const embedCode = `<section id="genesis22-scanner" style="width:100%;min-height:820px;border-radius:16px;overflow:hidden;border:1px solid #1e293b;">\n  <iframe\n    src="${embedUrl}"\n    title="Genesis22 Document Scanner"\n    allow="camera"\n    style="width:100%;height:820px;border:0;"\n  ></iframe>\n</section>`;

  const handleUploadPdfsForMerge = async (files: FileList | null) => {
    if (!files) return;
    const pdfs = Array.from(files).filter((f) =>
      f.name.toLowerCase().endsWith('.pdf')
    );
    const items: MergeItem[] = await Promise.all(
      pdfs.map(async (file, idx) => ({
        id: `pdf-${Date.now()}-${idx}`,
        kind: 'pdf',
        name: file.name,
        bytes: await file.arrayBuffer(),
        sizeKb: Math.max(1, Math.round(file.size / 1024)),
      }))
    );
    setMergeQueue((prev) => [...prev, ...items]);
  };

  const handleAddDocToQueue = (doc: ScanDocument) => {
    setMergeQueue((prev) => [
      ...prev,
      {
        id: `doc-item-${doc.id}-${Date.now()}`,
        kind: 'doc',
        name: doc.title,
        pageCount: doc.pages.length,
        doc,
      },
    ]);
  };

  // Vector PDF Fill & Sign State
  const fillSignInputRef = useRef<HTMLInputElement | null>(null);
  const fillSignSigUploadRef = useRef<HTMLInputElement | null>(null);
  const fillSignCanvasRef = useRef<HTMLDivElement | null>(null);
  const [fillSignFile, setFillSignFile] = useState<{
    name: string;
    bytes: ArrayBuffer;
    thumbs: Array<{ dataUrl: string; width: number; height: number }>;
  } | null>(null);
  const [fillSignPageIdx, setFillSignPageIdx] = useState(0);
  const [fillSignLoading, setFillSignLoading] = useState(false);
  const [fillSignSaving, setFillSignSaving] = useState(false);
  const [fillSignError, setFillSignError] = useState<string | null>(null);
  const [fillSignMode, setFillSignMode] = useState<'sig' | 'text'>('sig');
  const [activeSigUrl, setActiveSigUrl] = useState<string>(
    savedSignatures[0]?.dataUrl || ''
  );
  const [fillSignText, setFillSignText] = useState<string>(
    new Date().toLocaleDateString()
  );
  const [fillSignColor, setFillSignColor] = useState('#0f172a');
  const [fillSignFontPt, setFillSignFontPt] = useState(13);
  const [fillSignOverlays, setFillSignOverlays] = useState<VectorPdfOverlay[]>([]);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [draggingOverlayId, setDraggingOverlayId] = useState<string | null>(null);
  const [showFillSignPadModal, setShowFillSignPadModal] = useState(false);

  const selectedOverlay =
    fillSignOverlays.find((o) => o.id === selectedOverlayId) || null;

  const updateSelectedOverlay = (
    updater: (ov: VectorPdfOverlay) => VectorPdfOverlay
  ) => {
    if (!selectedOverlayId) return;
    setFillSignOverlays((prev) =>
      prev.map((ov) => (ov.id === selectedOverlayId ? updater(ov) : ov))
    );
  };

  const handleLoadFillSignBytes = async (cleanName: string, bytes: ArrayBuffer) => {
    setFillSignLoading(true);
    setFillSignError(null);
    try {
      const thumbs = await renderPdfToImages(bytes, 1.25, 35);
      setFillSignFile({ name: cleanName, bytes, thumbs });
      setFillSignPageIdx(0);
      setFillSignOverlays([]);
      setSelectedOverlayId(null);
    } catch {
      setFillSignError('Unable to read PDF. Ensure it is a valid unencrypted PDF.');
    } finally {
      setFillSignLoading(false);
    }
  };

  const handleUploadFillSignPdf = async (file: File | undefined) => {
    if (!file) return;
    const bytes = await file.arrayBuffer();
    await handleLoadFillSignBytes(file.name.replace(/\.pdf$/i, ''), bytes);
  };

  const handleSaveVectorSignedPdf = async () => {
    if (!fillSignFile) return;
    setFillSignSaving(true);
    setFillSignError(null);
    try {
      const blob = await fillAndSignVectorPdf(fillSignFile.bytes, fillSignOverlays);
      downloadBlob(blob, `${fillSignFile.name}_signed_vector.pdf`);
    } catch (err) {
      setFillSignError(err instanceof Error ? err.message : 'Failed to save signed PDF.');
    } finally {
      setFillSignSaving(false);
    }
  };

  const handleDuplicateSelectedToAllPages = () => {
    if (!fillSignFile || !selectedOverlay) return;
    const existingPages = new Set(
      fillSignOverlays
        .filter(
          (o) =>
            o.kind === selectedOverlay.kind &&
            Math.abs(o.xNorm - selectedOverlay.xNorm) < 0.01 &&
            Math.abs(o.yNorm - selectedOverlay.yNorm) < 0.01
        )
        .map((o) => o.pageIndex)
    );
    const additions: VectorPdfOverlay[] = [];
    for (let i = 0; i < fillSignFile.thumbs.length; i++) {
      if (i === selectedOverlay.pageIndex || existingPages.has(i)) continue;
      additions.push({
        ...selectedOverlay,
        id: `ov-${Date.now()}-${i}`,
        pageIndex: i,
      });
    }
    if (additions.length > 0) {
      setFillSignOverlays((prev) => [...prev, ...additions]);
    }
  };

  const moveItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= mergeQueue.length) return;
    const next = [...mergeQueue];
    const [picked] = next.splice(idx, 1);
    next.splice(target, 0, picked);
    setMergeQueue(next);
  };

  const handleMergeDownload = async () => {
    if (mergeQueue.length < 2) {
      setMergeError('Add at least 2 documents or PDF files to merge.');
      return;
    }
    setMerging(true);
    setMergeError(null);
    try {
      const mergedBytes = await mergePdfSources(mergeQueue);
      const buffer = mergedBytes.buffer.slice(
        mergedBytes.byteOffset,
        mergedBytes.byteOffset + mergedBytes.byteLength
      ) as ArrayBuffer;
      const blob = new Blob([buffer], { type: 'application/pdf' });
      const cleanName = (outputName || 'Merged_Documents')
        .trim()
        .replace(/[^a-zA-Z0-9-_ ]/g, '')
        .replace(/\s+/g, '_');
      downloadBlob(blob, `${cleanName}.pdf`);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : 'Failed to merge PDFs.');
    } finally {
      setMerging(false);
    }
  };

  const handleLoadCompressFile = async (file: File | undefined) => {
    if (!file) return;
    setCompressError(null);
    setCompressedResult(null);
    try {
      const bytes = await file.arrayBuffer();
      setCompressSource({
        name: file.name.replace(/\.pdf$/i, ''),
        bytes,
        originalSize: file.size,
      });
    } catch {
      setCompressError('Failed to read PDF file.');
    }
  };

  const handleLoadCompressFromDoc = async (doc: ScanDocument) => {
    setCompressError(null);
    setCompressedResult(null);
    try {
      const blob = await exportDocumentToPdf(doc, {
        pageSize: 'a4',
        quality: 'high',
        marginMm: 8,
      });
      const bytes = await blob.arrayBuffer();
      setCompressSource({
        name: doc.title,
        bytes,
        originalSize: blob.size,
      });
    } catch {
      setCompressError('Could not prepare document for compression.');
    }
  };

  const handleRunCompress = async () => {
    if (!compressSource) return;
    setCompressing(true);
    setCompressError(null);
    try {
      if (compressMode === 'target') {
        const cleanTarget = Math.max(40, Math.min(25000, Number(targetSizeKb) || 500));
        const res = await compressPdfToTargetSize(compressSource.bytes, cleanTarget);
        const savedPct =
          compressSource.originalSize > 0
            ? Math.round(
                ((compressSource.originalSize - res.blob.size) /
                  compressSource.originalSize) *
                  100
              )
            : 0;
        setCompressedResult({
          blob: res.blob,
          pageCount: res.pageCount,
          newSize: res.blob.size,
          savedPct,
          matchedTarget: res.matchedTarget,
          targetKb: cleanTarget,
        });
      } else {
        const { blob, pageCount } = await compressPdfBytes(
          compressSource.bytes,
          compressPreset
        );
        const savedPct =
          compressSource.originalSize > 0
            ? Math.round(
                ((compressSource.originalSize - blob.size) /
                  compressSource.originalSize) *
                  100
              )
            : 0;
        setCompressedResult({
          blob,
          pageCount,
          newSize: blob.size,
          savedPct,
        });
      }
    } catch (err) {
      setCompressError(
        err instanceof Error ? err.message : 'Compression failed.'
      );
    } finally {
      setCompressing(false);
    }
  };

  const handleLoadSplitPdf = async (file: File | undefined) => {
    if (!file) return;
    setSplitError(null);
    try {
      const bytes = await file.arrayBuffer();
      const pageCount = await getPdfPageCount(bytes);
      setSplitFile({ name: file.name, bytes, pageCount });
      setSplitRange(pageCount > 1 ? `1-${Math.min(2, pageCount)}` : '1');
    } catch {
      setSplitError(
        'Unable to read PDF file. Ensure it is a valid unencrypted PDF.'
      );
    }
  };

  const handleSplitDownload = async () => {
    if (!splitFile) return;
    setSplitting(true);
    setSplitError(null);
    try {
      const indices = parsePageRange(splitRange, splitFile.pageCount);
      if (indices.length === 0) {
        throw new Error(
          `Enter valid page numbers between 1 and ${splitFile.pageCount}.`
        );
      }
      const bytes = await splitPdfByIndices(splitFile.bytes, indices);
      const buf = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer;
      const base = splitFile.name.replace(/\.pdf$/i, '');
      downloadBlob(
        new Blob([buf], { type: 'application/pdf' }),
        `${base}_split.pdf`
      );
    } catch (err) {
      setSplitError(err instanceof Error ? err.message : 'Failed to split PDF.');
    } finally {
      setSplitting(false);
    }
  };

  const handleLoadOrganizePdf = async (file: File | undefined) => {
    if (!file) return;
    setOrganizeError(null);
    setOrganizingLoad(true);
    try {
      const bytes = await file.arrayBuffer();
      const thumbs = await renderPdfToImages(bytes, 0.75, 60);
      setOrganizeSource({ name: file.name.replace(/\.pdf$/i, ''), bytes });
      setOrganizePages(
        thumbs.map((pg, idx) => ({
          uid: `org-${Date.now()}-${idx}`,
          origIndex: pg.pageNumber - 1,
          thumb: pg.dataUrl,
          rotateDeg: 0,
        }))
      );
    } catch (err) {
      setOrganizeError(
        err instanceof Error ? err.message : 'Unable to load PDF pages.'
      );
    } finally {
      setOrganizingLoad(false);
    }
  };

  const handleSaveOrganizedPdf = async () => {
    if (!organizeSource || organizePages.length === 0) return;
    setOrganizingSave(true);
    setOrganizeError(null);
    try {
      const bytes = await reorganizePdfPages(
        organizeSource.bytes,
        organizePages.map((p) => ({
          pageIndex: p.origIndex,
          rotateDeg: p.rotateDeg,
        }))
      );
      const buf = bytes.buffer.slice(
        bytes.byteOffset,
        bytes.byteOffset + bytes.byteLength
      ) as ArrayBuffer;
      downloadBlob(
        new Blob([buf], { type: 'application/pdf' }),
        `${organizeSource.name}_organized.pdf`
      );
    } catch (err) {
      setOrganizeError(
        err instanceof Error ? err.message : 'Failed to save organized PDF.'
      );
    } finally {
      setOrganizingSave(false);
    }
  };

  const handleLoadProtectPdf = async (file: File | undefined) => {
    if (!file) return;
    setProtectError(null);
    try {
      const bytes = await file.arrayBuffer();
      const pageCount = await getPdfPageCount(bytes);
      setProtectFile({ name: file.name.replace(/\.pdf$/i, ''), bytes, pageCount });
    } catch {
      setProtectError('Could not read PDF file. Ensure it is unencrypted.');
    }
  };

  const handleRunProtectPdf = async () => {
    if (!protectFile) return;
    setProtecting(true);
    setProtectError(null);
    try {
      const blob = await protectAndStampPdfBytes(protectFile.bytes, {
        watermarkText: protectWatermark,
        watermarkOpacity: protectOpacity,
        addPageNumbers: protectPageNumbers,
        password: protectPassword,
      });
      downloadBlob(blob, `${protectFile.name}_protected.pdf`);
    } catch (err) {
      setProtectError(
        err instanceof Error ? err.message : 'Failed to protect or stamp PDF.'
      );
    } finally {
      setProtecting(false);
    }
  };

  const handleExtractPdfText = async (file: File | undefined) => {
    if (!file) return;
    setExtractingText(true);
    setExtractError(null);
    try {
      const bytes = await file.arrayBuffer();
      const res = await extractPdfTextOffline(bytes, 80);
      setPdfTextResult({
        title: file.name.replace(/\.pdf$/i, ''),
        ...res,
      });
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : 'Failed to extract text from PDF.'
      );
    } finally {
      setExtractingText(false);
    }
  };

  const handleRenderPdfToImages = async (file: File | undefined) => {
    if (!file) return;
    setRenderingPdf(true);
    setRenderError(null);
    setPdfImagesTitle(file.name.replace(/\.pdf$/i, ''));
    try {
      const bytes = await file.arrayBuffer();
      const pages = await renderPdfToImages(bytes, pdf2ImgScale, 60);
      setRenderedPages(pages);
    } catch (err) {
      setRenderError(
        err instanceof Error ? err.message : 'Could not render PDF pages.'
      );
    } finally {
      setRenderingPdf(false);
    }
  };

  useEffect(() => {
    if (initialTool) {
      setActiveTool(initialTool);
    }
  }, [initialTool]);

  useEffect(() => {
    if (!preloadedPdf) return;
    const cleanName = preloadedPdf.name.replace(/\.pdf$/i, '');
    const bytes = preloadedPdf.bytes;

    if (initialTool === 'compress') {
      setCompressSource({
        name: cleanName,
        bytes,
        originalSize: preloadedPdf.sizeBytes,
      });
      setCompressedResult(null);
    } else if (initialTool === 'organize') {
      setOrganizingLoad(true);
      renderPdfToImages(bytes, 0.75, 60)
        .then((thumbs) => {
          setOrganizeSource({ name: cleanName, bytes });
          setOrganizePages(
            thumbs.map((pg, idx) => ({
              uid: `org-${Date.now()}-${idx}`,
              origIndex: pg.pageNumber - 1,
              thumb: pg.dataUrl,
              rotateDeg: 0,
            }))
          );
        })
        .catch(() => {})
        .finally(() => setOrganizingLoad(false));
    } else if (initialTool === 'fillsign') {
      void handleLoadFillSignBytes(cleanName, bytes);
    } else if (initialTool === 'protect') {
      getPdfPageCount(bytes)
        .then((pageCount) => setProtectFile({ name: cleanName, bytes, pageCount }))
        .catch(() => {});
    } else if (initialTool === 'pdf2text') {
      setExtractingText(true);
      extractPdfTextOffline(bytes, 80)
        .then((res) => setPdfTextResult({ title: cleanName, ...res }))
        .catch(() => {})
        .finally(() => setExtractingText(false));
    }
  }, [preloadedPdf, initialTool]);

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12 space-y-6">
      <div className="flex flex-col gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            All-in-One PDF &amp; Document Suite
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Merge, target-size compress, non-destructively fill &amp; sign vector PDFs, reorder pages, split, watermark, or extract text.
          </p>
        </div>

        {/* Segmented Tool Switcher */}
        <div className="flex items-center gap-1 p-1 bg-slate-200/80 dark:bg-[#111622] border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto">
          {(
            [
              { id: 'merge', label: 'Merge PDF', icon: Layers },
              { id: 'compress', label: 'Compress PDF', icon: Gauge },
              { id: 'fillsign', label: 'Fill & Sign (Vector)', icon: PenTool },
              { id: 'organize', label: 'Organize Pages', icon: LayoutGrid },
              { id: 'split', label: 'Split PDF', icon: Scissors },
              { id: 'protect', label: 'Protect & Stamp', icon: ShieldCheck },
              { id: 'pdf2img', label: 'PDF to JPG / ZIP', icon: ImageIcon },
              { id: 'pdf2text', label: 'PDF to Text / Word', icon: FileText },
              { id: 'embed', label: 'Genesis22 Embed', icon: Code2 },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = activeTool === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTool(tab.id)}
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active
                    ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* TOOL 1: MERGE PDF */}
      {activeTool === 'merge' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                One-Tap PDF Merger
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Combine local PDF files with scanned documents from your library in any order.
              </p>
            </div>

            <button
              type="button"
              onClick={() => pdfInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-teal-600 hover:bg-slate-800 dark:hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Upload PDF Files</span>
            </button>
            <input
              ref={pdfInputRef}
              type="file"
              accept="application/pdf"
              multiple
              className="hidden"
              onChange={(e) => {
                handleUploadPdfsForMerge(e.target.files);
                e.target.value = '';
              }}
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800">
            <div className="p-6 space-y-3">
              <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                Add from Scanned Library
              </h3>
              <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                {documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <img
                        src={doc.pages[0]?.processedUrl}
                        alt={doc.title}
                        referrerPolicy="no-referrer"
                        className="w-10 h-12 rounded object-cover border border-slate-200 dark:border-slate-700 shrink-0"
                      />
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                          {doc.title}
                        </div>
                        <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                          {doc.pages.length} page{doc.pages.length > 1 ? 's' : ''} ·{' '}
                          {doc.category}
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleAddDocToQueue(doc)}
                      className="px-3 py-1.5 rounded-lg bg-teal-50 dark:bg-teal-950/60 hover:bg-teal-100 text-teal-800 dark:text-teal-300 text-xs font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>

            <div className="p-6 flex flex-col justify-between space-y-5">
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    Merge Sequence ({mergeQueue.length})
                  </h3>
                  {mergeQueue.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setMergeQueue([])}
                      className="text-xs text-slate-500 hover:text-slate-800 dark:hover:text-white cursor-pointer"
                    >
                      Clear All
                    </button>
                  )}
                </div>

                {mergeQueue.length === 0 ? (
                  <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
                    Select documents from the left or upload PDF files to build your merged PDF.
                  </div>
                ) : (
                  <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
                    {mergeQueue.map((item, idx) => (
                      <div
                        key={item.id}
                        className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/70 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                            {idx + 1}. {item.name}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {item.kind === 'doc'
                              ? `Scanned Doc · ${item.pageCount} page(s)`
                              : `Uploaded PDF · ${item.sizeKb} KB`}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => moveItem(idx, -1)}
                            disabled={idx === 0}
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                            aria-label="Move up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveItem(idx, 1)}
                            disabled={idx === mergeQueue.length - 1}
                            className="p-1.5 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                            aria-label="Move down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setMergeQueue((prev) => prev.filter((q) => q.id !== item.id))
                            }
                            className="p-1.5 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-600 dark:text-rose-400 cursor-pointer"
                            aria-label="Remove item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {mergeError && (
                <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
                  {mergeError}
                </div>
              )}

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-stretch sm:items-center gap-3">
                <input
                  type="text"
                  value={outputName}
                  onChange={(e) => setOutputName(e.target.value)}
                  placeholder="Merged filename"
                  aria-label="Merged output filename"
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-medium focus:outline-none focus:border-teal-600"
                />
                <button
                  type="button"
                  disabled={merging || mergeQueue.length < 2}
                  onClick={handleMergeDownload}
                  className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                >
                  {merging ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Merging...</span>
                    </>
                  ) : (
                    <>
                      <FileDown className="w-4 h-4" />
                      <span>Merge &amp; Download PDF</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* TOOL 2: SMART PDF COMPRESSOR */}
      {activeTool === 'compress' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Smart PDF Compressor
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Shrink oversized PDFs for portals, visa applications, and email attachments while keeping text sharp.
              </p>
            </div>
            <button
              type="button"
              onClick={() => compressInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Upload PDF to Compress</span>
            </button>
            <input
              ref={compressInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleLoadCompressFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {documents.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-600 dark:text-slate-400">
                Or pick a scanned document from your library:
              </div>
              <div className="flex items-center gap-2 overflow-x-auto pb-1">
                {documents.slice(0, 8).map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => handleLoadCompressFromDoc(doc)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-xs font-medium text-slate-700 dark:text-slate-200 whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    {doc.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          {compressError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {compressError}
            </div>
          )}

          {compressSource ? (
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0b1120] space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {compressSource.name}.pdf
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                    Original Size: {formatFileSize(compressSource.originalSize)}
                  </div>
                </div>

                <div className="flex items-center gap-1 p-1 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl">
                  <button
                    type="button"
                    onClick={() => {
                      setCompressMode('preset');
                      setCompressedResult(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      compressMode === 'preset'
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Quality Presets
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompressMode('target');
                      setCompressedResult(null);
                    }}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                      compressMode === 'target'
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    Target Size (KB / MB)
                  </button>
                </div>
              </div>

              {compressMode === 'preset' ? (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {(
                    [
                      {
                        id: 'extreme',
                        label: 'Max Compression',
                        hint: 'Smallest KB for portals',
                      },
                      {
                        id: 'balanced',
                        label: 'Balanced (Recommended)',
                        hint: 'Crisp text + light file',
                      },
                      {
                        id: 'high',
                        label: 'High Quality',
                        hint: 'Print-ready clarity',
                      },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setCompressPreset(p.id);
                        setCompressedResult(null);
                      }}
                      className={`px-3.5 py-2.5 rounded-xl border text-left transition-colors cursor-pointer ${
                        compressPreset === p.id
                          ? 'border-teal-600 bg-teal-600 text-white'
                          : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      <div className="text-xs font-semibold whitespace-nowrap">
                        {p.label}
                      </div>
                      <div
                        className={`text-[10px] ${
                          compressPreset === p.id
                            ? 'text-teal-100'
                            : 'text-slate-400'
                        }`}
                      >
                        {p.hint}
                      </div>
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-3 p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Compress Strictly Under Target File Size:
                    </span>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="number"
                        min={50}
                        max={25000}
                        step={50}
                        value={targetSizeKb}
                        onChange={(e) => {
                          setTargetSizeKb(Number(e.target.value));
                          setCompressedResult(null);
                        }}
                        aria-label="Target file size in KB"
                        className="w-24 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono font-bold text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                      />
                      <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
                        KB
                      </span>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {[
                      { label: '≤ 200 KB', kb: 200 },
                      { label: '≤ 500 KB (Portal)', kb: 500 },
                      { label: '≤ 1 MB', kb: 1024 },
                      { label: '≤ 2 MB (LMS)', kb: 2048 },
                      { label: '≤ 5 MB', kb: 5120 },
                    ].map((preset) => (
                      <button
                        key={preset.kb}
                        type="button"
                        onClick={() => {
                          setTargetSizeKb(preset.kb);
                          setCompressedResult(null);
                        }}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border cursor-pointer transition-colors ${
                          targetSizeKb === preset.kb
                            ? 'bg-teal-600 border-teal-600 text-white'
                            : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-teal-500'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-4 pt-3 border-t border-slate-200 dark:border-slate-800">
                {compressedResult ? (
                  <div className="flex flex-wrap items-center gap-6">
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Compressed Size
                      </div>
                      <div className="text-lg font-bold text-teal-600 dark:text-teal-400 tabular-nums flex items-center gap-2">
                        <span>{formatFileSize(compressedResult.newSize)}</span>
                        {compressedResult.targetKb && (
                          <span
                            className={`text-[10px] font-semibold px-2 py-0.5 rounded ${
                              compressedResult.matchedTarget
                                ? 'bg-teal-100 dark:bg-teal-950 text-teal-700 dark:text-teal-300'
                                : 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300'
                            }`}
                          >
                            {compressedResult.matchedTarget
                              ? `Under ${compressedResult.targetKb >= 1024 ? `${(compressedResult.targetKb / 1024).toFixed(1)} MB` : `${compressedResult.targetKb} KB`}`
                              : 'Minimum floor reached'}
                          </span>
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Size Reduction
                      </div>
                      <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {compressedResult.savedPct > 0
                          ? `${compressedResult.savedPct}% smaller`
                          : 'Optimized'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Pages
                      </div>
                      <div className="text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                        {compressedResult.pageCount}
                      </div>
                    </div>
                  </div>
                ) : (
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    {compressMode === 'target'
                      ? `Binary search will optimize resolution & quality to stay under ${targetSizeKb} KB.`
                      : 'Choose a preset above and click Compress PDF.'}
                  </span>
                )}

                <div className="flex items-center gap-2 ml-auto">
                  <button
                    type="button"
                    disabled={compressing}
                    onClick={handleRunCompress}
                    className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                  >
                    {compressing ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Compressing...</span>
                      </>
                    ) : (
                      <>
                        <Gauge className="w-4 h-4 text-teal-400" />
                        <span>
                          {compressedResult ? 'Re-Compress' : 'Compress PDF'}
                        </span>
                      </>
                    )}
                  </button>

                  {compressedResult && (
                    <button
                      type="button"
                      onClick={() =>
                        downloadBlob(
                          compressedResult.blob,
                          `${compressSource.name}_compressed.pdf`
                        )
                      }
                      className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                    >
                      <Download className="w-4 h-4" />
                      <span>Download PDF</span>
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload a PDF or pick a scanned document above to reduce file size.
            </div>
          )}
        </section>
      )}

      {/* TOOL 3: SPLIT PDF */}
      {activeTool === 'split' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Split PDF by Page Range
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Extract specific pages (e.g., 1-3, 5) from any PDF into a clean new file.
              </p>
            </div>
            <button
              type="button"
              onClick={() => splitInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Choose PDF File</span>
            </button>
            <input
              ref={splitInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleLoadSplitPdf(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {splitError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {splitError}
            </div>
          )}

          {splitFile ? (
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {splitFile.name}
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                    Total pages: {splitFile.pageCount}
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row items-stretch sm:items-end gap-3">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Page Range to Extract (e.g. 1-3, 5)
                  </label>
                  <input
                    type="text"
                    value={splitRange}
                    onChange={(e) => setSplitRange(e.target.value)}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white text-xs font-mono focus:outline-none focus:border-teal-500"
                  />
                </div>
                <button
                  type="button"
                  disabled={splitting}
                  onClick={handleSplitDownload}
                  className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  {splitting ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Scissors className="w-4 h-4" />
                  )}
                  <span>Extract &amp; Download PDF</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload a multi-page PDF file above to select and split out specific pages.
            </div>
          )}
        </section>
      )}

      {/* TOOL: VISUAL PDF PAGE ORGANIZER */}
      {activeTool === 'organize' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Visual PDF Page Organizer (Lossless Vector)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Reorder pages visually, rotate 90°, duplicate, reverse order, or delete unwanted pages with zero quality loss.
              </p>
            </div>
            <div className="flex items-center gap-2">
              {organizePages.length > 1 && (
                <button
                  type="button"
                  onClick={() => setOrganizePages((prev) => [...prev].reverse())}
                  className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                  <span>Reverse Order</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => organizeInputRef.current?.click()}
                className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
                <span>Upload PDF</span>
              </button>
              <input
                ref={organizeInputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                onChange={(e) => {
                  handleLoadOrganizePdf(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {organizeError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {organizeError}
            </div>
          )}

          {organizingLoad ? (
            <div className="py-14 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-teal-500" />
              <span>Rendering visual page thumbnails...</span>
            </div>
          ) : organizePages.length > 0 ? (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {organizePages.map((pg, idx) => (
                  <div
                    key={pg.uid}
                    className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 overflow-hidden flex flex-col"
                  >
                    <div className="aspect-[3/4] bg-slate-950/90 flex items-center justify-center overflow-hidden p-2">
                      <img
                        src={pg.thumb}
                        alt={`PDF page ${pg.origIndex + 1}`}
                        referrerPolicy="no-referrer"
                        style={{ transform: `rotate(${pg.rotateDeg}deg)` }}
                        className="max-w-full max-h-full object-contain transition-transform"
                      />
                    </div>
                    <div className="p-2 flex items-center justify-between gap-1 text-xs border-t border-slate-200 dark:border-slate-800">
                      <span className="font-mono font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                        #{idx + 1}
                      </span>
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() => {
                            const next = [...organizePages];
                            const [picked] = next.splice(idx, 1);
                            next.splice(idx - 1, 0, picked);
                            setOrganizePages(next);
                          }}
                          className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                          aria-label="Move page left"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === organizePages.length - 1}
                          onClick={() => {
                            const next = [...organizePages];
                            const [picked] = next.splice(idx, 1);
                            next.splice(idx + 1, 0, picked);
                            setOrganizePages(next);
                          }}
                          className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                          aria-label="Move page right"
                        >
                          <ArrowRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setOrganizePages((prev) =>
                              prev.map((item) =>
                                item.uid === pg.uid
                                  ? { ...item, rotateDeg: (item.rotateDeg + 90) % 360 }
                                  : item
                              )
                            )
                          }
                          className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 cursor-pointer"
                          aria-label="Rotate 90 degrees"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={organizePages.length <= 1}
                          onClick={() =>
                            setOrganizePages((prev) => prev.filter((item) => item.uid !== pg.uid))
                          }
                          className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-500 disabled:opacity-30 cursor-pointer"
                          aria-label="Remove page"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="pt-4 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {organizePages.length} page{organizePages.length > 1 ? 's' : ''} queued · Vector-lossless rebuild
                </span>
                <button
                  type="button"
                  disabled={organizingSave}
                  onClick={handleSaveOrganizedPdf}
                  className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                >
                  {organizingSave ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Rebuilding PDF...</span>
                    </>
                  ) : (
                    <>
                      <FileDown className="w-4 h-4" />
                      <span>Save Organized PDF</span>
                    </>
                  )}
                </button>
              </div>
            </>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload any PDF file to visually reorder, rotate, reverse, or remove pages.
            </div>
          )}
        </section>
      )}

      {/* TOOL: NON-DESTRUCTIVE VECTOR FILL & SIGN */}
      {activeTool === 'fillsign' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Vector PDF Fill &amp; Sign (Zero Raster Blur)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Stamp signatures, dates, or form text directly onto existing PDF pages while keeping every original vector font crisp.
              </p>
            </div>
            <button
              type="button"
              onClick={() => fillSignInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>{fillSignFile ? 'Load Another PDF' : 'Upload PDF Form'}</span>
            </button>
            <input
              ref={fillSignInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleUploadFillSignPdf(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {fillSignError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {fillSignError}
            </div>
          )}

          {fillSignLoading ? (
            <div className="py-16 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-6 h-6 text-teal-600 animate-spin" />
              <span>Rendering vector PDF preview...</span>
            </div>
          ) : fillSignFile && fillSignFile.thumbs.length > 0 ? (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Stamp Controls */}
              <div className="lg:col-span-4 space-y-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800">
                <div className="grid grid-cols-2 gap-1.5 p-1 rounded-lg bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800">
                  <button
                    type="button"
                    onClick={() => setFillSignMode('sig')}
                    className={`py-2 px-2.5 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      fillSignMode === 'sig'
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <PenTool className="w-3.5 h-3.5" />
                    <span>Signature</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setFillSignMode('text')}
                    className={`py-2 px-2.5 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
                      fillSignMode === 'text'
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Type className="w-3.5 h-3.5" />
                    <span>Text / Date</span>
                  </button>
                </div>

                {fillSignMode === 'sig' ? (
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                        Signature / Stamp
                      </span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowFillSignPadModal(true)}
                          className="px-2 py-1 rounded-md bg-teal-600 hover:bg-teal-500 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          Draw New
                        </button>
                        <button
                          type="button"
                          onClick={() => fillSignSigUploadRef.current?.click()}
                          className="text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:underline cursor-pointer"
                        >
                          Upload
                        </button>
                      </div>
                      <input
                        ref={fillSignSigUploadRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          const reader = new FileReader();
                          reader.onload = () => setActiveSigUrl(String(reader.result));
                          reader.readAsDataURL(file);
                          e.target.value = '';
                        }}
                      />
                    </div>

                    {savedSignatures.length > 0 && (
                      <div className="grid grid-cols-2 gap-2">
                        {savedSignatures.map((sig) => (
                          <button
                            key={sig.id}
                            type="button"
                            onClick={() => setActiveSigUrl(sig.dataUrl)}
                            className={`p-2 rounded-lg border bg-white flex items-center justify-center cursor-pointer ${
                              activeSigUrl === sig.dataUrl
                                ? 'border-teal-600 ring-2 ring-teal-500/20'
                                : 'border-slate-200 dark:border-slate-700 hover:border-teal-400'
                            }`}
                          >
                            <img
                              src={sig.dataUrl}
                              alt="Saved signature"
                              referrerPolicy="no-referrer"
                              className="h-9 w-auto object-contain"
                            />
                          </button>
                        ))}
                      </div>
                    )}

                    {activeSigUrl ? (
                      <div className="p-2.5 rounded-lg border border-teal-200 dark:border-teal-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-2">
                        <img
                          src={activeSigUrl}
                          alt="Active stamp"
                          referrerPolicy="no-referrer"
                          className="h-10 w-auto max-w-[140px] object-contain bg-white rounded px-1"
                        />
                        <span className="text-[11px] text-teal-700 dark:text-teal-400 font-medium">
                          Click PDF to place, drag to move
                        </span>
                      </div>
                    ) : (
                      <div className="p-3 rounded-lg border border-dashed border-slate-300 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400">
                        Click &quot;Draw New&quot; or upload a transparent PNG signature to stamp onto PDF.
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="space-y-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                        Field Text or Date
                      </label>
                      <input
                        type="text"
                        value={fillSignText}
                        onChange={(e) => setFillSignText(e.target.value)}
                        placeholder="Type name, roll, or date..."
                        className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                      />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                      <span>Font Size</span>
                      <span className="font-mono tabular-nums">{fillSignFontPt}pt</span>
                    </div>
                    <input
                      type="range"
                      min={9}
                      max={26}
                      value={fillSignFontPt}
                      onChange={(e) => setFillSignFontPt(Number(e.target.value))}
                      className="w-full accent-teal-600 cursor-pointer"
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFillSignText(new Date().toLocaleDateString())}
                        className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-300 flex items-center gap-1 cursor-pointer"
                      >
                        <Calendar className="w-3 h-3 text-teal-600" />
                        <span>Today</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setFillSignText('APPROVED & VERIFIED')}
                        className="px-2.5 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-700 dark:text-slate-300 cursor-pointer"
                      >
                        APPROVED
                      </button>
                      <div className="flex items-center gap-1 ml-auto">
                        {['#0f172a', '#0f766e', '#1d4ed8', '#dc2626'].map((col) => (
                          <button
                            key={col}
                            type="button"
                            onClick={() => setFillSignColor(col)}
                            style={{ backgroundColor: col }}
                            aria-label={`Ink ${col}`}
                            className={`w-4 h-4 rounded-full cursor-pointer ${
                              fillSignColor === col ? 'ring-2 ring-teal-500 ring-offset-1' : ''
                            }`}
                          />
                        ))}
                      </div>
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Click PDF to place crisp vector text, then drag or resize.
                    </p>
                  </div>
                )}

                {/* Selected Overlay Precision Inspector */}
                {selectedOverlay && (
                  <div className="p-3 rounded-xl border border-teal-500/40 bg-white dark:bg-slate-900 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-teal-700 dark:text-teal-400">
                        Selected {selectedOverlay.kind === 'signature' ? 'Stamp' : 'Text'}
                      </span>
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedOverlay((ov) => ({
                              ...ov,
                              rotationDeg: ((ov.rotationDeg ?? 0) - 15) % 360,
                            }))
                          }
                          className="p-1 rounded border border-slate-200 dark:border-slate-700 hover:border-teal-500 cursor-pointer"
                          title="Rotate -15°"
                        >
                          <RotateCcw className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            updateSelectedOverlay((ov) => ({
                              ...ov,
                              rotationDeg: ((ov.rotationDeg ?? 0) + 15) % 360,
                            }))
                          }
                          className="p-1 rounded border border-slate-200 dark:border-slate-700 hover:border-teal-500 cursor-pointer"
                          title="Rotate +15°"
                        >
                          <RotateCw className="w-3 h-3" />
                        </button>
                      </div>
                    </div>

                    {selectedOverlay.kind === 'signature' ? (
                      <div>
                        <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                          <span>Width</span>
                          <span className="tabular-nums">
                            {Math.round(selectedOverlay.wNorm * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={8}
                          max={60}
                          value={Math.round(selectedOverlay.wNorm * 100)}
                          onChange={(e) =>
                            updateSelectedOverlay((ov) =>
                              ov.kind === 'signature'
                                ? { ...ov, wNorm: Number(e.target.value) / 100 }
                                : ov
                            )
                          }
                          className="w-full accent-teal-600 cursor-pointer"
                        />
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        <input
                          type="text"
                          value={selectedOverlay.text}
                          onChange={(e) =>
                            updateSelectedOverlay((ov) =>
                              ov.kind === 'text' ? { ...ov, text: e.target.value } : ov
                            )
                          }
                          className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
                        />
                        <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                          <span>Font Size</span>
                          <span className="tabular-nums">
                            {selectedOverlay.fontSizePt ?? 13}pt
                          </span>
                        </div>
                        <input
                          type="range"
                          min={9}
                          max={28}
                          value={selectedOverlay.fontSizePt ?? 13}
                          onChange={(e) =>
                            updateSelectedOverlay((ov) =>
                              ov.kind === 'text'
                                ? { ...ov, fontSizePt: Number(e.target.value) }
                                : ov
                            )
                          }
                          className="w-full accent-teal-600 cursor-pointer"
                        />
                      </div>
                    )}

                    <div>
                      <div className="flex justify-between text-[11px] text-slate-600 dark:text-slate-400">
                        <span>Opacity</span>
                        <span className="tabular-nums">
                          {Math.round((selectedOverlay.opacity ?? 1) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={20}
                        max={100}
                        value={Math.round((selectedOverlay.opacity ?? 1) * 100)}
                        onChange={(e) =>
                          updateSelectedOverlay((ov) => ({
                            ...ov,
                            opacity: Number(e.target.value) / 100,
                          }))
                        }
                        className="w-full accent-teal-600 cursor-pointer"
                      />
                    </div>

                    {fillSignFile.thumbs.length > 1 && (
                      <button
                        type="button"
                        onClick={handleDuplicateSelectedToAllPages}
                        className="w-full py-1.5 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-[11px] font-semibold text-slate-700 dark:text-slate-200 flex items-center justify-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3 h-3 text-teal-600" />
                        <span>Stamp on All {fillSignFile.thumbs.length} Pages</span>
                      </button>
                    )}
                  </div>
                )}

                <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
                  <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 tabular-nums">
                    <span>Placed Overlays: {fillSignOverlays.length}</span>
                    <div className="flex items-center gap-2">
                      {fillSignOverlays.length > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setFillSignOverlays((prev) => prev.slice(0, -1));
                              setSelectedOverlayId(null);
                            }}
                            className="text-slate-600 dark:text-slate-300 hover:text-teal-600 font-medium flex items-center gap-0.5 cursor-pointer"
                          >
                            <Undo2 className="w-3 h-3" /> Undo
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setFillSignOverlays([]);
                              setSelectedOverlayId(null);
                            }}
                            className="text-rose-500 hover:underline font-medium cursor-pointer"
                          >
                            Clear
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={fillSignSaving || fillSignOverlays.length === 0}
                    onClick={handleSaveVectorSignedPdf}
                    className="w-full py-2.5 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    {fillSignSaving ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Embedding Vector Stamps...</span>
                      </>
                    ) : (
                      <>
                        <FileDown className="w-4 h-4" />
                        <span>Export Signed Vector PDF</span>
                      </>
                    )}
                  </button>
                </div>
              </div>

              {/* Interactive Page Canvas */}
              <div className="lg:col-span-8 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    {fillSignFile.name}.pdf · Page {fillSignPageIdx + 1} of{' '}
                    {fillSignFile.thumbs.length}
                  </span>
                  {fillSignFile.thumbs.length > 1 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={fillSignPageIdx === 0}
                        onClick={() => setFillSignPageIdx((i) => Math.max(0, i - 1))}
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
                        aria-label="Previous PDF page"
                      >
                        <ArrowLeft className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={fillSignPageIdx >= fillSignFile.thumbs.length - 1}
                        onClick={() =>
                          setFillSignPageIdx((i) =>
                            Math.min(fillSignFile.thumbs.length - 1, i + 1)
                          )
                        }
                        className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
                        aria-label="Next PDF page"
                      >
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-950 p-4 flex justify-center overflow-auto">
                  <div
                    ref={fillSignCanvasRef}
                    onPointerMove={(e) => {
                      if (!draggingOverlayId || !fillSignCanvasRef.current) return;
                      const rect = fillSignCanvasRef.current.getBoundingClientRect();
                      const nx = Math.min(0.96, Math.max(0.04, (e.clientX - rect.left) / Math.max(1, rect.width)));
                      const ny = Math.min(0.96, Math.max(0.04, (e.clientY - rect.top) / Math.max(1, rect.height)));
                      setFillSignOverlays((prev) =>
                        prev.map((ov) =>
                          ov.id === draggingOverlayId ? { ...ov, xNorm: nx, yNorm: ny } : ov
                        )
                      );
                    }}
                    onPointerUp={() => setDraggingOverlayId(null)}
                    onPointerLeave={() => setDraggingOverlayId(null)}
                    onClick={(e) => {
                      if (draggingOverlayId) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const nx = (e.clientX - rect.left) / Math.max(1, rect.width);
                      const ny = (e.clientY - rect.top) / Math.max(1, rect.height);
                      const newId = `ov-${Date.now()}`;
                      if (fillSignMode === 'sig') {
                        if (!activeSigUrl) return;
                        setFillSignOverlays((prev) => [
                          ...prev,
                          {
                            id: newId,
                            kind: 'signature',
                            pageIndex: fillSignPageIdx,
                            xNorm: Math.min(0.92, Math.max(0.06, nx)),
                            yNorm: Math.min(0.94, Math.max(0.05, ny)),
                            wNorm: 0.24,
                            dataUrl: activeSigUrl,
                            rotationDeg: 0,
                            opacity: 1,
                          },
                        ]);
                        setSelectedOverlayId(newId);
                      } else if (fillSignText.trim()) {
                        setFillSignOverlays((prev) => [
                          ...prev,
                          {
                            id: newId,
                            kind: 'text',
                            pageIndex: fillSignPageIdx,
                            xNorm: Math.min(0.92, Math.max(0.06, nx)),
                            yNorm: Math.min(0.96, Math.max(0.04, ny)),
                            text: fillSignText.trim(),
                            fontSizePt: fillSignFontPt,
                            colorHex: fillSignColor,
                            rotationDeg: 0,
                            opacity: 1,
                          },
                        ]);
                        setSelectedOverlayId(newId);
                      }
                    }}
                    className="relative inline-block shadow-lg bg-white cursor-crosshair select-none touch-none max-w-full"
                  >
                    <img
                      src={fillSignFile.thumbs[fillSignPageIdx].dataUrl}
                      alt={`PDF page ${fillSignPageIdx + 1}`}
                      referrerPolicy="no-referrer"
                      className="block max-h-[620px] w-auto pointer-events-none"
                    />
                    {fillSignOverlays
                      .filter((ov) => ov.pageIndex === fillSignPageIdx)
                      .map((ov) => {
                        const isSel = ov.id === selectedOverlayId;
                        return (
                          <div
                            key={ov.id}
                            style={{
                              left: `${ov.xNorm * 100}%`,
                              top: `${ov.yNorm * 100}%`,
                              width: ov.kind === 'signature' ? `${ov.wNorm * 100}%` : 'auto',
                              opacity: ov.opacity ?? 1,
                              transform: `translate(-50%, -50%) rotate(${ov.rotationDeg ?? 0}deg)`,
                            }}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              setSelectedOverlayId(ov.id);
                              setDraggingOverlayId(ov.id);
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedOverlayId(ov.id);
                            }}
                            className={`absolute group px-1 py-0.5 rounded cursor-move ${
                              isSel
                                ? 'border-2 border-teal-500 bg-teal-500/10 ring-2 ring-teal-400/30 z-20'
                                : 'border border-dashed border-teal-500/70 bg-teal-500/5 hover:border-teal-500 z-10'
                            }`}
                          >
                            {ov.kind === 'signature' ? (
                              <img
                                src={ov.dataUrl}
                                alt="Signature overlay"
                                referrerPolicy="no-referrer"
                                className="w-full h-auto object-contain pointer-events-none"
                              />
                            ) : (
                              <span
                                style={{
                                  color: ov.colorHex || '#0f172a',
                                  fontSize: `${Math.max(10, Math.round((ov.fontSizePt ?? 13) * 0.92))}px`,
                                }}
                                className="font-bold whitespace-nowrap pointer-events-none"
                              >
                                {ov.text}
                              </span>
                            )}
                            <button
                              type="button"
                              onPointerDown={(e) => e.stopPropagation()}
                              onClick={(e) => {
                                e.stopPropagation();
                                setFillSignOverlays((prev) =>
                                  prev.filter((item) => item.id !== ov.id)
                                );
                                if (selectedOverlayId === ov.id) setSelectedOverlayId(null);
                              }}
                              aria-label="Remove overlay"
                              className="absolute -top-2 -right-2 w-4 h-4 rounded-full bg-rose-600 text-white text-[10px] leading-none flex items-center justify-center opacity-0 group-hover:opacity-100 cursor-pointer shadow"
                            >
                              ×
                            </button>
                          </div>
                        );
                      })}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload any PDF form, contract, or admit card to place crisp vector signatures, stamps, and dates without losing PDF text sharpness.
            </div>
          )}

          {showFillSignPadModal && (
            <SignaturePadModal
              onClose={() => setShowFillSignPadModal(false)}
              onSave={(dataUrl) => {
                setActiveSigUrl(dataUrl);
                onSaveSignature?.({
                  id: `saved-sig-${Date.now()}`,
                  dataUrl,
                  createdAt: Date.now(),
                });
                setShowFillSignPadModal(false);
              }}
            />
          )}
        </section>
      )}

      {/* TOOL: PROTECT, WATERMARK & PAGE-NUMBER PDF */}
      {activeTool === 'protect' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Protect, Watermark &amp; Number Any PDF
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Vector-stamp diagonal watermarks and page numbers cleanly, or add password encryption (renders encrypted pages at 2x HD).
              </p>
            </div>
            <button
              type="button"
              onClick={() => protectInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Upload PDF File</span>
            </button>
            <input
              ref={protectInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleLoadProtectPdf(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {protectError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {protectError}
            </div>
          )}

          {protectFile ? (
            <div className="p-5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900/60 space-y-5">
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-sm font-bold text-slate-900 dark:text-white">
                    {protectFile.name}.pdf
                  </div>
                  <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                    {protectFile.pageCount} page{protectFile.pageCount > 1 ? 's' : ''}
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    Diagonal Watermark Text (leave blank to skip)
                  </label>
                  <input
                    type="text"
                    value={protectWatermark}
                    onChange={(e) => setProtectWatermark(e.target.value)}
                    placeholder="CONFIDENTIAL"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                  />
                </div>

                <div>
                  <label className="flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                    <Lock className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>PDF Open Password (optional)</span>
                  </label>
                  <input
                    type="password"
                    value={protectPassword}
                    onChange={(e) => setProtectPassword(e.target.value)}
                    placeholder="Leave blank for vector-fast stamp"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-4 flex-wrap">
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={protectPageNumbers}
                      onChange={(e) => setProtectPageNumbers(e.target.checked)}
                      className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                    />
                    <span>Insert Page Numbers</span>
                  </label>

                  <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300">
                    <span>Opacity:</span>
                    <input
                      type="range"
                      min={10}
                      max={50}
                      value={Math.round(protectOpacity * 100)}
                      onChange={(e) => setProtectOpacity(Number(e.target.value) / 100)}
                      className="w-28 accent-teal-600 cursor-pointer"
                    />
                    <span className="font-mono tabular-nums">
                      {Math.round(protectOpacity * 100)}%
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={protecting}
                  onClick={handleRunProtectPdf}
                  className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                >
                  {protecting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Applying Protection...</span>
                    </>
                  ) : (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Download Protected PDF</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload any PDF to add watermarks, page numbers, or password encryption.
            </div>
          )}
        </section>
      )}

      {/* TOOL 4: PDF TO IMAGES & IMPORT */}
      {activeTool === 'pdf2img' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                PDF to High-Res JPG, Bulk .ZIP &amp; Scanner Import
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Render up to 60 PDF pages into crisp JPGs, export all as a single .ZIP, or open them inside ScanDesk Studio.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                {(
                  [
                    { scale: 1.5, label: '1.5x' },
                    { scale: 2.2, label: '2.2x HD' },
                    { scale: 3.0, label: '3x Print' },
                  ] as const
                ).map((s) => (
                  <button
                    key={s.scale}
                    type="button"
                    onClick={() => setPdf2ImgScale(s.scale)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer ${
                      pdf2ImgScale === s.scale
                        ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>

              {renderedPages.length > 0 && (
                <>
                  <button
                    type="button"
                    disabled={zippingImages}
                    onClick={async () => {
                      setZippingImages(true);
                      try {
                        const zipBlob = await exportRenderedImagesAsZip(
                          renderedPages,
                          pdfImagesTitle || 'pdf_pages'
                        );
                        downloadBlob(
                          zipBlob,
                          `${(pdfImagesTitle || 'pdf_pages').replace(/\s+/g, '_')}.zip`
                        );
                      } finally {
                        setZippingImages(false);
                      }
                    }}
                    className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:border-teal-500 text-slate-800 dark:text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {zippingImages ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <FileArchive className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    )}
                    <span>All JPGs (.ZIP)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onImportPdfAsDocument(
                        pdfImagesTitle || 'Imported PDF',
                        renderedPages
                      )
                    }
                    className="px-4 py-2.5 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    Open in Studio
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => pdf2ImgInputRef.current?.click()}
                className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
              >
                <FilePlus2 className="w-4 h-4" />
                <span>Upload PDF</span>
              </button>
            </div>
            <input
              ref={pdf2ImgInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleRenderPdfToImages(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {renderError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {renderError}
            </div>
          )}

          {renderingPdf ? (
            <div className="py-14 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-teal-500" />
              <span>Rendering HD PDF pages...</span>
            </div>
          ) : renderedPages.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
              {renderedPages.map((pg) => (
                <div
                  key={pg.pageNumber}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 overflow-hidden flex flex-col"
                >
                  <img
                    src={pg.dataUrl}
                    alt={`Page ${pg.pageNumber}`}
                    referrerPolicy="no-referrer"
                    className="w-full aspect-[3/4] object-cover"
                  />
                  <div className="p-2.5 flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-700 dark:text-slate-300 tabular-nums">
                      Page {pg.pageNumber}
                    </span>
                    <button
                      type="button"
                      onClick={async () => {
                        const res = await fetch(pg.dataUrl);
                        const blob = await res.blob();
                        downloadBlob(
                          blob,
                          `${pdfImagesTitle || 'page'}_${pg.pageNumber}.jpg`
                        );
                      }}
                      className="text-teal-700 dark:text-teal-400 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>JPG</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload any PDF file to preview and export its pages as HD JPG images or a single .ZIP archive.
            </div>
          )}
        </section>
      )}

      {/* TOOL: INSTANT OFFLINE PDF TEXT EXTRACTOR */}
      {activeTool === 'pdf2text' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Instant PDF to Text &amp; Word (.DOC)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Extract selectable text from up to 80 pages of any digital PDF offline in milliseconds — ready for Word or Copy.
              </p>
            </div>
            <button
              type="button"
              onClick={() => pdfTextInputRef.current?.click()}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              <FilePlus2 className="w-4 h-4" />
              <span>Choose PDF File</span>
            </button>
            <input
              ref={pdfTextInputRef}
              type="file"
              accept="application/pdf"
              className="hidden"
              onChange={(e) => {
                handleExtractPdfText(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </div>

          {extractError && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
              {extractError}
            </div>
          )}

          {extractingText ? (
            <div className="py-14 flex items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <Loader2 className="w-5 h-5 animate-spin text-teal-500" />
              <span>Extracting PDF text layers...</span>
            </div>
          ) : pdfTextResult ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                  <strong className="text-slate-900 dark:text-white">
                    {pdfTextResult.title}.pdf
                  </strong>{' '}
                  · {pdfTextResult.pageCount} page{pdfTextResult.pageCount > 1 ? 's' : ''}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!pdfTextResult.text}
                    onClick={() => {
                      navigator.clipboard.writeText(pdfTextResult.text);
                      setCopiedExtracted(true);
                      setTimeout(() => setCopiedExtracted(false), 1600);
                    }}
                    className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
                  >
                    {copiedExtracted ? (
                      <Check className="w-3.5 h-3.5 text-teal-500" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{copiedExtracted ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={!pdfTextResult.text}
                    onClick={() =>
                      downloadWordDocument(pdfTextResult.title, pdfTextResult.text)
                    }
                    className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <FileText className="w-3.5 h-3.5 text-sky-400" />
                    <span>Word .DOC</span>
                  </button>
                  <button
                    type="button"
                    disabled={!pdfTextResult.text}
                    onClick={() => {
                      const blob = new Blob([pdfTextResult.text], {
                        type: 'text/plain;charset=utf-8',
                      });
                      downloadBlob(blob, `${pdfTextResult.title}.txt`);
                    }}
                    className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Export .TXT</span>
                  </button>
                </div>
              </div>

              {!pdfTextResult.hasText ? (
                <div className="p-4 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200">
                  This PDF contains scanned images without an embedded text layer. Use &quot;PDF to JPG / ZIP&quot; → &quot;Open in Studio&quot; and run AI OCR to transcribe it!
                </div>
              ) : (
                <textarea
                  value={pdfTextResult.text}
                  onChange={(e) =>
                    setPdfTextResult((prev) =>
                      prev ? { ...prev, text: e.target.value } : null
                    )
                  }
                  rows={14}
                  className="w-full p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-xs font-mono text-slate-800 dark:text-slate-200 leading-relaxed focus:outline-none focus:border-teal-500"
                />
              )}
            </div>
          ) : (
            <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
              Upload any text-based PDF to extract editable Word (.DOC) or plain text (.TXT) instantaneously.
            </div>
          )}
        </section>
      )}

      {/* TOOL: GENESIS22 EMBED CODE */}
      {activeTool === 'embed' && (
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-bold text-slate-900 dark:text-white">
                Embed in genesis22.ai.studio
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Use the <code className="font-mono text-teal-600 dark:text-teal-400">?embed=1</code> route to mount ScanDesk cleanly inside any section of genesis22.ai.studio without outer chrome.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(embedCode);
                setCopiedEmbed(true);
                setTimeout(() => setCopiedEmbed(false), 1800);
              }}
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
            >
              {copiedEmbed ? (
                <Check className="w-4 h-4" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              <span>{copiedEmbed ? 'Snippet Copied' : 'Copy Embed Code'}</span>
            </button>
          </div>

          <pre className="p-4 rounded-xl bg-slate-950 text-slate-200 border border-slate-800 text-xs font-mono overflow-x-auto leading-relaxed">
            {embedCode}
          </pre>
        </section>
      )}
    </div>
  );
};
