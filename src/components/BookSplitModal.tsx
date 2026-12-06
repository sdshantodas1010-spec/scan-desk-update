import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  BookOpen,
  Check,
  Columns,
  Loader2,
  Maximize2,
  Plus,
  RotateCcw,
  Rows,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { ScanFilter } from '../types/scanner';
import {
  autoDetectBookSplitDefaults,
  BookSplitConfig,
  splitBookSpread,
} from '../utils/imageProcessing';

export interface SplitBookPageOutput {
  croppedUrl: string;
  processedUrl: string;
  width: number;
  height: number;
  filter: ScanFilter;
}

interface BookSplitModalProps {
  spreadImages: string[];
  initialFilter?: ScanFilter;
  confirmLabel?: string;
  onCancel: () => void;
  onConfirm: (pages: SplitBookPageOutput[], titleSuggestion: string) => void;
}

type DragTarget = 'split' | 'left' | 'right' | 'top' | 'bottom' | null;

const FILTER_OPTIONS: Array<{ id: ScanFilter; label: string }> = [
  { id: 'magic', label: 'Super Magic' },
  { id: 'deshadow', label: 'De-Shadow' },
  { id: 'bw', label: 'Crisp B&W' },
  { id: 'clear', label: 'Clear Color' },
  { id: 'original', label: 'Original' },
];

export const BookSplitModal: React.FC<BookSplitModalProps> = ({
  spreadImages,
  initialFilter = 'magic',
  confirmLabel,
  onCancel,
  onConfirm,
}) => {
  const [queue, setQueue] = useState<string[]>(spreadImages);
  const [currentIdx, setCurrentIdx] = useState(0);
  const [collectedPages, setCollectedPages] = useState<SplitBookPageOutput[]>([]);

  const [axis, setAxis] = useState<'vertical' | 'horizontal'>('vertical');
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [trimBounds, setTrimBounds] = useState({
    left: 0,
    top: 0,
    right: 1,
    bottom: 1,
  });
  const [gutterGapPct, setGutterGapPct] = useState(0.004);
  const [flattenShadow, setFlattenShadow] = useState(true);
  const [dewarpStrength, setDewarpStrength] = useState(0.25);
  const [pageOrder, setPageOrder] = useState<'ltr' | 'rtl'>('ltr');
  const [filter, setFilter] = useState<ScanFilter>(
    initialFilter === 'original' ? 'magic' : initialFilter
  );

  const [previewHalves, setPreviewHalves] = useState<
    Array<{ processedUrl: string; width: number; height: number }>
  >([]);
  const [isUpdatingPreview, setIsUpdatingPreview] = useState(false);
  const [isFinalizing, setIsFinalizing] = useState(false);
  const [dragTarget, setDragTarget] = useState<DragTarget>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const addFileRef = useRef<HTMLInputElement>(null);
  const activeSpread = queue[currentIdx];

  // Auto-detect sensible defaults whenever spread changes
  useEffect(() => {
    if (!activeSpread) return;
    let cancelled = false;
    autoDetectBookSplitDefaults(activeSpread).then((defaults) => {
      if (cancelled) return;
      setAxis(defaults.axis);
      setSplitRatio(defaults.splitRatio);
      setTrimBounds(defaults.trimBounds);
    });
    return () => {
      cancelled = true;
    };
  }, [activeSpread]);

  // Debounced live preview of the 2 extracted pages
  useEffect(() => {
    if (!activeSpread) return;
    let cancelled = false;
    setIsUpdatingPreview(true);
    const timer = setTimeout(async () => {
      try {
        const cfg: BookSplitConfig = {
          axis,
          splitRatio,
          trimBounds,
          gutterGapPct,
          flattenShadow,
          dewarpStrength,
          pageOrder,
          filter,
          previewMaxDim: 760,
        };
        const res = await splitBookSpread(activeSpread, cfg);
        if (!cancelled) {
          setPreviewHalves(
            res.map((r) => ({
              processedUrl: r.processedUrl,
              width: r.width,
              height: r.height,
            }))
          );
        }
      } catch {
        if (!cancelled) setPreviewHalves([]);
      } finally {
        if (!cancelled) setIsUpdatingPreview(false);
      }
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeSpread,
    axis,
    splitRatio,
    trimBounds,
    gutterGapPct,
    flattenShadow,
    dewarpStrength,
    pageOrder,
    filter,
  ]);

  const handlePointerMove = (clientX: number, clientY: number) => {
    if (!dragTarget || !stageRef.current) return;
    const rect = stageRef.current.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));

    if (dragTarget === 'left') {
      setTrimBounds((t) => ({ ...t, left: Math.min(nx, t.right - 0.25) }));
    } else if (dragTarget === 'right') {
      setTrimBounds((t) => ({ ...t, right: Math.max(nx, t.left + 0.25) }));
    } else if (dragTarget === 'top') {
      setTrimBounds((t) => ({ ...t, top: Math.min(ny, t.bottom - 0.25) }));
    } else if (dragTarget === 'bottom') {
      setTrimBounds((t) => ({ ...t, bottom: Math.max(ny, t.top + 0.25) }));
    } else if (dragTarget === 'split') {
      if (axis === 'vertical') {
        const rel =
          (nx - trimBounds.left) / Math.max(0.1, trimBounds.right - trimBounds.left);
        setSplitRatio(Math.max(0.18, Math.min(0.82, rel)));
      } else {
        const rel =
          (ny - trimBounds.top) / Math.max(0.1, trimBounds.bottom - trimBounds.top);
        setSplitRatio(Math.max(0.18, Math.min(0.82, rel)));
      }
    }
  };

  useEffect(() => {
    if (!dragTarget) return;
    const onMouseMove = (e: MouseEvent) => handlePointerMove(e.clientX, e.clientY);
    const onTouchMove = (e: TouchEvent) => {
      if (e.touches[0]) handlePointerMove(e.touches[0].clientX, e.touches[0].clientY);
    };
    const onEnd = () => setDragTarget(null);
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('touchmove', onTouchMove);
    window.addEventListener('mouseup', onEnd);
    window.addEventListener('touchend', onEnd);
    return () => {
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('mouseup', onEnd);
      window.removeEventListener('touchend', onEnd);
    };
  });

  const handleResetFullFrame = () => {
    setTrimBounds({ left: 0, top: 0, right: 1, bottom: 1 });
    setSplitRatio(0.5);
    setGutterGapPct(0);
  };

  const handleReDetect = async () => {
    if (!activeSpread) return;
    const d = await autoDetectBookSplitDefaults(activeSpread);
    setAxis(d.axis);
    setSplitRatio(d.splitRatio);
    setTrimBounds(d.trimBounds);
    setGutterGapPct(0.004);
  };

  const handleAddSpreads = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const imgs = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (imgs.length === 0) return;
    Promise.all(
      imgs.map(
        (file) =>
          new Promise<string | null>((resolve) => {
            const r = new FileReader();
            r.onload = () => resolve(typeof r.result === 'string' ? r.result : null);
            r.onerror = () => resolve(null);
            r.readAsDataURL(file);
          })
      )
    ).then((urls) => {
      const valid = urls.filter((u): u is string => Boolean(u));
      if (valid.length > 0) setQueue((q) => [...q, ...valid]);
    });
  };

  const handleCommitCurrentSpread = async (finishAllRemaining = false) => {
    if (!activeSpread) return;
    setIsFinalizing(true);
    try {
      const cfg: BookSplitConfig = {
        axis,
        splitRatio,
        trimBounds,
        gutterGapPct,
        flattenShadow,
        dewarpStrength,
        pageOrder,
        filter,
      };
      const firstBatch = await splitBookSpread(activeSpread, cfg);
      const nextCollected: SplitBookPageOutput[] = [
        ...collectedPages,
        ...firstBatch.map((h) => ({ ...h, filter })),
      ];

      if (finishAllRemaining && currentIdx < queue.length - 1) {
        for (let i = currentIdx + 1; i < queue.length; i++) {
          const def = await autoDetectBookSplitDefaults(queue[i]);
          const halves = await splitBookSpread(queue[i], {
            ...cfg,
            axis: def.axis,
            splitRatio: def.splitRatio,
            trimBounds: def.trimBounds,
          });
          halves.forEach((h) => nextCollected.push({ ...h, filter }));
        }
        onConfirm(nextCollected, `Book Scan (${nextCollected.length} pages)`);
        return;
      }

      if (currentIdx < queue.length - 1) {
        setCollectedPages(nextCollected);
        setCurrentIdx((idx) => idx + 1);
      } else {
        onConfirm(nextCollected, `Book Scan (${nextCollected.length} pages)`);
      }
    } finally {
      setIsFinalizing(false);
    }
  };

  const splitLinePosPct =
    axis === 'vertical'
      ? (trimBounds.left + splitRatio * (trimBounds.right - trimBounds.left)) * 100
      : (trimBounds.top + splitRatio * (trimBounds.bottom - trimBounds.top)) * 100;

  return (
    <div className="fixed inset-0 z-50 bg-[#050811]/95 flex flex-col">
      {/* Top Bar */}
      <div className="h-14 px-4 sm:px-6 border-b border-slate-800 flex items-center justify-between text-white shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onCancel}
            className="w-8 h-8 rounded-lg bg-slate-800 hover:bg-slate-700 flex items-center justify-center cursor-pointer shrink-0"
            aria-label="Cancel book split"
          >
            <X className="w-4 h-4" />
          </button>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold flex items-center gap-2 truncate">
              <BookOpen className="w-4 h-4 text-teal-400 shrink-0" />
              <span>Book 2-Page Spread Splitter</span>
              {queue.length > 1 && (
                <span className="text-[11px] px-2 py-0.5 rounded bg-slate-800 text-teal-300 tabular-nums whitespace-nowrap">
                  Spread {currentIdx + 1} / {queue.length}
                </span>
              )}
            </h2>
            <p className="text-[11px] text-slate-400 truncate">
              Drag the center split line or outer frame borders, then verify both pages before splitting.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <input
            ref={addFileRef}
            type="file"
            accept="image/*"
            multiple
            className="hidden"
            onChange={(e) => {
              handleAddSpreads(e.target.files);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => addFileRef.current?.click()}
            className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap"
          >
            <Plus className="w-3.5 h-3.5" /> Add Spreads
          </button>
          {queue.length > 1 && currentIdx < queue.length - 1 && (
            <button
              type="button"
              disabled={isFinalizing}
              onClick={() => handleCommitCurrentSpread(true)}
              className="hidden md:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-medium text-teal-300 cursor-pointer whitespace-nowrap disabled:opacity-50"
            >
              Split All Remaining
            </button>
          )}
          <button
            type="button"
            disabled={isFinalizing || !activeSpread}
            onClick={() => handleCommitCurrentSpread(false)}
            className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-500 text-xs font-semibold text-white cursor-pointer whitespace-nowrap disabled:opacity-50"
          >
            {isFinalizing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Check className="w-3.5 h-3.5" />
            )}
            <span>
              {isFinalizing
                ? 'Splitting...'
                : currentIdx < queue.length - 1
                ? 'Split & Next Spread'
                : confirmLabel || 'Split Into 2 Pages'}
            </span>
          </button>
        </div>
      </div>

      {/* Main Workspace */}
      <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-12 overflow-hidden">
        {/* Left/Center Interactive Spread Canvas */}
        <div className="lg:col-span-7 bg-[#090d16] flex flex-col items-center justify-center p-4 sm:p-6 overflow-hidden relative">
          <div className="flex items-center gap-2 mb-3 flex-wrap justify-center">
            <button
              type="button"
              onClick={handleResetFullFrame}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Maximize2 className="w-3 h-3 text-teal-400" />
              Full Frame (No Cut)
            </button>
            <button
              type="button"
              onClick={handleReDetect}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] font-medium text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <Wand2 className="w-3 h-3 text-teal-400" />
              Auto Detect Spine
            </button>
            <span className="text-[11px] text-slate-400 tabular-nums px-2">
              Split at {Math.round(splitRatio * 100)}%
            </span>
          </div>

          {activeSpread && (
            <div
              ref={stageRef}
              className="relative max-w-full max-h-[62vh] lg:max-h-[70vh] select-none touch-none border border-slate-700 rounded-lg overflow-hidden shadow-2xl"
            >
              <img
                src={activeSpread}
                alt="Book spread"
                className="block max-w-full max-h-[62vh] lg:max-h-[70vh] object-contain pointer-events-none"
                referrerPolicy="no-referrer"
              />

              {/* Darkened outer cropped-out regions */}
              <div
                className="absolute bg-black/55 pointer-events-none"
                style={{ left: 0, top: 0, right: 0, height: `${trimBounds.top * 100}%` }}
              />
              <div
                className="absolute bg-black/55 pointer-events-none"
                style={{
                  left: 0,
                  bottom: 0,
                  right: 0,
                  height: `${(1 - trimBounds.bottom) * 100}%`,
                }}
              />
              <div
                className="absolute bg-black/55 pointer-events-none"
                style={{
                  left: 0,
                  top: `${trimBounds.top * 100}%`,
                  width: `${trimBounds.left * 100}%`,
                  height: `${(trimBounds.bottom - trimBounds.top) * 100}%`,
                }}
              />
              <div
                className="absolute bg-black/55 pointer-events-none"
                style={{
                  right: 0,
                  top: `${trimBounds.top * 100}%`,
                  width: `${(1 - trimBounds.right) * 100}%`,
                  height: `${(trimBounds.bottom - trimBounds.top) * 100}%`,
                }}
              />

              {/* Active Trim Frame */}
              <div
                className="absolute border-2 border-teal-400/90 pointer-events-none"
                style={{
                  left: `${trimBounds.left * 100}%`,
                  top: `${trimBounds.top * 100}%`,
                  width: `${(trimBounds.right - trimBounds.left) * 100}%`,
                  height: `${(trimBounds.bottom - trimBounds.top) * 100}%`,
                }}
              />

              {/* 4 Outer Edge Trim Handles */}
              <div
                onMouseDown={() => setDragTarget('left')}
                onTouchStart={() => setDragTarget('left')}
                className="absolute w-3.5 h-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-teal-500 shadow cursor-ew-resize z-20"
                style={{
                  left: `${trimBounds.left * 100}%`,
                  top: `${((trimBounds.top + trimBounds.bottom) / 2) * 100}%`,
                }}
                title="Drag left crop edge"
              />
              <div
                onMouseDown={() => setDragTarget('right')}
                onTouchStart={() => setDragTarget('right')}
                className="absolute w-3.5 h-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-teal-500 shadow cursor-ew-resize z-20"
                style={{
                  left: `${trimBounds.right * 100}%`,
                  top: `${((trimBounds.top + trimBounds.bottom) / 2) * 100}%`,
                }}
                title="Drag right crop edge"
              />
              <div
                onMouseDown={() => setDragTarget('top')}
                onTouchStart={() => setDragTarget('top')}
                className="absolute w-10 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-teal-500 shadow cursor-ns-resize z-20"
                style={{
                  left: `${((trimBounds.left + trimBounds.right) / 2) * 100}%`,
                  top: `${trimBounds.top * 100}%`,
                }}
                title="Drag top crop edge"
              />
              <div
                onMouseDown={() => setDragTarget('bottom')}
                onTouchStart={() => setDragTarget('bottom')}
                className="absolute w-10 h-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white border-2 border-teal-500 shadow cursor-ns-resize z-20"
                style={{
                  left: `${((trimBounds.left + trimBounds.right) / 2) * 100}%`,
                  top: `${trimBounds.bottom * 100}%`,
                }}
                title="Drag bottom crop edge"
              />

              {/* Center Spine Split Line + Handle */}
              {axis === 'vertical' ? (
                <div
                  onMouseDown={() => setDragTarget('split')}
                  onTouchStart={() => setDragTarget('split')}
                  className="absolute z-30 -translate-x-1/2 w-6 cursor-ew-resize flex items-center justify-center group"
                  style={{
                    left: `${splitLinePosPct}%`,
                    top: `${trimBounds.top * 100}%`,
                    height: `${(trimBounds.bottom - trimBounds.top) * 100}%`,
                  }}
                >
                  <div className="w-0.5 h-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]" />
                  <div className="absolute w-7 h-7 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center shadow-lg border-2 border-white group-hover:scale-110 transition-transform">
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </div>
                </div>
              ) : (
                <div
                  onMouseDown={() => setDragTarget('split')}
                  onTouchStart={() => setDragTarget('split')}
                  className="absolute z-30 -translate-y-1/2 h-6 cursor-ns-resize flex items-center justify-center group"
                  style={{
                    top: `${splitLinePosPct}%`,
                    left: `${trimBounds.left * 100}%`,
                    width: `${(trimBounds.right - trimBounds.left) * 100}%`,
                  }}
                >
                  <div className="h-0.5 w-full bg-amber-400 shadow-[0_0_8px_rgba(251,191,36,0.85)]" />
                  <div className="absolute w-7 h-7 rounded-full bg-amber-400 text-slate-950 flex items-center justify-center shadow-lg border-2 border-white group-hover:scale-110 transition-transform rotate-90">
                    <ArrowLeftRight className="w-3.5 h-3.5" />
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Controls & Live Side-by-Side Preview */}
        <div className="lg:col-span-5 bg-[#0c111b] border-t lg:border-t-0 lg:border-l border-slate-800 p-4 sm:p-5 overflow-y-auto space-y-5 text-slate-100">
          {/* Live Result Preview */}
          <div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                Live Extracted Pages Preview
              </span>
              {isUpdatingPreview && (
                <span className="text-[11px] text-teal-400 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> Updating
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              {[0, 1].map((idx) => {
                const half = previewHalves[idx];
                return (
                  <div
                    key={idx}
                    className="rounded-xl border border-slate-800 bg-slate-950/70 p-2 flex flex-col gap-1.5"
                  >
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span className="font-semibold text-slate-200">
                        Page {idx + 1}
                      </span>
                      {half && (
                        <span className="tabular-nums text-[10px]">
                          {half.width}×{half.height}
                        </span>
                      )}
                    </div>
                    <div className="aspect-[3/4] rounded-lg bg-slate-900 overflow-hidden flex items-center justify-center">
                      {half ? (
                        <img
                          src={half.processedUrl}
                          alt={`Split page ${idx + 1}`}
                          className="w-full h-full object-contain"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <Loader2 className="w-5 h-5 text-slate-600 animate-spin" />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Layout & Split Controls */}
          <div className="space-y-3 pt-3 border-t border-slate-800">
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setAxis('vertical')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                  axis === 'vertical'
                    ? 'border-teal-500 bg-teal-500/15 text-teal-300'
                    : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                }`}
              >
                <Columns className="w-3.5 h-3.5" /> Left + Right
              </button>
              <button
                type="button"
                onClick={() => setAxis('horizontal')}
                className={`flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border text-xs font-semibold cursor-pointer whitespace-nowrap ${
                  axis === 'horizontal'
                    ? 'border-teal-500 bg-teal-500/15 text-teal-300'
                    : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                }`}
              >
                <Rows className="w-3.5 h-3.5" /> Top + Bottom
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-slate-300">Spine Position</span>
                <span className="font-mono text-teal-300 tabular-nums">
                  {Math.round(splitRatio * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={20}
                max={80}
                value={Math.round(splitRatio * 100)}
                onChange={(e) => setSplitRatio(Number(e.target.value) / 100)}
                className="w-full accent-teal-500 cursor-pointer"
              />
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1">
                <span className="text-slate-300">Center Gutter Trim</span>
                <span className="font-mono text-slate-400 tabular-nums">
                  {(gutterGapPct * 100).toFixed(1)}%
                </span>
              </div>
              <input
                type="range"
                min={0}
                max={30}
                step={2}
                value={Math.round(gutterGapPct * 1000)}
                onChange={(e) => setGutterGapPct(Number(e.target.value) / 1000)}
                className="w-full accent-teal-500 cursor-pointer"
              />
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setFlattenShadow((v) => !v)}
                className={`py-2 px-2.5 rounded-lg border text-xs font-medium cursor-pointer whitespace-nowrap ${
                  flattenShadow
                    ? 'border-teal-500/60 bg-teal-500/10 text-teal-300'
                    : 'border-slate-800 bg-slate-900 text-slate-400'
                }`}
              >
                Flatten Spine Shadow: {flattenShadow ? 'On' : 'Off'}
              </button>
              <button
                type="button"
                onClick={() => setPageOrder((o) => (o === 'ltr' ? 'rtl' : 'ltr'))}
                className="py-2 px-2.5 rounded-lg border border-slate-800 bg-slate-900 hover:border-slate-700 text-xs font-medium text-slate-200 cursor-pointer whitespace-nowrap flex items-center justify-center gap-1.5"
              >
                <RotateCcw className="w-3.5 h-3.5 text-slate-400" />
                Order: {pageOrder === 'ltr' ? '1 -> 2' : '2 -> 1'}
              </button>
            </div>

            <div>
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-slate-300">Book Curve Dewarp</span>
                <span className="text-[11px] text-slate-400">
                  {dewarpStrength === 0
                    ? 'Off'
                    : dewarpStrength <= 0.3
                    ? 'Gentle'
                    : 'Medium'}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: 'Off', val: 0 },
                  { label: 'Gentle', val: 0.25 },
                  { label: 'Medium', val: 0.55 },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => setDewarpStrength(opt.val)}
                    className={`py-1.5 rounded-lg border text-xs font-medium cursor-pointer ${
                      Math.abs(dewarpStrength - opt.val) < 0.05
                        ? 'border-teal-500 bg-teal-500/15 text-teal-300'
                        : 'border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-700'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center gap-1.5 text-xs text-slate-300 mb-1.5">
                <Sparkles className="w-3.5 h-3.5 text-teal-400" />
                <span>Output Page Filter</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {FILTER_OPTIONS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setFilter(f.id)}
                    className={`px-2.5 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                      filter === f.id
                        ? 'border-teal-500 bg-teal-500/15 text-teal-300'
                        : 'border-slate-800 bg-slate-900 text-slate-300 hover:border-slate-700'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
