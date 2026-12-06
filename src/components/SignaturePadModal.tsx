import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Eraser,
  ImagePlus,
  PenTool,
  Redo2,
  Stamp,
  Type,
  Undo2,
  X,
} from 'lucide-react';

interface SignaturePadModalProps {
  onClose: () => void;
  onSave: (dataUrl: string) => void;
}

const INK_COLORS = [
  { label: 'Obsidian Ink', value: '#0f172a' },
  { label: 'Royal Blue', value: '#1d4ed8' },
  { label: 'Scanner Teal', value: '#0f766e' },
  { label: 'Crimson Stamp', value: '#b91c1c' },
];

type PadMode = 'draw' | 'type' | 'upload' | 'stamp';
type PenStyle = 'calligraphy' | 'fineliner';
type TypedFontStyle = 'script' | 'serif' | 'modern';

const TYPED_FONTS: Array<{ id: TypedFontStyle; label: string; cssFont: string }> = [
  {
    id: 'script',
    label: 'Calligraphy',
    cssFont: 'italic 700 72px "Brush Script MT", "Segoe Script", "Apple Chancery", Georgia, serif',
  },
  {
    id: 'serif',
    label: 'Executive Serif',
    cssFont: 'italic 600 62px Georgia, "Times New Roman", serif',
  },
  {
    id: 'modern',
    label: 'Clean Sans',
    cssFont: '700 54px "Plus Jakarta Sans", system-ui, sans-serif',
  },
];

const STAMP_PRESETS = ['APPROVED', 'VERIFIED', 'ORIGINAL', 'PAID', 'CONFIDENTIAL'];

function hexToRgbBytes(hex: string): [number, number, number] {
  const c = hex.replace('#', '');
  if (c.length !== 6) return [15, 23, 42];
  return [
    parseInt(c.slice(0, 2), 16) || 15,
    parseInt(c.slice(2, 4), 16) || 23,
    parseInt(c.slice(4, 6), 16) || 42,
  ];
}

function trimSignatureCanvas(source: HTMLCanvasElement): string {
  const ctx = source.getContext('2d');
  if (!ctx) return source.toDataURL('image/png');
  const { width, height } = source;
  const data = ctx.getImageData(0, 0, width, height).data;

  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let found = false;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const alpha = data[(y * width + x) * 4 + 3];
      if (alpha > 12) {
        found = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!found) return source.toDataURL('image/png');

  const pad = 18;
  const cx = Math.max(0, minX - pad);
  const cy = Math.max(0, minY - pad);
  const cw = Math.min(width - cx, maxX - minX + pad * 2);
  const ch = Math.min(height - cy, maxY - minY + pad * 2);

  const out = document.createElement('canvas');
  out.width = Math.max(40, cw);
  out.height = Math.max(40, ch);
  const outCtx = out.getContext('2d');
  if (!outCtx) return source.toDataURL('image/png');
  outCtx.drawImage(source, cx, cy, cw, ch, 0, 0, cw, ch);
  return out.toDataURL('image/png');
}

export const SignaturePadModal: React.FC<SignaturePadModalProps> = ({
  onClose,
  onSave,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<PadMode>('draw');
  const [drawing, setDrawing] = useState(false);
  const [hasStrokes, setHasStrokes] = useState(false);
  const [inkColor, setInkColor] = useState(INK_COLORS[0].value);
  const [lineWidth, setLineWidth] = useState(3.6);
  const [penStyle, setPenStyle] = useState<PenStyle>('calligraphy');

  // Undo/Redo ImageData stacks for draw mode
  const [drawUndoStack, setDrawUndoStack] = useState<ImageData[]>([]);
  const [drawRedoStack, setDrawRedoStack] = useState<ImageData[]>([]);

  // Typed signature state
  const [typedText, setTypedText] = useState('');
  const [typedFont, setTypedFont] = useState<TypedFontStyle>('script');

  // Uploaded stamp / paper signature state
  const [uploadedRawUrl, setUploadedRawUrl] = useState<string | null>(null);
  const [uploadedCleanUrl, setUploadedCleanUrl] = useState<string | null>(null);
  const [removePaperBg, setRemovePaperBg] = useState(true);
  const [recolorUploadInk, setRecolorUploadInk] = useState(false);

  // Quick official stamp creator
  const [stampText, setStampText] = useState('VERIFIED');
  const [stampIncludeDate, setStampIncludeDate] = useState(true);
  const [stampDoubleBorder, setStampDoubleBorder] = useState(true);
  const [stampPreviewUrl, setStampPreviewUrl] = useState<string>('');

  const prevPoint = useRef<{ x: number; y: number; t: number } | null>(null);
  const lastMid = useRef<{ x: number; y: number } | null>(null);
  const lastWidth = useRef<number>(3.6);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
  }, [mode]);

  useEffect(() => {
    if (!uploadedRawUrl) {
      setUploadedCleanUrl(null);
      return;
    }
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (cancelled) return;
      const maxW = 720;
      const scale = Math.min(1, maxW / Math.max(1, img.naturalWidth));
      const w = Math.max(40, Math.round(img.naturalWidth * scale));
      const h = Math.max(40, Math.round(img.naturalHeight * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, w, h);

      if (removePaperBg || recolorUploadInk) {
        const imgData = ctx.getImageData(0, 0, w, h);
        const d = imgData.data;
        const [tr, tg, tb] = hexToRgbBytes(inkColor);

        for (let i = 0; i < d.length; i += 4) {
          const r = d[i];
          const g = d[i + 1];
          const b = d[i + 2];
          const lum = 0.299 * r + 0.587 * g + 0.114 * b;
          const sat = Math.max(r, g, b) - Math.min(r, g, b);

          if (removePaperBg) {
            if (lum > 188 && sat < 34) {
              d[i + 3] = 0;
              continue;
            } else if (lum > 150 && sat < 30) {
              const alphaScale = (188 - lum) / 38;
              d[i + 3] = Math.round(d[i + 3] * Math.max(0, Math.min(1, alphaScale)));
            }
          }

          if (recolorUploadInk && d[i + 3] > 20) {
            d[i] = tr;
            d[i + 1] = tg;
            d[i + 2] = tb;
          }
        }
        ctx.putImageData(imgData, 0, 0);
      }

      setUploadedCleanUrl(trimSignatureCanvas(c));
    };
    img.src = uploadedRawUrl;
    return () => {
      cancelled = true;
    };
  }, [uploadedRawUrl, removePaperBg, recolorUploadInk, inkColor]);

  // Live stamp renderer
  useEffect(() => {
    const label = (stampText.trim() || 'VERIFIED').toUpperCase();
    const c = document.createElement('canvas');
    c.width = 560;
    c.height = 200;
    const ctx = c.getContext('2d');
    if (!ctx) return;

    const col = inkColor;
    ctx.strokeStyle = col;
    ctx.fillStyle = col;

    const dateStr = new Date().toLocaleDateString();
    ctx.font = '800 42px "Plus Jakarta Sans", system-ui, sans-serif';
    const textW = ctx.measureText(label).width;
    const boxW = Math.min(520, Math.max(250, textW + 64));
    const boxH = stampIncludeDate ? 132 : 94;
    const bx = (c.width - boxW) / 2;
    const by = (c.height - boxH) / 2;

    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.roundRect(bx, by, boxW, boxH, 14);
    ctx.stroke();

    if (stampDoubleBorder) {
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(bx + 8, by + 8, boxW - 16, boxH - 16, 8);
      ctx.stroke();
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(
      label,
      c.width / 2,
      stampIncludeDate ? by + boxH * 0.4 : by + boxH / 2,
      boxW - 32
    );

    if (stampIncludeDate) {
      ctx.font = '600 20px "JetBrains Mono", monospace';
      ctx.fillText(dateStr, c.width / 2, by + boxH * 0.75);
    }

    setStampPreviewUrl(trimSignatureCanvas(c));
  }, [stampText, stampIncludeDate, stampDoubleBorder, inkColor]);

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
      t: performance.now(),
    };
  };

  const pushSnapshot = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const snap = ctx.getImageData(0, 0, canvas.width, canvas.height);
    setDrawUndoStack((prev) => [...prev.slice(-19), snap]);
    setDrawRedoStack([]);
  };

  const handleDrawUndo = () => {
    const canvas = canvasRef.current;
    if (!canvas || drawUndoStack.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const prev = drawUndoStack[drawUndoStack.length - 1];
    ctx.putImageData(prev, 0, 0);
    setDrawUndoStack((s) => s.slice(0, -1));
    setDrawRedoStack((r) => [...r, current]);
    const stillHasInk = prev.data.some((_, idx) => idx % 4 === 3 && prev.data[idx] > 12);
    setHasStrokes(stillHasInk);
  };

  const handleDrawRedo = () => {
    const canvas = canvasRef.current;
    if (!canvas || drawRedoStack.length === 0) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    const next = drawRedoStack[drawRedoStack.length - 1];
    ctx.putImageData(next, 0, 0);
    setDrawRedoStack((r) => r.slice(0, -1));
    setDrawUndoStack((s) => [...s, current]);
    setHasStrokes(true);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    pushSnapshot();
    canvas.setPointerCapture(e.pointerId);
    const pt = getCoords(e);
    prevPoint.current = pt;
    lastMid.current = { x: pt.x, y: pt.y };
    lastWidth.current = lineWidth;
    setDrawing(true);
    setHasStrokes(true);

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = inkColor;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, lineWidth * 0.55, 0, Math.PI * 2);
      ctx.fill();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing || !canvasRef.current || !prevPoint.current || !lastMid.current) return;
    const ctx = canvasRef.current.getContext('2d');
    if (!ctx) return;

    const pt = getCoords(e);
    const dx = pt.x - prevPoint.current.x;
    const dy = pt.y - prevPoint.current.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1.2) return;

    let smoothW = lineWidth;
    if (penStyle === 'calligraphy') {
      const dt = Math.max(6, pt.t - prevPoint.current.t);
      const velocity = dist / dt;
      const targetW = Math.max(
        lineWidth * 0.52,
        Math.min(lineWidth * 1.48, lineWidth * (1.32 - velocity * 0.24))
      );
      smoothW = lastWidth.current * 0.65 + targetW * 0.35;
    }

    const mid = {
      x: (prevPoint.current.x + pt.x) / 2,
      y: (prevPoint.current.y + pt.y) / 2,
    };

    ctx.strokeStyle = inkColor;
    ctx.lineWidth = smoothW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    ctx.beginPath();
    ctx.moveTo(lastMid.current.x, lastMid.current.y);
    ctx.quadraticCurveTo(prevPoint.current.x, prevPoint.current.y, mid.x, mid.y);
    ctx.stroke();

    prevPoint.current = pt;
    lastMid.current = mid;
    lastWidth.current = smoothW;
  };

  const handlePointerUp = () => {
    setDrawing(false);
    prevPoint.current = null;
    lastMid.current = null;
  };

  const handleClear = () => {
    if (mode === 'draw') {
      const canvas = canvasRef.current;
      if (!canvas) return;
      if (hasStrokes) pushSnapshot();
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      setHasStrokes(false);
    } else if (mode === 'type') {
      setTypedText('');
    } else if (mode === 'upload') {
      setUploadedRawUrl(null);
      setUploadedCleanUrl(null);
    } else {
      setStampText('VERIFIED');
    }
  };

  const handleSave = () => {
    if (mode === 'draw') {
      const canvas = canvasRef.current;
      if (!canvas || !hasStrokes) return;
      onSave(trimSignatureCanvas(canvas));
      return;
    }

    if (mode === 'type') {
      if (!typedText.trim()) return;
      const c = document.createElement('canvas');
      c.width = 760;
      c.height = 240;
      const ctx = c.getContext('2d');
      if (!ctx) return;
      const selectedFont = TYPED_FONTS.find((f) => f.id === typedFont) || TYPED_FONTS[0];
      ctx.fillStyle = inkColor;
      ctx.font = selectedFont.cssFont;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(typedText.trim(), c.width / 2, c.height / 2, c.width - 60);
      onSave(trimSignatureCanvas(c));
      return;
    }

    if (mode === 'upload' && uploadedCleanUrl) {
      onSave(uploadedCleanUrl);
      return;
    }

    if (mode === 'stamp' && stampPreviewUrl) {
      onSave(stampPreviewUrl);
    }
  };

  const canSave =
    mode === 'draw'
      ? hasStrokes
      : mode === 'type'
      ? Boolean(typedText.trim())
      : mode === 'upload'
      ? Boolean(uploadedCleanUrl)
      : Boolean(stampText.trim() && stampPreviewUrl);

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/75 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-2xl w-full max-w-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Pro E-Signature &amp; Vector Stamp Studio
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Bezier calligraphy pad with Undo/Redo, typed ink, background-free upload, or official stamps
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="w-9 h-9 rounded-lg flex items-center justify-center text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
            aria-label="Close signature pad"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Mode Tabs */}
          <div className="grid grid-cols-4 gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-xl">
            {(
              [
                { id: 'draw', label: 'Draw', icon: PenTool },
                { id: 'type', label: 'Type', icon: Type },
                { id: 'upload', label: 'Upload', icon: ImagePlus },
                { id: 'stamp', label: 'Stamp', icon: Stamp },
              ] as const
            ).map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setMode(tab.id)}
                  className={`py-1.5 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                    mode === tab.id
                      ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          {mode === 'draw' && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-0.5 rounded-lg">
                  {(
                    [
                      { id: 'calligraphy', label: 'Calligraphy Nib' },
                      { id: 'fineliner', label: 'Smooth Fineliner' },
                    ] as const
                  ).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPenStyle(p.id)}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-medium cursor-pointer ${
                        penStyle === p.id
                          ? 'bg-white dark:bg-slate-900 text-teal-700 dark:text-teal-400 shadow-sm'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={drawUndoStack.length === 0}
                    onClick={handleDrawUndo}
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
                    title="Undo stroke"
                  >
                    <Undo2 className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={drawRedoStack.length === 0}
                    onClick={handleDrawRedo}
                    className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 disabled:opacity-35 cursor-pointer"
                    title="Redo stroke"
                  >
                    <Redo2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              <div className="relative rounded-xl border border-slate-200 dark:border-slate-700 bg-white overflow-hidden">
                <canvas
                  ref={canvasRef}
                  width={720}
                  height={280}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={handlePointerUp}
                  className="w-full h-48 touch-none cursor-crosshair block"
                />
                <div className="pointer-events-none absolute inset-x-8 bottom-8 border-b border-dashed border-slate-300" />
                {!hasStrokes && (
                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-slate-400">
                    Sign smoothly above the line
                  </span>
                )}
              </div>
            </div>
          )}

          {mode === 'type' && (
            <div className="space-y-3">
              <input
                type="text"
                value={typedText}
                onChange={(e) => setTypedText(e.target.value)}
                placeholder="Type your full name..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm text-slate-900 dark:text-white focus:outline-none focus:border-teal-600"
              />
              <div className="grid grid-cols-3 gap-2">
                {TYPED_FONTS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setTypedFont(f.id)}
                    className={`py-2 px-2.5 rounded-xl border text-xs font-semibold cursor-pointer ${
                      typedFont === f.id
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <div className="h-32 rounded-xl border border-slate-200 dark:border-slate-700 bg-white flex items-center justify-center px-4 overflow-hidden">
                {typedText.trim() ? (
                  <span
                    style={{
                      color: inkColor,
                      font:
                        TYPED_FONTS.find((f) => f.id === typedFont)?.cssFont ||
                        TYPED_FONTS[0].cssFont,
                      fontSize: '42px',
                    }}
                    className="truncate max-w-full"
                  >
                    {typedText}
                  </span>
                ) : (
                  <span className="text-xs text-slate-400">Signature preview</span>
                )}
              </div>
            </div>
          )}

          {mode === 'upload' && (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => uploadInputRef.current?.click()}
                className="w-full h-40 rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-checkered flex flex-col items-center justify-center gap-2 overflow-hidden cursor-pointer p-3"
              >
                {uploadedCleanUrl ? (
                  <img
                    src={uploadedCleanUrl}
                    alt="Uploaded signature preview"
                    referrerPolicy="no-referrer"
                    className="max-h-32 w-auto object-contain"
                  />
                ) : (
                  <>
                    <ImagePlus className="w-6 h-6 text-slate-400" />
                    <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                      Upload signature photo or company seal stamp
                    </span>
                  </>
                )}
              </button>
              <input
                ref={uploadInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  const reader = new FileReader();
                  reader.onload = () => setUploadedRawUrl(String(reader.result));
                  reader.readAsDataURL(file);
                  e.target.value = '';
                }}
              />
              <div className="space-y-1.5">
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={removePaperBg}
                    onChange={(e) => setRemovePaperBg(e.target.checked)}
                    className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                  />
                  <span>Auto-remove white paper background (transparent PNG ink)</span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={recolorUploadInk}
                    onChange={(e) => setRecolorUploadInk(e.target.checked)}
                    className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                  />
                  <span>Re-tint ink uniformly to selected ink color below</span>
                </label>
              </div>
            </div>
          )}

          {mode === 'stamp' && (
            <div className="space-y-3">
              <div className="flex flex-wrap gap-1.5">
                {STAMP_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setStampText(preset)}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-semibold cursor-pointer ${
                      stampText === preset
                        ? 'border-teal-600 bg-teal-50 dark:bg-teal-950/50 text-teal-700 dark:text-teal-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                type="text"
                value={stampText}
                onChange={(e) => setStampText(e.target.value)}
                placeholder="Custom stamp label..."
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:border-teal-600"
              />
              <div className="flex items-center gap-4 text-xs text-slate-700 dark:text-slate-300">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stampIncludeDate}
                    onChange={(e) => setStampIncludeDate(e.target.checked)}
                    className="w-4 h-4 accent-teal-600 rounded"
                  />
                  <span>Include today&apos;s date</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={stampDoubleBorder}
                    onChange={(e) => setStampDoubleBorder(e.target.checked)}
                    className="w-4 h-4 accent-teal-600 rounded"
                  />
                  <span>Double border</span>
                </label>
              </div>
              <div className="h-28 rounded-xl border border-slate-200 dark:border-slate-700 bg-checkered flex items-center justify-center p-3">
                {stampPreviewUrl && (
                  <img
                    src={stampPreviewUrl}
                    alt="Stamp preview"
                    referrerPolicy="no-referrer"
                    className="max-h-22 w-auto object-contain"
                  />
                )}
              </div>
            </div>
          )}

          {/* Ink & Thickness Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-slate-600 dark:text-slate-300">
                Ink:
              </span>
              {INK_COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => setInkColor(c.value)}
                  aria-label={c.label}
                  style={{ backgroundColor: c.value }}
                  className={`w-7 h-7 rounded-full border-2 transition-transform cursor-pointer ${
                    inkColor === c.value
                      ? 'border-teal-500 scale-110 ring-2 ring-teal-200 dark:ring-teal-900'
                      : 'border-white shadow-sm'
                  }`}
                />
              ))}
            </div>

            {mode === 'draw' && (
              <div className="flex items-center gap-1.5 bg-slate-100 dark:bg-slate-800 p-1 rounded-lg">
                {[
                  { label: 'Fine', size: 2.4 },
                  { label: 'Medium', size: 3.6 },
                  { label: 'Bold', size: 5.6 },
                ].map((w) => (
                  <button
                    key={w.label}
                    type="button"
                    onClick={() => setLineWidth(w.size)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                      lineWidth === w.size
                        ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {w.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="px-5 py-4 bg-slate-50 dark:bg-[#0b1120] border-t border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleClear}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-medium flex items-center gap-1.5 cursor-pointer"
          >
            <Eraser className="w-4 h-4" />
            <span>Clear</span>
          </button>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSave}
              onClick={handleSave}
              className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Check className="w-4 h-4" />
              <span>Save &amp; Use</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
