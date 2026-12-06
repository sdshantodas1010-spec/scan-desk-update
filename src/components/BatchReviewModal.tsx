import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Crop,
  Loader2,
  Plus,
  RotateCcw,
  RotateCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { Point, ScanFilter, ScannedPage } from '../types/scanner';
import {
  applyScanFilterAndOverlays,
  DEFAULT_WATERMARK,
  detectDocumentCorners,
  loadImage,
  perspectiveWarp,
} from '../utils/imageProcessing';
import { PerspectiveCropper } from './PerspectiveCropper';

interface BatchReviewModalProps {
  rawImages: string[];
  onCancel: () => void;
  onConfirm: (title: string, pages: ScannedPage[]) => void;
}

interface BatchItem {
  id: string;
  originalUrl: string;
  rotation: number;
  customCorners?: [Point, Point, Point, Point];
}

const BATCH_FILTERS: Array<{ id: ScanFilter; label: string }> = [
  { id: 'magic', label: 'Super Magic' },
  { id: 'bw', label: 'Crisp B&W' },
  { id: 'clear', label: 'Clear Color' },
  { id: 'deshadow', label: 'De-Shadow Pro' },
  { id: 'grayscale', label: 'Eco Gray' },
  { id: 'original', label: 'Original' },
];

export const BatchReviewModal: React.FC<BatchReviewModalProps> = ({
  rawImages,
  onCancel,
  onConfirm,
}) => {
  const [items, setItems] = useState<BatchItem[]>(() =>
    rawImages.map((url, idx) => ({
      id: `batch-${Date.now()}-${idx}`,
      originalUrl: url,
      rotation: 0,
    }))
  );
  const [title, setTitle] = useState(`Batch Scan (${rawImages.length} pages)`);
  const [selectedFilter, setSelectedFilter] = useState<ScanFilter>('magic');
  const [autoCropAll, setAutoCropAll] = useState(true);
  const [processing, setProcessing] = useState(false);
  const [progressInfo, setProgressInfo] = useState<{ done: number; total: number } | null>(
    null
  );
  const [croppingItemId, setCroppingItemId] = useState<string | null>(null);
  const [cropInitialCorners, setCropInitialCorners] = useState<
    [Point, Point, Point, Point]
  >([
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
  ]);
  const [filteredThumbs, setFilteredThumbs] = useState<Record<string, string>>({});
  const addMoreRef = useRef<HTMLInputElement | null>(null);

  // Live downscaled filter previews for batch thumbnails
  useEffect(() => {
    let cancelled = false;
    const keyFor = (id: string) => `${id}::${selectedFilter}`;

    const generatePreviews = async () => {
      for (const item of items) {
        if (cancelled) return;
        if (selectedFilter === 'original') {
          setFilteredThumbs((prev) => ({
            ...prev,
            [keyFor(item.id)]: item.originalUrl,
          }));
          continue;
        }
        try {
          const img = await loadImage(item.originalUrl);
          const w = 280;
          const h = Math.max(
            140,
            Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w)
          );
          const c = document.createElement('canvas');
          c.width = w;
          c.height = h;
          const ctx = c.getContext('2d');
          if (!ctx) continue;
          ctx.drawImage(img, 0, 0, w, h);
          const thumbRaw = c.toDataURL('image/jpeg', 0.85);
          const res = await applyScanFilterAndOverlays(thumbRaw, {
            filter: selectedFilter,
            brightness: 0,
            contrast: 0,
            sharpness: 25,
            signatures: [],
            watermark: { ...DEFAULT_WATERMARK },
          });
          if (!cancelled) {
            setFilteredThumbs((prev) => ({
              ...prev,
              [keyFor(item.id)]: res.dataUrl,
            }));
          }
        } catch {
          // Keep originalUrl fallback on thumbnail failure
        }
      }
    };

    generatePreviews();
    return () => {
      cancelled = true;
    };
  }, [items, selectedFilter]);

  const moveItem = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    const [picked] = next.splice(idx, 1);
    next.splice(target, 0, picked);
    setItems(next);
  };

  const handleAddMoreFiles = (files: FileList | null) => {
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
      if (valid.length === 0) return;
      setItems((prev) => {
        const appended = [
          ...prev,
          ...valid.map((url, i) => ({
            id: `batch-${Date.now()}-add-${i}`,
            originalUrl: url,
            rotation: 0,
          })),
        ];
        return appended;
      });
    });
  };

  const handleOpenItemCrop = async (item: BatchItem) => {
    if (item.customCorners) {
      setCropInitialCorners(item.customCorners);
      setCroppingItemId(item.id);
      return;
    }
    try {
      const img = await loadImage(item.originalUrl);
      setCropInitialCorners(detectDocumentCorners(img));
    } catch {
      setCropInitialCorners([
        { x: 0.06, y: 0.06 },
        { x: 0.94, y: 0.06 },
        { x: 0.94, y: 0.94 },
        { x: 0.06, y: 0.94 },
      ]);
    }
    setCroppingItemId(item.id);
  };

  const handleBuildBatch = async () => {
    if (items.length === 0) return;
    setProcessing(true);
    setProgressInfo({ done: 0, total: items.length });
    try {
      const pages: ScannedPage[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        let corners: [Point, Point, Point, Point];
        if (item.customCorners) {
          corners = item.customCorners;
        } else if (autoCropAll) {
          const img = await loadImage(item.originalUrl);
          corners = detectDocumentCorners(img);
        } else {
          corners = [
            { x: 0.01, y: 0.01 },
            { x: 0.99, y: 0.01 },
            { x: 0.99, y: 0.99 },
            { x: 0.01, y: 0.99 },
          ];
        }

        const warped = await perspectiveWarp(
          item.originalUrl,
          corners,
          item.rotation
        );
        const enhanced = await applyScanFilterAndOverlays(warped.dataUrl, {
          filter: selectedFilter,
          brightness: 0,
          contrast: 0,
          sharpness: 30,
          signatures: [],
          watermark: { ...DEFAULT_WATERMARK },
        });

        pages.push({
          id: `page-${Date.now()}-${i}`,
          originalUrl: item.originalUrl,
          croppedUrl: warped.dataUrl,
          processedUrl: enhanced.dataUrl,
          corners,
          rotation: item.rotation,
          filter: selectedFilter,
          brightness: 0,
          contrast: 0,
          sharpness: 30,
          signatures: [],
          brushStrokes: [],
          textAnnotations: [],
          watermark: { ...DEFAULT_WATERMARK },
          width: enhanced.width,
          height: enhanced.height,
        });

        setProgressInfo({ done: i + 1, total: items.length });
      }

      onConfirm(title.trim() || `Batch Scan (${pages.length} pages)`, pages);
    } finally {
      setProcessing(false);
      setProgressInfo(null);
    }
  };

  const croppingItem = croppingItemId
    ? items.find((i) => i.id === croppingItemId) || null
    : null;

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/85 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl w-full max-w-5xl max-h-[92vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
              <span>Batch Pipeline Review</span>
              <span className="text-xs font-mono text-teal-600 dark:text-teal-400 tabular-nums">
                ({items.length} Pages)
              </span>
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Reorder, fine-tune 4-corner crops per page, rotate, and preview bulk filters live before opening Studio.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              ref={addMoreRef}
              type="file"
              accept="image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                handleAddMoreFiles(e.target.files);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => addMoreRef.current?.click()}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-teal-500 text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 text-teal-600" />
              <span>Add Photos</span>
            </button>
            <button
              type="button"
              onClick={onCancel}
              className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              aria-label="Cancel batch"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Settings Bar */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-[#0b1120] border-b border-slate-200 dark:border-slate-800 space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Document Title
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
              />
            </div>

            <div className="flex items-end justify-between gap-3">
              <label className="flex items-center gap-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer py-2">
                <input
                  type="checkbox"
                  checked={autoCropAll}
                  onChange={(e) => setAutoCropAll(e.target.checked)}
                  className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                />
                <span>Auto-detect paper edges for pages without custom crop</span>
              </label>
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            <span className="text-xs font-semibold text-slate-600 dark:text-slate-400 shrink-0">
              Bulk Filter:
            </span>
            {BATCH_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setSelectedFilter(f.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  selectedFilter === f.id
                    ? 'bg-teal-600 text-white'
                    : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:border-teal-500'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Pages Grid */}
        <div className="flex-1 overflow-y-auto p-6 grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {items.map((item, idx) => {
            const previewSrc =
              filteredThumbs[`${item.id}::${selectedFilter}`] || item.originalUrl;
            return (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 overflow-hidden flex flex-col"
              >
                <div className="aspect-[3/4] bg-slate-950 flex items-center justify-center overflow-hidden relative group">
                  <img
                    src={previewSrc}
                    alt={`Batch page ${idx + 1}`}
                    referrerPolicy="no-referrer"
                    style={{ transform: `rotate(${item.rotation}deg)` }}
                    className="w-full h-full object-contain transition-transform"
                  />
                  <button
                    type="button"
                    onClick={() => handleOpenItemCrop(item)}
                    className={`absolute bottom-2 right-2 px-2 py-1 rounded-md text-[10px] font-semibold flex items-center gap-1 shadow cursor-pointer transition-colors ${
                      item.customCorners
                        ? 'bg-teal-600 text-white'
                        : 'bg-slate-900/85 text-slate-100 hover:bg-teal-600'
                    }`}
                  >
                    <Crop className="w-3 h-3" />
                    <span>{item.customCorners ? 'Cropped' : 'Crop'}</span>
                  </button>
                </div>

                <div className="p-2 flex items-center justify-between text-xs border-t border-slate-200 dark:border-slate-800">
                  <span className="font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
                    #{idx + 1}
                  </span>
                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveItem(idx, -1)}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                      aria-label="Move left"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === items.length - 1}
                      onClick={() => moveItem(idx, 1)}
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 disabled:opacity-30 cursor-pointer"
                      aria-label="Move right"
                    >
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setItems((prev) =>
                          prev.map((p) =>
                            p.id === item.id
                              ? { ...p, rotation: (p.rotation + 270) % 360 }
                              : p
                          )
                        )
                      }
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 cursor-pointer"
                      aria-label="Rotate left 90 degrees"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setItems((prev) =>
                          prev.map((p) =>
                            p.id === item.id
                              ? { ...p, rotation: (p.rotation + 90) % 360 }
                              : p
                          )
                        )
                      }
                      className="p-1 rounded hover:bg-slate-200 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-400 cursor-pointer"
                      aria-label="Rotate right 90 degrees"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setItems((prev) => prev.filter((p) => p.id !== item.id))
                      }
                      className="p-1 rounded hover:bg-rose-100 dark:hover:bg-rose-950/60 text-rose-500 cursor-pointer"
                      aria-label="Delete page"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 bg-slate-50 dark:bg-[#0b1120] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2.5 rounded-xl text-xs font-semibold text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={processing || items.length === 0}
            onClick={handleBuildBatch}
            className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            {processing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span className="tabular-nums">
                  {progressInfo
                    ? `Processing ${progressInfo.done} / ${progressInfo.total} Pages...`
                    : `Warping & Enhancing ${items.length} Pages...`}
                </span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>
                  <Check className="w-3.5 h-3.5 inline mr-1" />
                  Process All &amp; Open Studio
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {croppingItem && (
        <PerspectiveCropper
          imageUrl={croppingItem.originalUrl}
          initialCorners={cropInitialCorners}
          initialRotation={croppingItem.rotation}
          onCancel={() => setCroppingItemId(null)}
          onApply={(corners, rotation) => {
            const targetId = croppingItem.id;
            setItems((prev) =>
              prev.map((it) =>
                it.id === targetId
                  ? { ...it, customCorners: corners, rotation }
                  : it
              )
            );
            setCroppingItemId(null);
          }}
        />
      )}
    </div>
  );
};
