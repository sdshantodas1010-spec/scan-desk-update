import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  FileDown,
  Loader2,
  ScanText,
} from 'lucide-react';
import { ScanDocument } from '../types/scanner';
import { fetchSharedLink, SharedSnapshot } from '../utils/cloudVault';
import { DEFAULT_WATERMARK } from '../utils/imageProcessing';
import { downloadBlob, exportDocumentToPdf } from '../utils/pdfEngine';

interface SharedDocumentViewProps {
  shareId: string;
  onExitShare: () => void;
}

export const SharedDocumentView: React.FC<SharedDocumentViewProps> = ({
  shareId,
  onExitShare,
}) => {
  const [snapshot, setSnapshot] = useState<SharedSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeIdx, setActiveIdx] = useState(0);
  const [isExporting, setIsExporting] = useState(false);

  useEffect(() => {
    let active = true;
    setLoading(true);
    fetchSharedLink(shareId)
      .then((res) => {
        if (!active) return;
        if (!res) {
          setError('This shared document link is invalid or has expired.');
        } else {
          setSnapshot(res);
        }
      })
      .catch(() => {
        if (!active) return;
        setError('This shared link has expired or is no longer available.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [shareId]);

  const handleDownloadPdf = async () => {
    if (!snapshot) return;
    setIsExporting(true);
    try {
      const virtualDoc: ScanDocument = {
        id: snapshot.shareId,
        title: snapshot.title,
        category: snapshot.category,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        pages: snapshot.pages.map((p, idx) => ({
          id: p.pageId || `p-${idx}`,
          originalUrl: p.previewUrl,
          croppedUrl: p.previewUrl,
          processedUrl: p.previewUrl,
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
          watermark: { ...DEFAULT_WATERMARK },
          ocrText: p.ocrText,
          width: p.width,
          height: p.height,
        })),
      };
      const blob = await exportDocumentToPdf(virtualDoc, {
        pageSize: 'a4',
        quality: 'high',
        marginMm: 8,
        searchablePdf: true,
      });
      const safe = snapshot.title.replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '_');
      downloadBlob(blob, `${safe || 'shared-document'}.pdf`);
    } finally {
      setIsExporting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#070b13] text-slate-100 flex items-center justify-center p-6">
        <div className="flex items-center gap-3 text-sm font-medium text-slate-300">
          <Loader2 className="w-5 h-5 animate-spin text-teal-400" />
          <span>Loading shared document...</span>
        </div>
      </div>
    );
  }

  if (error || !snapshot) {
    return (
      <div className="min-h-screen bg-[#070b13] text-slate-100 flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#111827] border border-slate-800 rounded-2xl p-6 text-center space-y-4">
          <div className="w-12 h-12 rounded-2xl bg-amber-950/60 text-amber-400 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h2 className="text-lg font-bold text-white">Link Unavailable</h2>
          <p className="text-xs text-slate-400 leading-relaxed">{error}</p>
          <button
            type="button"
            onClick={onExitShare}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Open ScanDesk Studio</span>
          </button>
        </div>
      </div>
    );
  }

  const current = snapshot.pages[activeIdx] || snapshot.pages[0];

  return (
    <div className="min-h-screen bg-[#f7f8fa] dark:bg-[#070b13] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="h-14 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1120] px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onExitShare}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>ScanDesk</span>
          </button>
          <div className="min-w-0">
            <h1 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              {snapshot.title}
            </h1>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              Shared Read-Only · {snapshot.pages.length} page
              {snapshot.pages.length > 1 ? 's' : ''}
            </p>
          </div>
        </div>

        {snapshot.allowDownload && (
          <button
            type="button"
            disabled={isExporting}
            onClick={handleDownloadPdf}
            className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0 disabled:opacity-60"
          >
            {isExporting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <FileDown className="w-4 h-4" />
            )}
            <span>Download PDF</span>
          </button>
        )}
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto p-4 sm:p-6 grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-6">
        <div className="bg-slate-900 rounded-2xl border border-slate-800 p-4 sm:p-6 flex flex-col items-center justify-center gap-4">
          {current && (
            <img
              src={current.previewUrl}
              alt={`${snapshot.title} page ${activeIdx + 1}`}
              referrerPolicy="no-referrer"
              className="max-h-[72vh] w-auto object-contain rounded shadow-2xl bg-white"
            />
          )}

          {snapshot.pages.length > 1 && (
            <div className="flex items-center gap-2 overflow-x-auto max-w-full py-1">
              {snapshot.pages.map((pg, idx) => (
                <button
                  key={pg.pageId || idx}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  className={`w-12 h-16 rounded-lg overflow-hidden border-2 shrink-0 cursor-pointer ${
                    idx === activeIdx ? 'border-teal-500' : 'border-slate-700 opacity-75'
                  }`}
                >
                  <img
                    src={pg.previewUrl}
                    alt={`Page ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                </button>
              ))}
            </div>
          )}
        </div>

        <aside className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-5 space-y-4 h-fit">
          <div className="flex items-center gap-2 text-xs font-bold text-slate-900 dark:text-white">
            <ScanText className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span>Page {activeIdx + 1} OCR Transcript</span>
          </div>
          {current?.ocrText ? (
            <pre className="text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap font-mono leading-relaxed max-h-[55vh] overflow-y-auto bg-slate-50 dark:bg-[#0b1120] p-3 rounded-xl border border-slate-200 dark:border-slate-800">
              {current.ocrText}
            </pre>
          ) : (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              No OCR transcript saved for this page.
            </p>
          )}
        </aside>
      </main>
    </div>
  );
};
