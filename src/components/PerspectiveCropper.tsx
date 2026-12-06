import React, { useEffect, useRef, useState } from 'react';
import { Check, Maximize2, RotateCw, Sparkles, X } from 'lucide-react';
import { Point } from '../types/scanner';
import { detectDocumentCorners, loadImage } from '../utils/imageProcessing';

interface PerspectiveCropperProps {
  imageUrl: string;
  initialCorners: [Point, Point, Point, Point];
  initialRotation: number;
  onCancel: () => void;
  onApply: (corners: [Point, Point, Point, Point], rotation: number) => void;
}

type DragTarget =
  | { type: 'corner'; idx: number }
  | { type: 'edge'; idxA: number; idxB: number; startPt: Point; startCorners: [Point, Point, Point, Point] };

export const PerspectiveCropper: React.FC<PerspectiveCropperProps> = ({
  imageUrl,
  initialCorners,
  initialRotation,
  onCancel,
  onApply,
}) => {
  const imgRef = useRef<HTMLImageElement | null>(null);
  const loupeRef = useRef<HTMLCanvasElement | null>(null);

  const [corners, setCorners] = useState<[Point, Point, Point, Point]>(initialCorners);
  const [rotation, setRotation] = useState<number>(initialRotation);
  const [dragTarget, setDragTarget] = useState<DragTarget | null>(null);
  const [imgRect, setImgRect] = useState<{ w: number; h: number }>({ w: 400, h: 520 });
  const [loadedImg, setLoadedImg] = useState<HTMLImageElement | null>(null);

  useEffect(() => {
    loadImage(imageUrl)
      .then((img) => setLoadedImg(img))
      .catch(() => {});
  }, [imageUrl]);

  const updateSize = () => {
    if (imgRef.current) {
      setImgRect({
        w: imgRef.current.clientWidth || 400,
        h: imgRef.current.clientHeight || 520,
      });
    }
  };

  useEffect(() => {
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // Draw 136px magnifying loupe when dragging a corner
  useEffect(() => {
    if (!dragTarget || dragTarget.type !== 'corner' || !loadedImg || !loupeRef.current) {
      return;
    }
    const canvas = loupeRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const pt = corners[dragTarget.idx];
    const size = 136;
    const zoom = 2.6;
    ctx.clearRect(0, 0, size, size);
    ctx.fillStyle = '#070b13';
    ctx.fillRect(0, 0, size, size);

    const sx = pt.x * loadedImg.naturalWidth;
    const sy = pt.y * loadedImg.naturalHeight;
    const sampleW = (size / zoom) * (loadedImg.naturalWidth / Math.max(1, imgRect.w));
    const sampleH = (size / zoom) * (loadedImg.naturalHeight / Math.max(1, imgRect.h));

    ctx.drawImage(
      loadedImg,
      sx - sampleW / 2,
      sy - sampleH / 2,
      sampleW,
      sampleH,
      0,
      0,
      size,
      size
    );

    ctx.strokeStyle = '#14b8a6';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(size / 2, 0);
    ctx.lineTo(size / 2, size);
    ctx.moveTo(0, size / 2);
    ctx.lineTo(size, size / 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(size / 2, size / 2, 7, 0, Math.PI * 2);
    ctx.stroke();
  }, [dragTarget, corners, loadedImg, imgRect]);

  const clamp01 = (v: number) => Math.max(0.01, Math.min(0.99, v));

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragTarget || !imgRef.current) return;
    const rect = imgRef.current.getBoundingClientRect();
    const nx = clamp01((e.clientX - rect.left) / rect.width);
    const ny = clamp01((e.clientY - rect.top) / rect.height);

    if (dragTarget.type === 'corner') {
      setCorners((prev) => {
        const next = [...prev] as [Point, Point, Point, Point];
        next[dragTarget.idx] = { x: nx, y: ny };
        return next;
      });
    } else {
      const dx = nx - dragTarget.startPt.x;
      const dy = ny - dragTarget.startPt.y;
      const next = [...dragTarget.startCorners] as [Point, Point, Point, Point];
      next[dragTarget.idxA] = {
        x: clamp01(dragTarget.startCorners[dragTarget.idxA].x + dx),
        y: clamp01(dragTarget.startCorners[dragTarget.idxA].y + dy),
      };
      next[dragTarget.idxB] = {
        x: clamp01(dragTarget.startCorners[dragTarget.idxB].x + dx),
        y: clamp01(dragTarget.startCorners[dragTarget.idxB].y + dy),
      };
      setCorners(next);
    }
  };

  const handleAutoDetect = () => {
    if (!loadedImg) return;
    setCorners(detectDocumentCorners(loadedImg));
  };

  const handleFullFrame = () => {
    setCorners([
      { x: 0.01, y: 0.01 },
      { x: 0.99, y: 0.01 },
      { x: 0.99, y: 0.99 },
      { x: 0.01, y: 0.99 },
    ]);
  };

  const polygonPoints = corners
    .map((p) => `${p.x * imgRect.w},${p.y * imgRect.h}`)
    .join(' ');

  const edgePairs: Array<[number, number]> = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-[#050811] flex flex-col select-none"
      onPointerMove={handlePointerMove}
      onPointerUp={() => setDragTarget(null)}
    >
      {/* Top Header */}
      <div className="h-16 px-4 sm:px-6 border-b border-slate-800 flex items-center justify-between text-white shrink-0">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-2 rounded-lg text-sm text-slate-300 hover:text-white hover:bg-slate-800 flex items-center gap-1.5 cursor-pointer"
        >
          <X className="w-4 h-4" />
          <span>Cancel</span>
        </button>

        <div className="text-center">
          <h3 className="text-sm font-semibold text-white">
            8-Point Optical Perspective Crop
          </h3>
          <p className="text-xs text-slate-400">
            Drag corners or side edges onto the document borders
          </p>
        </div>

        <button
          type="button"
          onClick={() => onApply(corners, rotation)}
          className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <Check className="w-4 h-4" />
          <span>Apply & Enhance</span>
        </button>
      </div>

      {/* Main Canvas Stage */}
      <div className="flex-1 relative flex items-center justify-center p-6 overflow-hidden">
        <div
          className="relative inline-block"
          style={{
            transform: `rotate(${rotation}deg)`,
            transition: 'transform 180ms ease-out',
          }}
        >
          <img
            ref={imgRef}
            src={imageUrl}
            alt="Document to crop"
            referrerPolicy="no-referrer"
            onLoad={updateSize}
            className="max-h-[68vh] max-w-[86vw] object-contain block rounded-sm"
            draggable={false}
          />

          <svg
            width={imgRect.w}
            height={imgRect.h}
            viewBox={`0 0 ${imgRect.w} ${imgRect.h}`}
            className="absolute inset-0 pointer-events-none"
          >
            <defs>
              <mask id="crop-quad-mask">
                <rect width={imgRect.w} height={imgRect.h} fill="white" />
                <polygon points={polygonPoints} fill="black" />
              </mask>
            </defs>
            <rect
              width={imgRect.w}
              height={imgRect.h}
              fill="rgba(2, 6, 23, 0.58)"
              mask="url(#crop-quad-mask)"
            />
            <polygon
              points={polygonPoints}
              fill="none"
              stroke="#14b8a6"
              strokeWidth="2.5"
            />
          </svg>

          {/* 4 Edge Midpoint Handles */}
          {edgePairs.map(([a, b], idx) => {
            const mx = (corners[a].x + corners[b].x) / 2;
            const my = (corners[a].y + corners[b].y) / 2;
            const isHorizontal = idx === 0 || idx === 2;
            return (
              <button
                key={`edge-${idx}`}
                type="button"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  if (!imgRef.current) return;
                  const rect = imgRef.current.getBoundingClientRect();
                  setDragTarget({
                    type: 'edge',
                    idxA: a,
                    idxB: b,
                    startPt: {
                      x: clamp01((e.clientX - rect.left) / rect.width),
                      y: clamp01((e.clientY - rect.top) / rect.height),
                    },
                    startCorners: [...corners] as [Point, Point, Point, Point],
                  });
                }}
                aria-label={`Edge handle ${idx + 1}`}
                style={{ left: `${mx * 100}%`, top: `${my * 100}%` }}
                className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-teal-500 border-2 border-white touch-none cursor-grab active:cursor-grabbing shadow ${
                  isHorizontal ? 'w-7 h-3' : 'w-3 h-7'
                }`}
              />
            );
          })}

          {/* 4 Corner Handles */}
          {corners.map((pt, idx) => (
            <button
              key={`corner-${idx}`}
              type="button"
              onPointerDown={(e) => {
                e.stopPropagation();
                setDragTarget({ type: 'corner', idx });
              }}
              aria-label={`Corner handle ${idx + 1}`}
              style={{
                left: `${pt.x * 100}%`,
                top: `${pt.y * 100}%`,
              }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full border-2 border-white flex items-center justify-center touch-none cursor-grab active:cursor-grabbing transition-transform ${
                dragTarget?.type === 'corner' && dragTarget.idx === idx
                  ? 'bg-teal-400 scale-125 shadow-xl'
                  : 'bg-teal-600/95 hover:scale-110'
              }`}
            >
              <span className="w-2 h-2 rounded-full bg-white" />
            </button>
          ))}
        </div>

        {/* 136px Dual-Ring Magnifier Loupe */}
        {dragTarget?.type === 'corner' && (
          <div className="fixed top-20 left-6 z-50 rounded-full border-2 border-teal-400 ring-4 ring-slate-950/80 shadow-2xl overflow-hidden bg-slate-900 pointer-events-none">
            <canvas ref={loupeRef} width={136} height={136} className="block" />
          </div>
        )}
      </div>

      {/* Bottom Action Bar */}
      <div className="h-18 px-4 py-3 bg-[#0b1120] border-t border-slate-800 flex items-center justify-center gap-3 shrink-0">
        <button
          type="button"
          onClick={handleAutoDetect}
          className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-2 cursor-pointer"
        >
          <Sparkles className="w-4 h-4 text-teal-400" />
          <span>Auto Tilted Edges</span>
        </button>

        <button
          type="button"
          onClick={handleFullFrame}
          className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-2 cursor-pointer"
        >
          <Maximize2 className="w-4 h-4 text-teal-400" />
          <span>Full Frame</span>
        </button>

        <button
          type="button"
          onClick={() => setRotation((r) => (r + 90) % 360)}
          className="px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center gap-2 cursor-pointer"
        >
          <RotateCw className="w-4 h-4 text-teal-400" />
          <span>Rotate 90°</span>
        </button>
      </div>
    </div>
  );
};
