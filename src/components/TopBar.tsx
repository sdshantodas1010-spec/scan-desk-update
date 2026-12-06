import React from 'react';
import {
  Camera,
  Command,
  FileText,
  GraduationCap,
  Languages,
  Layers,
  Moon,
  QrCode,
  ScanText,
  Search,
  Sun,
  Trash2,
} from 'lucide-react';
import { ActiveView, AppLanguage } from '../types/scanner';
import { t } from '../utils/i18n';

interface TopBarProps {
  activeView: ActiveView;
  language: AppLanguage;
  theme: 'dark' | 'light';
  searchQuery: string;
  trashCount: number;
  onSearchChange: (q: string) => void;
  onNavigate: (view: ActiveView) => void;
  onStartScan: () => void;
  onToggleLanguage: () => void;
  onToggleTheme: () => void;
  onOpenCommandPalette?: () => void;
}

export const TopBar: React.FC<TopBarProps> = ({
  activeView,
  language,
  theme,
  searchQuery,
  trashCount,
  onSearchChange,
  onNavigate,
  onStartScan,
  onToggleLanguage,
  onToggleTheme,
  onOpenCommandPalette,
}) => {
  const viewTitle =
    activeView === 'documents'
      ? t(language, 'navDocuments')
      : activeView === 'tools'
      ? t(language, 'navTools')
      : activeView === 'ocr'
      ? t(language, 'navOcr')
      : activeView === 'study'
      ? t(language, 'navStudy')
      : activeView === 'trash'
      ? t(language, 'navTrash')
      : t(language, 'navIdSign');

  return (
    <>
      <header className="sticky top-0 z-30 h-14 bg-[#faf9f5]/95 dark:bg-[#0c1018]/95 backdrop-blur-md border-b border-stone-200/90 dark:border-slate-800/90 px-4 sm:px-6 flex items-center justify-between gap-4">
        {/* Zone 1: Wordmark on mobile / Contextual Breadcrumb on desktop */}
        <div className="flex items-center gap-3 min-w-0 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('documents')}
            className="lg:hidden text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap cursor-pointer"
          >
            ScanDesk
          </button>

          <div className="hidden lg:flex items-center gap-2 text-xs">
            <span className="text-slate-400 dark:text-slate-500 font-medium">
              Genesis22
            </span>
            <span className="text-slate-300 dark:text-slate-700">/</span>
            <span className="font-semibold text-slate-900 dark:text-white">
              {viewTitle}
            </span>
          </div>
        </div>

        {/* Zone 2: Global Search Input */}
        <div className="flex-1 max-w-md hidden sm:block">
          {activeView === 'documents' && (
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder={t(language, 'searchPlaceholder')}
                aria-label="Search scanned documents"
                className="w-full pl-9 pr-3 py-1.5 rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-[#111622] text-slate-900 dark:text-white text-xs focus:outline-none focus:border-teal-600"
              />
            </div>
          )}
        </div>

        {/* Zone 3: Quick Command, Mobile Prefs + Primary Scan CTA */}
        <div className="flex items-center gap-2 shrink-0">
          {onOpenCommandPalette && (
            <button
              type="button"
              onClick={onOpenCommandPalette}
              className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-stone-200 dark:border-slate-800 bg-white dark:bg-[#111622] hover:border-teal-500 text-slate-600 dark:text-slate-300 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer"
              title="Open Quick Commands (Ctrl+K)"
            >
              <Command className="w-3.5 h-3.5 text-teal-600 dark:text-teal-400" />
              <span className="hidden md:inline">{t(language, 'quickCommand')}</span>
              <kbd className="text-[10px] font-mono text-slate-400 dark:text-slate-500">
                ⌘K
              </kbd>
            </button>
          )}

          <button
            type="button"
            onClick={() => onNavigate('study')}
            className={`lg:hidden p-2 rounded-lg border cursor-pointer ${
              activeView === 'study'
                ? 'border-teal-500 text-teal-600 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/50'
                : 'border-stone-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
            aria-label={t(language, 'navStudy')}
          >
            <GraduationCap className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => onNavigate('trash')}
            className={`lg:hidden p-2 rounded-lg border cursor-pointer relative ${
              activeView === 'trash'
                ? 'border-teal-500 text-teal-600 dark:text-teal-400 bg-teal-50 dark:bg-teal-950/50'
                : 'border-stone-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
            aria-label={t(language, 'navTrash')}
          >
            <Trash2 className="w-4 h-4" />
            {trashCount > 0 && (
              <span className="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-rose-600 text-white text-[9px] font-bold flex items-center justify-center tabular-nums">
                {trashCount > 9 ? '9+' : trashCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onToggleLanguage}
            className="lg:hidden p-2 rounded-lg border border-stone-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
            aria-label="Switch language"
          >
            <Languages className="w-4 h-4 text-teal-600 dark:text-teal-400" />
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            className="lg:hidden p-2 rounded-lg border border-stone-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 cursor-pointer"
            aria-label="Toggle theme"
          >
            {theme === 'dark' ? (
              <Sun className="w-4 h-4 text-amber-400" />
            ) : (
              <Moon className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={onStartScan}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-teal-600 hover:bg-teal-500 active:scale-[0.98] rounded-lg transition-all whitespace-nowrap shrink-0 cursor-pointer shadow-sm"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>{t(language, 'scanButton')}</span>
          </button>
        </div>
      </header>

      {/* Mobile & Tablet Bottom Tab Bar */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 left-0 right-0 z-40 bg-white/95 dark:bg-[#0b1120]/95 backdrop-blur-md border-t border-slate-200 dark:border-slate-800 h-16 px-2 grid grid-cols-5 items-center"
      >
        <button
          type="button"
          onClick={() => onNavigate('documents')}
          className={`flex flex-col items-center justify-center min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
            activeView === 'documents'
              ? 'text-teal-700 dark:text-teal-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <FileText className="w-5 h-5 mb-0.5" />
          <span>{t(language, 'navDocuments')}</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('tools')}
          className={`flex flex-col items-center justify-center min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
            activeView === 'tools'
              ? 'text-teal-700 dark:text-teal-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Layers className="w-5 h-5 mb-0.5" />
          <span>PDF</span>
        </button>

        <button
          type="button"
          onClick={onStartScan}
          aria-label={t(language, 'scanButton')}
          className="flex flex-col items-center justify-center -mt-4 cursor-pointer"
        >
          <span className="w-12 h-12 rounded-full bg-teal-600 text-white flex items-center justify-center shadow-md active:scale-95 transition-transform">
            <Camera className="w-5 h-5" />
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('ocr')}
          className={`flex flex-col items-center justify-center min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
            activeView === 'ocr'
              ? 'text-teal-700 dark:text-teal-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <ScanText className="w-5 h-5 mb-0.5" />
          <span>OCR</span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('id-sign')}
          className={`flex flex-col items-center justify-center min-h-[44px] text-[11px] font-medium transition-colors cursor-pointer ${
            activeView === 'id-sign'
              ? 'text-teal-700 dark:text-teal-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <QrCode className="w-5 h-5 mb-0.5" />
          <span>QR</span>
        </button>
      </nav>
    </>
  );
};
