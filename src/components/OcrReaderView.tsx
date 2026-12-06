import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  FileSpreadsheet,
  FileText,
  ImagePlus,
  Languages,
  Layers,
  Loader2,
  ScanText,
  ShieldCheck,
  Sparkles,
  Table2,
} from 'lucide-react';
import { ScanDocument } from '../types/scanner';
import { compactImageForUpload, postApiJson } from '../utils/apiClient';
import {
  mapLanguageHintToTesseract,
  runOfflineWasmOcr,
} from '../utils/offlineOcr';
import { downloadBlob, downloadWordDocument } from '../utils/pdfEngine';

interface OcrReaderViewProps {
  documents: ScanDocument[];
}

type OcrMode = 'text' | 'table' | 'translate';
type OcrEngine = 'ai' | 'offline';

interface OcrApiResponse {
  extractedText?: string;
  translatedText?: string;
  csvData?: string;
  keyFields?: Array<{ label: string; value: string }>;
}

export const OcrReaderView: React.FC<OcrReaderViewProps> = ({ documents }) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(
    documents[0]?.id || null
  );
  const [selectedSrc, setSelectedSrc] = useState<string>(
    documents[0]?.pages[0]?.processedUrl || ''
  );
  const [selectedTitle, setSelectedTitle] = useState<string>(
    documents[0]?.title || 'Uploaded Document'
  );
  const [mode, setMode] = useState<OcrMode>('text');
  const [engine, setEngine] = useState<OcrEngine>('ai');
  const [languageHint, setLanguageHint] = useState('auto');
  const [targetLanguage, setTargetLanguage] = useState('Bengali');
  const [loading, setLoading] = useState(false);
  const [batchProgress, setBatchProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lowConfidenceNote, setLowConfidenceNote] = useState<string | null>(null);
  const [extractedText, setExtractedText] = useState('');
  const [csvData, setCsvData] = useState('');
  const [keyFields, setKeyFields] = useState<Array<{ label: string; value: string }>>([]);
  const [copied, setCopied] = useState(false);

  const selectedDoc = useMemo(
    () => documents.find((d) => d.id === selectedDocId) || null,
    [documents, selectedDocId]
  );

  const wordCount = useMemo(() => {
    const clean = extractedText.trim();
    return clean ? clean.split(/\s+/).length : 0;
  }, [extractedText]);

  const parsedCsvRows = useMemo(() => {
    if (!csvData.trim()) return [];
    return csvData
      .trim()
      .split('\n')
      .slice(0, 12)
      .map((row) => row.split(',').map((c) => c.replace(/^"|"$/g, '').trim()));
  }, [csvData]);

  const handleUploadImage = (file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setSelectedDocId(null);
      setSelectedSrc(String(reader.result));
      setSelectedTitle(file.name.replace(/\.[^.]+$/, ''));
      setExtractedText('');
      setCsvData('');
      setKeyFields([]);
      setError(null);
      setLowConfidenceNote(null);
    };
    reader.readAsDataURL(file);
  };

  const callOcrApi = async (src: string) => {
    const { dataUrl, mimeType } = await compactImageForUpload(src, 1800, 0.88);
    return postApiJson<OcrApiResponse>('/api/ocr', {
      imageBase64: dataUrl,
      mimeType,
      languageHint,
      mode,
      targetLanguage,
    });
  };

  const runOfflineSingle = async (src: string) => {
    const tessLang = mapLanguageHintToTesseract(languageHint);
    const res = await runOfflineWasmOcr(src, tessLang, (pct, status) => {
      setBatchProgress(`${status} ${pct}%`);
    });
    setExtractedText(res.text);
    setCsvData('');
    setKeyFields([
      { label: 'Privacy Engine', value: `Browser WASM (${res.lang})` },
      { label: 'Mean Confidence', value: `${res.confidence}%` },
    ]);
    if (res.isLowConfidence) {
      setLowConfidenceNote(
        `Low offline recognition confidence (${res.confidence}%). Browser WASM OCR is built for printed text; cursive English + Bengali handwriting requires AI Vision OCR (configure GEMINI_API_KEY in AI Studio Secrets).`
      );
    } else {
      setLowConfidenceNote(null);
    }
  };

  const runExtraction = async (forceOffline = false) => {
    if (!selectedSrc) return;
    setLoading(true);
    setBatchProgress(null);
    setError(null);
    setLowConfidenceNote(null);
    try {
      if (forceOffline || engine === 'offline') {
        await runOfflineSingle(selectedSrc);
        return;
      }
      const data = await callOcrApi(selectedSrc);
      if (mode === 'translate') {
        setExtractedText(data.translatedText || data.extractedText || '');
      } else {
        setExtractedText(data.extractedText || '');
      }
      setCsvData(data.csvData || '');
      setKeyFields(Array.isArray(data.keyFields) ? data.keyFields : []);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to extract text.');
    } finally {
      setBatchProgress(null);
      setLoading(false);
    }
  };

  const runBatchDocumentOcr = async () => {
    if (!selectedDoc || selectedDoc.pages.length === 0) return;
    setLoading(true);
    setError(null);
    const outputs: string[] = [];
    const csvParts: string[] = [];
    const collectedFields: Array<{ label: string; value: string }> = [];

    try {
      for (let i = 0; i < selectedDoc.pages.length; i++) {
        setBatchProgress(`Page ${i + 1} / ${selectedDoc.pages.length}`);
        if (engine === 'offline') {
          const tessLang = mapLanguageHintToTesseract(languageHint);
          const res = await runOfflineWasmOcr(selectedDoc.pages[i].processedUrl, tessLang);
          outputs.push(`--- Page ${i + 1} ---\n${res.text}`);
        } else {
          const data = await callOcrApi(selectedDoc.pages[i].processedUrl);
          const body =
            mode === 'translate'
              ? data.translatedText || data.extractedText || ''
              : data.extractedText || '';
          outputs.push(`--- Page ${i + 1} ---\n${body}`);
          if (data.csvData) csvParts.push(data.csvData);
          if (Array.isArray(data.keyFields)) {
            collectedFields.push(...data.keyFields);
          }
        }
      }
      setExtractedText(outputs.join('\n\n'));
      setCsvData(csvParts.join('\n'));
      setKeyFields(
        engine === 'offline'
          ? [{ label: 'Privacy Engine', value: 'Local Browser WASM' }]
          : collectedFields.slice(0, 8)
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch OCR failed.');
    } finally {
      setBatchProgress(null);
      setLoading(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            Pro OCR, Table &amp; Translation Studio
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Extract editable Word text, convert invoices/tables into Excel CSV, or translate multi-page scans instantly.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={languageHint}
            onChange={(e) => setLanguageHint(e.target.value)}
            aria-label="Source language"
            className="px-3 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer focus:outline-none focus:border-teal-600"
          >
            <option value="auto">Source: Auto Detect</option>
            <option value="Bengali and English">Source: বাংলা + English</option>
            <option value="English">Source: English</option>
            <option value="Bengali">Source: Bengali / বাংলা</option>
            <option value="Hindi">Source: Hindi</option>
            <option value="Arabic">Source: Arabic</option>
            <option value="Spanish">Source: Spanish</option>
          </select>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111827] hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-800 dark:text-slate-200 text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            <ImagePlus className="w-4 h-4 text-teal-600 dark:text-teal-400" />
            <span>Upload Photo</span>
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              handleUploadImage(e.target.files?.[0]);
              e.target.value = '';
            }}
          />
        </div>
      </div>

      {/* Engine & Mode Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white dark:bg-[#111622] p-3 rounded-2xl border border-slate-200 dark:border-slate-800">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-xl">
            <button
              type="button"
              onClick={() => setEngine('ai')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                engine === 'ai'
                  ? 'bg-white dark:bg-teal-600 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>AI Vision (Handwriting &amp; Tables)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setEngine('offline');
                setMode('text');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                engine === 'offline'
                  ? 'bg-white dark:bg-emerald-600 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Private Offline (0 Bytes Sent)</span>
            </button>
          </div>

          {engine === 'ai' && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-xl overflow-x-auto">
              {(
                [
                  { id: 'text', label: 'Clean Text OCR', icon: ScanText },
                  { id: 'table', label: 'Table / Receipt to CSV', icon: Table2 },
                  { id: 'translate', label: 'Translate Scan', icon: Languages },
                ] as const
              ).map((m) => {
                const Icon = m.icon;
                const active = mode === m.id;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      active
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{m.label}</span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {engine === 'ai' && mode === 'translate' && (
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-600 dark:text-slate-400">
              Translate to:
            </span>
            <select
              value={targetLanguage}
              onChange={(e) => setTargetLanguage(e.target.value)}
              aria-label="Target translation language"
              className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-white cursor-pointer focus:outline-none focus:border-teal-500"
            >
              <option value="Bengali">Bengali / বাংলা</option>
              <option value="English">English</option>
              <option value="Hindi">Hindi / हिन्दी</option>
              <option value="Arabic">Arabic / العربية</option>
              <option value="Spanish">Spanish / Español</option>
              <option value="French">French / Français</option>
            </select>
          </div>
        )}
      </div>

      {documents.length > 0 && (
        <div className="flex items-center gap-3 overflow-x-auto pb-2">
          {documents.map((doc) => {
            const thumb = doc.pages[0]?.processedUrl;
            const active = selectedDocId === doc.id;
            return (
              <button
                key={doc.id}
                type="button"
                onClick={() => {
                  if (!thumb) return;
                  setSelectedDocId(doc.id);
                  setSelectedSrc(thumb);
                  setSelectedTitle(doc.title);
                  setExtractedText(doc.pages[0]?.ocrText || '');
                  setCsvData('');
                  setKeyFields([]);
                  setError(null);
                }}
                className={`shrink-0 flex items-center gap-2.5 px-3 py-2 rounded-xl border text-left transition-colors cursor-pointer ${
                  active
                    ? 'border-teal-600 dark:border-teal-500 bg-teal-50/70 dark:bg-teal-950/40'
                    : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#111827] hover:border-slate-300 dark:hover:border-slate-700'
                }`}
              >
                <img
                  src={thumb}
                  alt={doc.title}
                  referrerPolicy="no-referrer"
                  className="w-8 h-10 rounded object-cover border border-slate-200 dark:border-slate-700"
                />
                <div className="max-w-[160px]">
                  <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                    {doc.title}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                    {doc.pages.length} page{doc.pages.length > 1 ? 's' : ''} · {doc.category}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="bg-slate-900 dark:bg-[#050811] border border-slate-800 rounded-2xl p-6 flex flex-col items-center justify-center min-h-[420px]">
          {selectedSrc ? (
            <img
              src={selectedSrc}
              alt={selectedTitle}
              referrerPolicy="no-referrer"
              className="max-h-[540px] w-auto object-contain rounded shadow-xl"
            />
          ) : (
            <p className="text-sm text-slate-400">
              Select or upload an image to run OCR.
            </p>
          )}
        </div>

        <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 flex flex-col justify-between space-y-4">
          <div className="space-y-4 flex-1 flex flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
                  {selectedTitle}
                </h2>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {wordCount} words · {extractedText.length} chars
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {selectedDoc && selectedDoc.pages.length > 1 && (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={runBatchDocumentOcr}
                    className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 text-xs font-semibold text-slate-800 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
                    <span>All {selectedDoc.pages.length} Pages</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={loading || !selectedSrc}
                  onClick={() => runExtraction(false)}
                  className="px-4 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
                >
                  {loading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{batchProgress || 'Processing...'}</span>
                    </>
                  ) : (
                    <>
                      <ScanText className="w-4 h-4" />
                      <span>
                        {engine === 'offline'
                          ? 'Run Local Offline OCR'
                          : mode === 'table'
                          ? 'Extract Table'
                          : mode === 'translate'
                          ? 'Translate Scan'
                          : 'Extract Text'}
                      </span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {error && (
              <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300 flex flex-wrap items-center justify-between gap-2">
                <span>{error}</span>
                {engine === 'ai' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEngine('offline');
                      void runExtraction(true);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold cursor-pointer shrink-0"
                  >
                    Run Private Offline OCR
                  </button>
                )}
              </div>
            )}

            {lowConfidenceNote && !error && (
              <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-xs text-amber-800 dark:text-amber-200 leading-relaxed">
                {lowConfidenceNote}
              </div>
            )}

            {keyFields.length > 0 && (
              <div className="grid grid-cols-2 gap-2">
                {keyFields.map((f, idx) => (
                  <div
                    key={idx}
                    className="p-2.5 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  >
                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                      {f.label}
                    </div>
                    <div className="text-xs font-semibold text-slate-900 dark:text-white truncate mt-0.5">
                      {f.value}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {parsedCsvRows.length > 0 && (
              <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-x-auto bg-slate-50 dark:bg-slate-900/60">
                <table className="w-full text-left text-xs">
                  <tbody>
                    {parsedCsvRows.map((row, rIdx) => (
                      <tr
                        key={rIdx}
                        className={`border-b border-slate-200 dark:border-slate-800 last:border-b-0 ${
                          rIdx === 0
                            ? 'bg-slate-100 dark:bg-slate-800 font-semibold text-slate-900 dark:text-white'
                            : 'text-slate-700 dark:text-slate-300'
                        }`}
                      >
                        {row.map((cell, cIdx) => (
                          <td key={cIdx} className="px-3 py-1.5 whitespace-nowrap">
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <textarea
              value={extractedText}
              onChange={(e) => setExtractedText(e.target.value)}
              placeholder="Choose OCR mode above and click Extract to transcribe, parse tables, or translate..."
              className="flex-1 min-h-[260px] w-full p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-slate-200 leading-relaxed font-mono focus:outline-none focus:border-teal-600"
            />
          </div>

          <div className="pt-3 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              disabled={!extractedText}
              onClick={() => {
                navigator.clipboard.writeText(extractedText);
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              }}
              className="px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer"
            >
              {copied ? (
                <Check className="w-4 h-4 text-teal-600 dark:text-teal-400" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>

            {csvData && (
              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([csvData], {
                    type: 'text/csv;charset=utf-8',
                  });
                  downloadBlob(blob, `${selectedTitle || 'table'}.csv`);
                }}
                className="px-3.5 py-2 rounded-xl bg-emerald-700 hover:bg-emerald-600 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Excel .CSV</span>
              </button>
            )}

            <button
              type="button"
              disabled={!extractedText}
              onClick={() =>
                downloadWordDocument(selectedTitle || 'ScanDesk_OCR', extractedText)
              }
              className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-4 h-4 text-sky-400" />
              <span>Word .DOC</span>
            </button>

            <button
              type="button"
              disabled={!extractedText}
              onClick={() => {
                const blob = new Blob([extractedText], {
                  type: 'text/plain;charset=utf-8',
                });
                downloadBlob(blob, `${selectedTitle || 'ocr-text'}.txt`);
              }}
              className="px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <FileText className="w-4 h-4" />
              <span>Export .TXT</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
