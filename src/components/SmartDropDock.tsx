import React, { useState } from 'react';
import {
  Check,
  Copy,
  Download,
  FileText,
  Gauge,
  GraduationCap,
  Image as ImageIcon,
  Layers,
  Loader2,
  Lock,
  PenTool,
  Sparkles,
  UserCheck,
  X,
} from 'lucide-react';
import { resizeImageForPortal } from '../utils/imageProcessing';
import {
  compressPdfToTargetSize,
  downloadBlob,
  downloadWordDocument,
  extractPdfTextOffline,
  getPdfPageCount,
} from '../utils/pdfEngine';

export interface DroppedPayload {
  kind: 'pdf' | 'images';
  name: string;
  sizeBytes: number;
  pdfBytes?: ArrayBuffer;
  pageCount?: number;
  imageFiles?: File[];
  firstImageUrl?: string;
}

interface SmartDropDockProps {
  payload: DroppedPayload;
  onClose: () => void;
  onOpenPdfInEditor: (bytes: ArrayBuffer, title: string) => Promise<void>;
  onRoutePdfToTool: (
    tool: 'compress' | 'organize' | 'fillsign' | 'protect' | 'pdf2text',
    fileInfo: { name: string; bytes: ArrayBuffer; sizeBytes: number }
  ) => void;
  onRouteImagesToScanner: (files: File[]) => void;
  onRouteToStudy?: (payload: DroppedPayload) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export const SmartDropDock: React.FC<SmartDropDockProps> = ({
  payload,
  onClose,
  onOpenPdfInEditor,
  onRoutePdfToTool,
  onRouteImagesToScanner,
  onRouteToStudy,
}) => {
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [compressResult, setCompressResult] = useState<{
    blob: Blob;
    newSize: number;
    savedPct: number;
    targetKb: number;
  } | null>(null);

  const [textResult, setTextResult] = useState<{
    text: string;
    hasText: boolean;
  } | null>(null);
  const [copiedText, setCopiedText] = useState(false);

  const [portalResult, setPortalResult] = useState<{
    dataUrl: string;
    blob: Blob;
    width: number;
    height: number;
    sizeBytes: number;
    label: string;
  } | null>(null);

  const handleQuickCompress = async (targetKb: number) => {
    if (!payload.pdfBytes) return;
    setBusyLabel(`Compressing under ${targetKb >= 1024 ? '1 MB' : `${targetKb} KB`}...`);
    setErrorMsg(null);
    setCompressResult(null);
    try {
      const res = await compressPdfToTargetSize(payload.pdfBytes, targetKb);
      const newSize = res.blob.size;
      const savedPct = Math.max(
        0,
        Math.round(((payload.sizeBytes - newSize) / Math.max(1, payload.sizeBytes)) * 100)
      );
      setCompressResult({
        blob: res.blob,
        newSize,
        savedPct,
        targetKb,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Compression failed.');
    } finally {
      setBusyLabel(null);
    }
  };

  const handleQuickExtractText = async () => {
    if (!payload.pdfBytes) return;
    setBusyLabel('Extracting offline PDF text...');
    setErrorMsg(null);
    try {
      const res = await extractPdfTextOffline(payload.pdfBytes, 80);
      setTextResult({ text: res.text, hasText: res.hasText });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Text extraction failed.');
    } finally {
      setBusyLabel(null);
    }
  };

  const handleQuickPortalResize = async (
    targetW: number,
    targetH: number,
    maxKb: number,
    label: string
  ) => {
    if (!payload.firstImageUrl) return;
    setBusyLabel(`Formatting ${targetW}×${targetH}px...`);
    setErrorMsg(null);
    try {
      const res = await resizeImageForPortal(
        payload.firstImageUrl,
        targetW,
        targetH,
        maxKb,
        targetW === targetH ? 'cover' : 'contain'
      );
      setPortalResult({ ...res, label });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Portal resize failed.');
    } finally {
      setBusyLabel(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {payload.name}
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
              {payload.kind === 'pdf'
                ? `PDF Document · ${formatBytes(payload.sizeBytes)}${
                    payload.pageCount ? ` · ${payload.pageCount} pages` : ''
                  }`
                : `${payload.imageFiles?.length || 1} Image file${
                    (payload.imageFiles?.length || 1) > 1 ? 's' : ''
                  } · ${formatBytes(payload.sizeBytes)}`}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close file router"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {errorMsg && (
            <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {busyLabel && (
            <div className="p-3 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 text-xs font-medium text-teal-800 dark:text-teal-300 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>{busyLabel}</span>
            </div>
          )}

          {payload.kind === 'pdf' && payload.pdfBytes && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={async () => {
                    setBusyLabel('Rendering pages into Studio...');
                    try {
                      await onOpenPdfInEditor(payload.pdfBytes!, payload.name);
                      onClose();
                    } finally {
                      setBusyLabel(null);
                    }
                  }}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Open in Studio
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Sign, OCR, annotate
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={() => handleQuickCompress(500)}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <Gauge className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Portal ≤ 500 KB
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Instant shrink &amp; save
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={() => handleQuickCompress(1024)}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <Gauge className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Portal ≤ 1 MB
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Assignments &amp; CV
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={handleQuickExtractText}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <FileText className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Extract Text / Word
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Offline TXT &amp; .DOC
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={() => {
                    onRoutePdfToTool('organize', {
                      name: payload.name,
                      bytes: payload.pdfBytes!,
                      sizeBytes: payload.sizeBytes,
                    });
                    onClose();
                  }}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <Layers className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Organize Pages
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Rotate, reorder, delete
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={() => {
                    onRoutePdfToTool('fillsign', {
                      name: payload.name,
                      bytes: payload.pdfBytes!,
                      sizeBytes: payload.sizeBytes,
                    });
                    onClose();
                  }}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <PenTool className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Fill &amp; Sign (Vector)
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Sign &amp; date crisp PDF
                    </div>
                  </div>
                </button>

                <button
                  type="button"
                  disabled={!!busyLabel}
                  onClick={() => {
                    onRoutePdfToTool('protect', {
                      name: payload.name,
                      bytes: payload.pdfBytes!,
                      sizeBytes: payload.sizeBytes,
                    });
                    onClose();
                  }}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                >
                  <Lock className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Lock &amp; Watermark
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Password &amp; page stamps
                    </div>
                  </div>
                </button>

                {onRouteToStudy && (
                  <button
                    type="button"
                    disabled={!!busyLabel}
                    onClick={() => {
                      onRouteToStudy(payload);
                      onClose();
                    }}
                    className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 hover:border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30 text-left flex items-center gap-3 cursor-pointer disabled:opacity-50"
                  >
                    <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-white">
                        Study Notes &amp; MCQ
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Overview &amp; revision quiz
                      </div>
                    </div>
                  </button>
                )}
              </div>

              {compressResult && (
                <div className="p-4 rounded-xl border border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/50 flex flex-wrap items-center justify-between gap-3">
                  <div className="tabular-nums">
                    <div className="text-xs font-bold text-teal-900 dark:text-teal-200">
                      {formatBytes(payload.sizeBytes)} → {formatBytes(compressResult.newSize)} (
                      {compressResult.savedPct}% smaller)
                    </div>
                    <div className="text-[11px] text-teal-700 dark:text-teal-400">
                      {compressResult.newSize <= compressResult.targetKb * 1024
                        ? 'Meets portal limit — Ready for upload'
                        : 'Minimum readable compression reached'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        compressResult.blob,
                        `${payload.name.replace(/\.pdf$/i, '')}_compressed.pdf`
                      )
                    }
                    className="px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Download PDF</span>
                  </button>
                </div>
              )}

              {textResult && (
                <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 space-y-2">
                  {textResult.hasText ? (
                    <>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                          Extracted Text Preview
                        </span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(textResult.text);
                              setCopiedText(true);
                              setTimeout(() => setCopiedText(false), 1600);
                            }}
                            className="text-xs font-semibold text-teal-600 dark:text-teal-400 flex items-center gap-1 cursor-pointer"
                          >
                            {copiedText ? (
                              <Check className="w-3.5 h-3.5" />
                            ) : (
                              <Copy className="w-3.5 h-3.5" />
                            )}
                            <span>{copiedText ? 'Copied' : 'Copy'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              downloadWordDocument(
                                payload.name.replace(/\.pdf$/i, ''),
                                textResult.text
                              )
                            }
                            className="text-xs font-semibold text-slate-700 dark:text-slate-200 hover:underline cursor-pointer"
                          >
                            Save .DOC
                          </button>
                        </div>
                      </div>
                      <pre className="text-[11px] font-mono text-slate-700 dark:text-slate-300 max-h-36 overflow-y-auto whitespace-pre-wrap">
                        {textResult.text.slice(0, 1200)}
                      </pre>
                    </>
                  ) : (
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      This looks like a scanned image PDF — choose{' '}
                      <strong>Open in Studio</strong> to run Bengali/English AI OCR.
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {payload.kind === 'images' && payload.imageFiles && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    onRouteImagesToScanner(payload.imageFiles!);
                    onClose();
                  }}
                  className="p-3 rounded-xl border border-teal-500 bg-teal-50/70 dark:bg-teal-950/40 text-left flex items-center gap-3 cursor-pointer sm:col-span-2"
                >
                  <ImageIcon className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                  <div>
                    <div className="text-xs font-bold text-slate-900 dark:text-white">
                      Scan, Perspective-Crop &amp; Enhance
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      Auto edge detection · Filters · Searchable PDF
                    </div>
                  </div>
                </button>

                {onRouteToStudy && (
                  <button
                    type="button"
                    onClick={() => {
                      onRouteToStudy(payload);
                      onClose();
                    }}
                    className="p-3 rounded-xl border border-indigo-200 dark:border-indigo-800 hover:border-indigo-500 bg-indigo-50/70 dark:bg-indigo-950/30 text-left flex items-center gap-3 cursor-pointer sm:col-span-2"
                  >
                    <GraduationCap className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                    <div>
                      <div className="text-xs font-bold text-slate-900 dark:text-white">
                        Generate Study Notes, Overview &amp; MCQ Quiz
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Structured summary · Flashcards · Practice MCQs
                      </div>
                    </div>
                  </button>
                )}

                {payload.firstImageUrl && (
                  <>
                    <button
                      type="button"
                      disabled={!!busyLabel}
                      onClick={() =>
                        handleQuickPortalResize(300, 300, 100, 'Govt Job Photo (300×300)')
                      }
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer"
                    >
                      <UserCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          Portal 300×300px
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Photo strictly ≤ 100 KB
                        </div>
                      </div>
                    </button>

                    <button
                      type="button"
                      disabled={!!busyLabel}
                      onClick={() =>
                        handleQuickPortalResize(300, 80, 60, 'Portal Signature (300×80)')
                      }
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 text-left flex items-center gap-3 cursor-pointer"
                    >
                      <UserCheck className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-white">
                          Portal 300×80px
                        </div>
                        <div className="text-[11px] text-slate-500">
                          Signature strictly ≤ 60 KB
                        </div>
                      </div>
                    </button>
                  </>
                )}
              </div>

              {portalResult && (
                <div className="p-4 rounded-xl border border-teal-300 dark:border-teal-800 bg-teal-50 dark:bg-teal-950/50 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <img
                      src={portalResult.dataUrl}
                      alt={portalResult.label}
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-lg object-contain bg-white border border-slate-200 shrink-0"
                    />
                    <div className="min-w-0 tabular-nums">
                      <div className="text-xs font-bold text-teal-900 dark:text-teal-200 truncate">
                        {portalResult.width}×{portalResult.height}px ·{' '}
                        {formatBytes(portalResult.sizeBytes)}
                      </div>
                      <div className="text-[11px] text-teal-700 dark:text-teal-400 truncate">
                        {portalResult.label} ready
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        portalResult.blob,
                        `portal_${portalResult.width}x${portalResult.height}.jpg`
                      )
                    }
                    className="px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 shrink-0 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Save JPG</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export async function inspectDroppedFiles(files: FileList | File[]): Promise<DroppedPayload | null> {
  const arr = Array.from(files);
  if (arr.length === 0) return null;

  const pdf = arr.find((f) => f.name.toLowerCase().endsWith('.pdf') || f.type === 'application/pdf');
  if (pdf) {
    const bytes = await pdf.arrayBuffer();
    let pageCount = 0;
    try {
      pageCount = await getPdfPageCount(bytes);
    } catch {
      pageCount = 0;
    }
    return {
      kind: 'pdf',
      name: pdf.name,
      sizeBytes: pdf.size,
      pdfBytes: bytes,
      pageCount,
    };
  }

  const imgs = arr.filter((f) => f.type.startsWith('image/'));
  if (imgs.length > 0) {
    const firstImageUrl = await new Promise<string>((resolve) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result));
      r.readAsDataURL(imgs[0]);
    });
    const totalBytes = imgs.reduce((acc, f) => acc + f.size, 0);
    return {
      kind: 'images',
      name: imgs.length === 1 ? imgs[0].name : `${imgs.length} Selected Images`,
      sizeBytes: totalBytes,
      imageFiles: imgs,
      firstImageUrl,
    };
  }

  return null;
}
