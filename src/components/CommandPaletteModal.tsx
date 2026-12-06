import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Camera,
  CornerDownLeft,
  CreditCard,
  FileArchive,
  FileText,
  Gauge,
  GraduationCap,
  Languages,
  Layers,
  Lock,
  Moon,
  PenTool,
  QrCode,
  ScanText,
  Search,
  Sun,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { ScanDocument } from '../types/scanner';

export interface CommandItem {
  id: string;
  title: string;
  subtitle: string;
  group: 'Capture & Studio' | 'PDF & Portal Presets' | 'Documents' | 'Preferences';
  keywords: string;
  shortcut?: string;
  icon: React.ComponentType<{ className?: string }>;
  onRun: () => void;
}

interface CommandPaletteModalProps {
  documents: ScanDocument[];
  theme: 'dark' | 'light';
  onClose: () => void;
  onStartCamera: (mode: 'document' | 'book' | 'batch' | 'id-card' | 'qr') => void;
  onOpenPdfTool: (
    tool: 'merge' | 'compress' | 'organize' | 'split' | 'fillsign' | 'protect' | 'pdf2img' | 'pdf2text'
  ) => void;
  onNavigateView: (view: 'documents' | 'tools' | 'ocr' | 'study' | 'id-sign' | 'trash') => void;
  onOpenDocument: (docId: string) => void;
  onToggleTheme: () => void;
  onToggleLanguage: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  documents,
  theme,
  onClose,
  onStartCamera,
  onOpenPdfTool,
  onNavigateView,
  onOpenDocument,
  onToggleTheme,
  onToggleLanguage,
}) => {
  const [queryText, setQueryText] = useState('');
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const allCommands = useMemo<CommandItem[]>(() => {
    const core: CommandItem[] = [
      {
        id: 'scan-doc',
        title: 'Smart Auto-Snap Scan',
        subtitle: 'Live corner detection & perspective flatten',
        group: 'Capture & Studio',
        keywords: 'scan camera document photo crop snap',
        shortcut: 'S',
        icon: Camera,
        onRun: () => onStartCamera('document'),
      },
      {
        id: 'scan-book',
        title: 'Book 2-Page Spine Split',
        subtitle: 'Auto-detect book gutter & split L+R pages',
        group: 'Capture & Studio',
        keywords: 'book spread split spine two page',
        icon: BookOpen,
        onRun: () => onStartCamera('book'),
      },
      {
        id: 'scan-batch',
        title: 'Batch Multi-Page Queue',
        subtitle: 'Snap continuous lecture notes or assignments',
        group: 'Capture & Studio',
        keywords: 'batch multiple queue notes lecture',
        icon: Layers,
        onRun: () => onStartCamera('batch'),
      },
      {
        id: 'portal-resize',
        title: 'Govt Job & Portal Photo Resizer',
        subtitle: '300×300 Photo (≤100KB) · 300×80 Signature (≤60KB)',
        group: 'PDF & Portal Presets',
        keywords: 'portal job 300x300 300x80 resize photo signature nid passport',
        icon: UserCheck,
        onRun: () => onNavigateView('id-sign'),
      },
      {
        id: 'id-passport',
        title: 'ID Card & 8-Copy Passport Sheet',
        subtitle: 'Front/back A4 layout or 35×45mm cut-guide grid',
        group: 'Capture & Studio',
        keywords: 'id card passport nid driving license 8 copy sheet',
        icon: CreditCard,
        onRun: () => onNavigateView('id-sign'),
      },
      {
        id: 'pdf-compress',
        title: 'Target-Size PDF Compressor',
        subtitle: 'Shrink PDF under 500 KB, 1 MB, or 2 MB for portals',
        group: 'PDF & Portal Presets',
        keywords: 'compress shrink pdf 500kb 1mb 2mb smallpdf portal',
        icon: Gauge,
        onRun: () => onOpenPdfTool('compress'),
      },
      {
        id: 'pdf-organize',
        title: 'Visual PDF Page Organizer',
        subtitle: 'Drag, rotate, or delete pages inside any PDF',
        group: 'PDF & Portal Presets',
        keywords: 'organize reorder rotate delete pdf pages',
        icon: Layers,
        onRun: () => onOpenPdfTool('organize'),
      },
      {
        id: 'pdf-merge',
        title: 'Merge Multiple PDFs & Scans',
        subtitle: 'Combine documents into one clean PDF',
        group: 'PDF & Portal Presets',
        keywords: 'merge combine join pdf',
        icon: Layers,
        onRun: () => onOpenPdfTool('merge'),
      },
      {
        id: 'pdf-fillsign',
        title: 'Vector PDF Fill & Sign (Zero Blur)',
        subtitle: 'Stamp crisp signatures & dates without rasterizing PDF text',
        group: 'PDF & Portal Presets',
        keywords: 'sign fill pdf vector signature date stamp admit form',
        icon: PenTool,
        onRun: () => onOpenPdfTool('fillsign'),
      },
      {
        id: 'app-bundle-zip',
        title: '1-Click Job & Admission Bundle (.ZIP)',
        subtitle: 'Auto-pack 300×300 Photo + 300×80 Sign + ≤500 KB Certificates',
        group: 'PDF & Portal Presets',
        keywords: 'bundle zip job admission teletalk 300x300 300x80 500kb',
        icon: FileArchive,
        onRun: () => onNavigateView('id-sign'),
      },
      {
        id: 'pdf-protect',
        title: 'Protect & Watermark PDF',
        subtitle: 'Lock with password + diagonal stamp & page numbers',
        group: 'PDF & Portal Presets',
        keywords: 'protect lock password encrypt watermark stamp',
        icon: Lock,
        onRun: () => onOpenPdfTool('protect'),
      },
      {
        id: 'pdf-text',
        title: 'Offline PDF Text & Word Extractor',
        subtitle: 'Extract text from digital PDFs to TXT or .DOC',
        group: 'PDF & Portal Presets',
        keywords: 'extract text word doc offline pdf convert',
        icon: FileText,
        onRun: () => onOpenPdfTool('pdf2text'),
      },
      {
        id: 'ocr-ai',
        title: 'AI OCR & Private Offline Browser OCR',
        subtitle: 'Read Bengali handwriting/tables via AI or 0-byte-upload WASM',
        group: 'Capture & Studio',
        keywords: 'ocr bangla bengali text table excel csv word offline wasm private',
        icon: ScanText,
        onRun: () => onNavigateView('ocr'),
      },
      {
        id: 'study-mcq',
        title: 'Study Notes, Overview & MCQ Quiz',
        subtitle: 'Turn any PDF or photo into structured notes, flashcards & MCQs',
        group: 'Capture & Studio',
        keywords: 'study mcq quiz revision notes overview flashcards exam pdf',
        icon: GraduationCap,
        onRun: () => onNavigateView('study'),
      },
      {
        id: 'qr-studio',
        title: 'Pro QR Studio & Scanner',
        subtitle: 'Generate 1024px framed QR or decode live',
        group: 'Capture & Studio',
        keywords: 'qr code wifi vcard scanner generate',
        icon: QrCode,
        onRun: () => onNavigateView('id-sign'),
      },
      {
        id: 'esig-studio',
        title: 'E-Signature & Stamp Studio',
        subtitle: 'Draw smooth ink, type calligraphy, or clean stamp PNG',
        group: 'Capture & Studio',
        keywords: 'signature sign stamp ink png',
        icon: PenTool,
        onRun: () => onNavigateView('id-sign'),
      },
      {
        id: 'open-trash',
        title: 'Open Recycle Bin (30-Day Restore)',
        subtitle: 'Recover deleted documents or empty trash',
        group: 'Preferences',
        keywords: 'trash bin restore deleted undo',
        icon: Trash2,
        onRun: () => onNavigateView('trash'),
      },
      {
        id: 'toggle-lang',
        title: 'Switch Language (English / বাংলা)',
        subtitle: 'Toggle workspace interface language',
        group: 'Preferences',
        keywords: 'language bangla english translate',
        icon: Languages,
        onRun: onToggleLanguage,
      },
      {
        id: 'toggle-theme',
        title: theme === 'dark' ? 'Switch to Archival Paper Light' : 'Switch to Obsidian Dark',
        subtitle: 'Change studio workbench appearance',
        group: 'Preferences',
        keywords: 'theme dark light mode color',
        icon: theme === 'dark' ? Sun : Moon,
        onRun: onToggleTheme,
      },
    ];

    const docItems: CommandItem[] = documents.slice(0, 20).map((doc) => ({
      id: `doc-${doc.id}`,
      title: doc.title,
      subtitle: `${doc.category} · ${doc.pages.length} page${doc.pages.length > 1 ? 's' : ''}`,
      group: 'Documents',
      keywords: `${doc.title} ${doc.category} document open edit`,
      icon: FileText,
      onRun: () => onOpenDocument(doc.id),
    }));

    return [...core, ...docItems];
  }, [
    documents,
    theme,
    onStartCamera,
    onOpenPdfTool,
    onNavigateView,
    onOpenDocument,
    onToggleTheme,
    onToggleLanguage,
  ]);

  const filtered = useMemo(() => {
    const q = queryText.trim().toLowerCase();
    if (!q) return allCommands;
    return allCommands.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.subtitle.toLowerCase().includes(q) ||
        item.keywords.toLowerCase().includes(q)
    );
  }, [allCommands, queryText]);

  useEffect(() => {
    setActiveIdx(0);
  }, [queryText]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
      return;
    }
    if (e.key === 'Enter' && filtered[activeIdx]) {
      e.preventDefault();
      const target = filtered[activeIdx];
      onClose();
      target.onRun();
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/65 backdrop-blur-sm flex items-start justify-center pt-[12vh] px-4"
      onClick={onClose}
      onKeyDown={handleKeyDown}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-xl bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
      >
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center gap-3">
          <Search className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            value={queryText}
            onChange={(e) => setQueryText(e.target.value)}
            placeholder="Jump to tool, portal preset, or document... (e.g. 500kb, 300x300, book)"
            className="flex-1 bg-transparent text-sm text-slate-900 dark:text-white placeholder:text-slate-400 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            aria-label="Close command palette"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[55vh] overflow-y-auto p-2 space-y-1">
          {filtered.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              No matching commands or documents.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const Icon = item.icon;
              const active = idx === activeIdx;
              return (
                <button
                  key={item.id}
                  type="button"
                  onMouseEnter={() => setActiveIdx(idx)}
                  onClick={() => {
                    onClose();
                    item.onRun();
                  }}
                  className={`w-full px-3 py-2.5 rounded-xl text-left flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    active
                      ? 'bg-teal-50 dark:bg-teal-950/60 text-teal-900 dark:text-teal-200'
                      : 'text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                        active
                          ? 'bg-teal-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">{item.title}</div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                        {item.group} · {item.subtitle}
                      </div>
                    </div>
                  </div>
                  {active && (
                    <CornerDownLeft className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400 shrink-0" />
                  )}
                </button>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 bg-slate-50 dark:bg-[#0b1019] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
          <span>↑↓ Navigate · Enter Run · Esc Close</span>
          <span className="font-mono">Ctrl / Cmd + K</span>
        </div>
      </div>
    </div>
  );
};
