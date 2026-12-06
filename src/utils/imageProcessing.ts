import {
  BrushStroke,
  Point,
  ScanFilter,
  SignatureOverlay,
  TextAnnotation,
  WatermarkConfig,
} from '../types/scanner';
import {
  flattenBookSpineAsync,
  runFilterAsync,
  warpPixelsAsync,
} from './imageWorkerClient';
import {
  analyzeScanFrameHealth,
  BookSplitDefaults,
  detectHybridPaperCorners,
  estimateBookSplitDefaults,
} from './pixelAlgorithms';

export const DEFAULT_WATERMARK: WatermarkConfig = {
  enabled: false,
  text: 'CONFIDENTIAL',
  color: '#0f766e',
  opacity: 0.18,
  fontSize: 32,
  layout: 'diagonal',
};

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    if (!src || typeof src !== 'string' || src.trim().length < 5) {
      reject(new Error('Invalid image source'));
      return;
    }
    const img = new Image();
    if (/^https?:\/\//i.test(src) && !src.startsWith(window.location.origin)) {
      img.crossOrigin = 'anonymous';
    }
    img.onload = () => {
      if (img.naturalWidth === 0 || img.naturalHeight === 0) {
        reject(new Error('Decoded image has zero dimensions'));
        return;
      }
      resolve(img);
    };
    img.onerror = () =>
      reject(new Error(`Failed to load image: ${src.slice(0, 64)}`));
    img.src = src;
  });
}

/**
 * True Tilted-Quad Corner Detection:
 * Finds paper pixels vs background border color/luminance, keeps the main connected-like
 * dense cluster, and extracts the 4 true tilted vertices via (x+y) and (x-y) extrema.
 */
export function detectCornersFromCanvas(
  canvas: HTMLCanvasElement
): { corners: [Point, Point, Point, Point]; confidence: number } {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');
  const fallback: [Point, Point, Point, Point] = [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
  ];
  if (!ctx || w < 24 || h < 24) {
    return { corners: fallback, confidence: 0 };
  }

  const data = ctx.getImageData(0, 0, w, h).data;
  return detectHybridPaperCorners(data, w, h);
}

export function detectDocumentCorners(
  img: HTMLImageElement
): [Point, Point, Point, Point] {
  const sampleW = 180;
  const sampleH = Math.max(
    90,
    Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * sampleW)
  );
  const canvas = document.createElement('canvas');
  canvas.width = sampleW;
  canvas.height = sampleH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return [
      { x: 0.06, y: 0.06 },
      { x: 0.94, y: 0.06 },
      { x: 0.94, y: 0.94 },
      { x: 0.06, y: 0.94 },
    ];
  }

  ctx.drawImage(img, 0, 0, sampleW, sampleH);
  return detectCornersFromCanvas(canvas).corners;
}

export async function perspectiveWarp(
  srcUrl: string,
  corners: [Point, Point, Point, Point],
  rotationDeg: number
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImage(srcUrl);
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;

  const isIdentity =
    Math.abs(corners[0].x) < 0.015 &&
    Math.abs(corners[0].y) < 0.015 &&
    Math.abs(corners[1].x - 1) < 0.015 &&
    Math.abs(corners[1].y) < 0.015 &&
    Math.abs(corners[2].x - 1) < 0.015 &&
    Math.abs(corners[2].y - 1) < 0.015 &&
    Math.abs(corners[3].x) < 0.015 &&
    Math.abs(corners[3].y - 1) < 0.015;

  const srcPts: [Point, Point, Point, Point] = [
    { x: corners[0].x * srcW, y: corners[0].y * srcH },
    { x: corners[1].x * srcW, y: corners[1].y * srcH },
    { x: corners[2].x * srcW, y: corners[2].y * srcH },
    { x: corners[3].x * srcW, y: corners[3].y * srcH },
  ];

  const dist = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
  let outW = Math.round(
    Math.max(dist(srcPts[0], srcPts[1]), dist(srcPts[3], srcPts[2]))
  );
  let outH = Math.round(
    Math.max(dist(srcPts[0], srcPts[3]), dist(srcPts[1], srcPts[2]))
  );

  const maxDim = 2400;
  const scale = Math.min(1, maxDim / Math.max(outW, outH, 1));
  outW = Math.max(120, Math.round(outW * scale));
  outH = Math.max(120, Math.round(outH * scale));

  const warpCanvas = document.createElement('canvas');
  warpCanvas.width = outW;
  warpCanvas.height = outH;
  const warpCtx = warpCanvas.getContext('2d');
  if (!warpCtx) {
    throw new Error('Canvas 2D context unavailable');
  }

  if (isIdentity) {
    warpCtx.drawImage(img, 0, 0, outW, outH);
  } else {
    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = srcW;
    srcCanvas.height = srcH;
    const srcCtx = srcCanvas.getContext('2d');
    if (!srcCtx) throw new Error('Source canvas unavailable');
    srcCtx.drawImage(img, 0, 0, srcW, srcH);
    const srcImgData = srcCtx.getImageData(0, 0, srcW, srcH);
    const outImg = await warpPixelsAsync(srcImgData, outW, outH, srcPts);
    warpCtx.putImageData(outImg, 0, 0);
  }

  const normRot = ((rotationDeg % 360) + 360) % 360;
  if (normRot === 0) {
    return {
      dataUrl: warpCanvas.toDataURL('image/jpeg', 0.95),
      width: outW,
      height: outH,
    };
  }

  const rotCanvas = document.createElement('canvas');
  const swap = normRot === 90 || normRot === 270;
  rotCanvas.width = swap ? outH : outW;
  rotCanvas.height = swap ? outW : outH;
  const rotCtx = rotCanvas.getContext('2d');
  if (!rotCtx) throw new Error('Rotation canvas unavailable');

  rotCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
  rotCtx.rotate((normRot * Math.PI) / 180);
  rotCtx.drawImage(warpCanvas, -outW / 2, -outH / 2);

  return {
    dataUrl: rotCanvas.toDataURL('image/jpeg', 0.95),
    width: rotCanvas.width,
    height: rotCanvas.height,
  };
}

/**
 * Samples local surrounding paper background RGB around a stroke segment,
 * excluding dark ink / text lines by taking the 68th-88th luminance percentile.
 * Prevents stark #ffffff patches on cream, yellow, gray, or ruled notebook paper.
 */
function sampleLocalPaperColor(
  ctx: CanvasRenderingContext2D,
  pts: Point[],
  w: number,
  h: number,
  lineWidth: number
): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const px = p.x * w;
    const py = p.y * h;
    if (px < minX) minX = px;
    if (py < minY) minY = py;
    if (px > maxX) maxX = px;
    if (py > maxY) maxY = py;
  }

  const pad = Math.max(14, Math.round(lineWidth * 1.45));
  const rx = Math.max(0, Math.floor(minX - pad));
  const ry = Math.max(0, Math.floor(minY - pad));
  const rx2 = Math.min(w, Math.ceil(maxX + pad));
  const ry2 = Math.min(h, Math.ceil(maxY + pad));
  const rw = Math.max(1, rx2 - rx);
  const rh = Math.max(1, ry2 - ry);

  const imgData = ctx.getImageData(rx, ry, rw, rh).data;
  const samples: Array<{ lum: number; r: number; g: number; b: number }> = [];
  const step = Math.max(1, Math.floor(Math.max(rw, rh) / 36));

  for (let y = 0; y < rh; y += step) {
    for (let x = 0; x < rw; x += step) {
      const idx = (y * rw + x) * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      samples.push({ lum, r, g, b });
    }
  }

  if (samples.length === 0) return '#ffffff';
  samples.sort((a, b) => a.lum - b.lum);

  // Pick upper-mid quartile (excludes dark ink and clipped glare outliers)
  const start = Math.floor(samples.length * 0.65);
  const end = Math.max(start + 1, Math.floor(samples.length * 0.88));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let cnt = 0;
  for (let i = start; i < end; i++) {
    sumR += samples[i].r;
    sumG += samples[i].g;
    sumB += samples[i].b;
    cnt++;
  }

  const avgR = Math.round(sumR / Math.max(1, cnt));
  const avgG = Math.round(sumG / Math.max(1, cnt));
  const avgB = Math.round(sumB / Math.max(1, cnt));
  return `rgb(${avgR}, ${avgG}, ${avgB})`;
}

export async function generateFilterThumbnails(
  croppedSrc: string
): Promise<Record<ScanFilter, string>> {
  const img = await loadImage(croppedSrc);
  const tw = 110;
  const th = Math.max(
    90,
    Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * tw)
  );
  const filters: ScanFilter[] = [
    'original',
    'magic',
    'bw',
    'clear',
    'grayscale',
    'deshadow',
  ];

  const out = {} as Record<ScanFilter, string>;
  const canvas = document.createElement('canvas');
  canvas.width = tw;
  canvas.height = th;
  const ctx = canvas.getContext('2d');
  if (!ctx) return out;

  for (const f of filters) {
    ctx.drawImage(img, 0, 0, tw, th);
    if (f !== 'original') {
      const rawData = ctx.getImageData(0, 0, tw, th);
      const processed = await runFilterAsync(rawData, f, 0, 0, 30);
      ctx.putImageData(processed, 0, 0);
    }
    out[f] = canvas.toDataURL('image/jpeg', 0.82);
  }
  return out;
}

export async function applyScanFilterAndOverlays(
  croppedSrc: string,
  options: {
    filter: ScanFilter;
    brightness: number;
    contrast: number;
    sharpness?: number;
    signatures: SignatureOverlay[];
    brushStrokes?: BrushStroke[];
    textAnnotations?: TextAnnotation[];
    watermark: WatermarkConfig;
  }
): Promise<{ dataUrl: string; width: number; height: number }> {
  const img = await loadImage(croppedSrc);
  const w = img.naturalWidth;
  const h = img.naturalHeight;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas context unavailable');

  ctx.drawImage(img, 0, 0, w, h);

  if (
    options.filter !== 'original' ||
    options.brightness !== 0 ||
    options.contrast !== 0 ||
    (options.sharpness ?? 0) > 0
  ) {
    const rawData = ctx.getImageData(0, 0, w, h);
    const filteredData = await runFilterAsync(
      rawData,
      options.filter,
      options.brightness,
      options.contrast,
      options.sharpness ?? 30
    );
    ctx.putImageData(filteredData, 0, 0);
  }

  // Bake Highlight, Redact & Content-Aware Magic Eraser Brush Strokes
  if (options.brushStrokes && options.brushStrokes.length > 0) {
    for (const stroke of options.brushStrokes) {
      if (stroke.points.length === 0) continue;
      const strokeW = Math.max(4, stroke.size * Math.min(w, h));

      if (stroke.tool === 'erase') {
        // Content-aware fill in local chunks so long strokes adapt to varying paper shading
        const chunkSize = 8;
        for (let start = 0; start < stroke.points.length; start += chunkSize - 1) {
          const seg = stroke.points.slice(start, start + chunkSize);
          if (seg.length === 0) break;
          const paperRgb = sampleLocalPaperColor(ctx, seg, w, h, strokeW);

          // Soft feathered halo blend edge
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.lineWidth = strokeW * 1.18;
          ctx.strokeStyle = paperRgb;
          ctx.globalAlpha = 0.52;
          ctx.beginPath();
          ctx.moveTo(seg[0].x * w, seg[0].y * h);
          if (seg.length === 1) {
            ctx.lineTo(seg[0].x * w + 0.5, seg[0].y * h + 0.5);
          } else {
            for (let i = 1; i < seg.length; i++) {
              ctx.lineTo(seg[i].x * w, seg[i].y * h);
            }
          }
          ctx.stroke();
          ctx.restore();

          // Solid content-aware core fill
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.lineWidth = strokeW;
          ctx.strokeStyle = paperRgb;
          ctx.globalAlpha = 1;
          ctx.beginPath();
          ctx.moveTo(seg[0].x * w, seg[0].y * h);
          if (seg.length === 1) {
            ctx.lineTo(seg[0].x * w + 0.5, seg[0].y * h + 0.5);
          } else {
            for (let i = 1; i < seg.length; i++) {
              ctx.lineTo(seg[i].x * w, seg[i].y * h);
            }
          }
          ctx.stroke();
          ctx.restore();
        }
        continue;
      }

      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.lineWidth = strokeW;
      if (stroke.tool === 'highlight') {
        ctx.globalCompositeOperation = 'multiply';
        ctx.strokeStyle = '#fde047';
        ctx.globalAlpha = 0.6;
      } else {
        ctx.strokeStyle = '#090d16';
        ctx.globalAlpha = 1;
      }

      ctx.beginPath();
      const first = stroke.points[0];
      ctx.moveTo(first.x * w, first.y * h);
      if (stroke.points.length === 1) {
        ctx.lineTo(first.x * w + 0.5, first.y * h + 0.5);
      } else {
        for (let i = 1; i < stroke.points.length; i++) {
          ctx.lineTo(stroke.points[i].x * w, stroke.points[i].y * h);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
  }

  for (const sig of options.signatures) {
    try {
      const sigImg = await loadImage(sig.dataUrl);
      const sw = sig.width * w;
      const sh = sig.height * h;
      const cx = sig.x * w;
      const cy = sig.y * h;
      ctx.save();
      ctx.translate(cx, cy);
      if (sig.rotation) {
        ctx.rotate((sig.rotation * Math.PI) / 180);
      }
      ctx.drawImage(sigImg, -sw / 2, -sh / 2, sw, sh);
      ctx.restore();
    } catch {
      // skip invalid signature
    }
  }

  if (options.textAnnotations && options.textAnnotations.length > 0) {
    for (const ann of options.textAnnotations) {
      if (!ann.text.trim()) continue;
      ctx.save();
      const px = Math.max(14, Math.round((ann.fontSize / 800) * Math.max(w, h)));
      ctx.font = `700 ${px}px "Plus Jakarta Sans", sans-serif`;
      ctx.fillStyle = ann.color || '#0f172a';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ann.text, ann.x * w, ann.y * h);
      ctx.restore();
    }
  }

  if (options.watermark.enabled && options.watermark.text.trim()) {
    ctx.save();
    ctx.fillStyle = options.watermark.color;
    ctx.globalAlpha = Math.max(0.05, Math.min(0.65, options.watermark.opacity));
    const pxSize = Math.round((options.watermark.fontSize / 800) * Math.max(w, h));
    ctx.font = `700 ${Math.max(16, pxSize)}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    if (options.watermark.layout === 'center') {
      ctx.translate(w / 2, h / 2);
      ctx.rotate(-Math.PI / 6);
      ctx.fillText(options.watermark.text.toUpperCase(), 0, 0);
    } else {
      const stepX = Math.max(180, pxSize * 7.5);
      const stepY = Math.max(140, pxSize * 4.5);
      ctx.translate(w / 2, h / 2);
      ctx.rotate(-Math.PI / 5);
      for (let y = -h; y <= h; y += stepY) {
        for (let x = -w; x <= w; x += stepX) {
          ctx.fillText(options.watermark.text.toUpperCase(), x, y);
        }
      }
    }
    ctx.restore();
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.95),
    width: w,
    height: h,
  };
}

export interface BookSplitConfig {
  axis?: 'vertical' | 'horizontal';
  splitRatio?: number;
  trimBounds?: { left: number; top: number; right: number; bottom: number };
  gutterGapPct?: number;
  flattenShadow?: boolean;
  dewarpStrength?: number;
  pageOrder?: 'ltr' | 'rtl';
  filter?: ScanFilter;
  previewMaxDim?: number;
}

export async function autoDetectBookSplitDefaults(
  imageUrl: string
): Promise<BookSplitDefaults> {
  try {
    const img = await loadImage(imageUrl);
    const maxSample = 240;
    const scale = Math.min(1, maxSample / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const sw = Math.max(32, Math.round(img.naturalWidth * scale));
    const sh = Math.max(32, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = sw;
    c.height = sh;
    const ctx = c.getContext('2d');
    if (!ctx) {
      return {
        axis: img.naturalWidth >= img.naturalHeight * 0.92 ? 'vertical' : 'horizontal',
        splitRatio: 0.5,
        trimBounds: { left: 0, top: 0, right: 1, bottom: 1 },
      };
    }
    ctx.drawImage(img, 0, 0, sw, sh);
    const data = ctx.getImageData(0, 0, sw, sh).data;
    return estimateBookSplitDefaults(data, sw, sh);
  } catch {
    return {
      axis: 'vertical',
      splitRatio: 0.5,
      trimBounds: { left: 0, top: 0, right: 1, bottom: 1 },
    };
  }
}

/**
 * Configurable Spine-Aware 2-Page Book Split:
 * Trims outer desk borders cleanly, optionally flattens crease shadows and gently dewarps
 * curved book arches, splits horizontally or vertically using user-confirmed or detected
 * splitRatio, preserves 100% page content, and applies the chosen scan filter.
 */
export async function splitBookSpread(
  imageUrl: string,
  filterOrConfig: ScanFilter | BookSplitConfig = 'magic'
): Promise<
  Array<{
    croppedUrl: string;
    processedUrl: string;
    width: number;
    height: number;
  }>
> {
  const cfg: BookSplitConfig =
    typeof filterOrConfig === 'string'
      ? { filter: filterOrConfig }
      : filterOrConfig || {};

  const filter = cfg.filter ?? 'magic';
  const axis = cfg.axis ?? 'vertical';
  const gutterGapPct = Math.max(0, Math.min(0.06, cfg.gutterGapPct ?? 0.004));
  const flattenShadow = cfg.flattenShadow ?? true;
  const dewarpStrength = cfg.dewarpStrength ?? 0.28;
  const pageOrder = cfg.pageOrder ?? 'ltr';

  const trim = cfg.trimBounds ?? { left: 0, top: 0, right: 1, bottom: 1 };
  const tLeft = Math.max(0, Math.min(0.85, trim.left));
  const tTop = Math.max(0, Math.min(0.85, trim.top));
  const tRight = Math.max(tLeft + 0.1, Math.min(1, trim.right));
  const tBottom = Math.max(tTop + 0.1, Math.min(1, trim.bottom));

  const img = await loadImage(imageUrl);
  const srcX = Math.round(tLeft * img.naturalWidth);
  const srcY = Math.round(tTop * img.naturalHeight);
  const srcW = Math.max(64, Math.round((tRight - tLeft) * img.naturalWidth));
  const srcH = Math.max(64, Math.round((tBottom - tTop) * img.naturalHeight));

  const cap = cfg.previewMaxDim ?? 2400;
  const scale = Math.min(1, cap / Math.max(srcW, srcH, 1));
  const w = Math.max(64, Math.round(srcW * scale));
  const h = Math.max(64, Math.round(srcH * scale));

  const fullCanvas = document.createElement('canvas');
  fullCanvas.width = w;
  fullCanvas.height = h;
  const fullCtx = fullCanvas.getContext('2d');
  if (!fullCtx) return [];
  fullCtx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, w, h);

  if (flattenShadow || dewarpStrength > 0.01) {
    const rawData = fullCtx.getImageData(0, 0, w, h);
    const { imageData: flattenedData, spinePos } = await flattenBookSpineAsync(rawData, {
      axis,
      spineRatio: cfg.splitRatio,
      flattenShadow,
      dewarpStrength,
    });
    fullCtx.putImageData(flattenedData, 0, 0);
    if (cfg.splitRatio === undefined) {
      cfg.splitRatio = spinePos / Math.max(1, axis === 'vertical' ? w : h);
    }
  }

  const ratio = Math.max(0.15, Math.min(0.85, cfg.splitRatio ?? 0.5));
  const span = axis === 'vertical' ? w : h;
  const splitPx = Math.round(span * ratio);
  const gutterPx = Math.round(span * gutterGapPct);

  const slices: Array<{ sx: number; sy: number; sw: number; sh: number }> =
    axis === 'vertical'
      ? [
          {
            sx: 0,
            sy: 0,
            sw: Math.max(32, splitPx - gutterPx),
            sh: h,
          },
          {
            sx: Math.min(w - 32, splitPx + gutterPx),
            sy: 0,
            sw: Math.max(32, w - Math.min(w - 32, splitPx + gutterPx)),
            sh: h,
          },
        ]
      : [
          {
            sx: 0,
            sy: 0,
            sw: w,
            sh: Math.max(32, splitPx - gutterPx),
          },
          {
            sx: 0,
            sy: Math.min(h - 32, splitPx + gutterPx),
            sw: w,
            sh: Math.max(32, h - Math.min(h - 32, splitPx + gutterPx)),
          },
        ];

  const orderedSlices = pageOrder === 'rtl' ? [slices[1], slices[0]] : slices;

  const out: Array<{
    croppedUrl: string;
    processedUrl: string;
    width: number;
    height: number;
  }> = [];

  for (const s of orderedSlices) {
    const c = document.createElement('canvas');
    c.width = s.sw;
    c.height = s.sh;
    const ctx = c.getContext('2d');
    if (!ctx) continue;
    ctx.drawImage(fullCanvas, s.sx, s.sy, s.sw, s.sh, 0, 0, s.sw, s.sh);
    const croppedUrl = c.toDataURL('image/jpeg', 0.94);
    const enhanced = await applyScanFilterAndOverlays(croppedUrl, {
      filter,
      brightness: 0,
      contrast: 0,
      sharpness: 34,
      signatures: [],
      watermark: { ...DEFAULT_WATERMARK },
    });
    out.push({
      croppedUrl,
      processedUrl: enhanced.dataUrl,
      width: enhanced.width,
      height: enhanced.height,
    });
  }

  return out;
}

export interface IdSheetOptions {
  layout?: 'a4-vertical' | 'a4-horizontal' | 'passport' | 'passport-8grid';
  enhanceCards?: boolean;
  cardFilter?: ScanFilter;
  cutGuides?: boolean;
  verificationStamp?: string;
  stampColor?: string;
}

export async function composeIdCardSheet(
  frontSrc: string,
  backSrc: string | null,
  options: IdSheetOptions = {}
): Promise<{ dataUrl: string; width: number; height: number }> {
  const layout = options.layout ?? 'a4-vertical';
  const enhanceCards = options.enhanceCards ?? true;
  const cardFilter = options.cardFilter ?? 'clear';
  const cutGuides = options.cutGuides ?? layout === 'passport-8grid';

  const prepCard = async (src: string) => {
    if (!enhanceCards || cardFilter === 'original') return loadImage(src);
    const res = await applyScanFilterAndOverlays(src, {
      filter: cardFilter,
      brightness: cardFilter === 'clear' ? 4 : 0,
      contrast: cardFilter === 'clear' ? 8 : 4,
      sharpness: 38,
      signatures: [],
      watermark: { ...DEFAULT_WATERMARK },
    });
    return loadImage(res.dataUrl);
  };

  const sheetW = layout === 'a4-horizontal' ? 2480 : 1754;
  const sheetH = layout === 'a4-horizontal' ? 1754 : 2480;
  const canvas = document.createElement('canvas');
  canvas.width = sheetW;
  canvas.height = sheetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sheetW, sheetH);

  const frontImg = await prepCard(frontSrc);

  const drawRoundedCard = (
    img: HTMLImageElement,
    boxX: number,
    boxY: number,
    boxW: number,
    boxH: number,
    radius = 18
  ) => {
    const imgAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
    let dw = boxW;
    let dh = dw / imgAspect;
    if (dh > boxH) {
      dh = boxH;
      dw = dh * imgAspect;
    }
    const x = boxX + (boxW - dw) / 2;
    const y = boxY + (boxH - dh) / 2;

    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, dw, dh, radius);
    ctx.clip();
    ctx.drawImage(img, x, y, dw, dh);
    ctx.restore();

    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, dw, dh, radius);
    ctx.stroke();

    if (cutGuides) {
      ctx.save();
      ctx.setLineDash([10, 7]);
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(x - 12, y - 12, dw + 24, dh + 24);
      ctx.restore();
    }
  };

  if (layout === 'passport-8grid') {
    const cols = 2;
    const rows = 4;
    const cellW = 560;
    const cellH = 440;
    const gapX = 110;
    const gapY = 76;
    const startX = (sheetW - (cols * cellW + (cols - 1) * gapX)) / 2;
    const startY = (sheetH - (rows * cellH + (rows - 1) * gapY)) / 2;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = startX + c * (cellW + gapX);
        const y = startY + r * (cellH + gapY);
        drawRoundedCard(frontImg, x, y, cellW, cellH, 8);
      }
    }
  } else if (layout === 'a4-horizontal') {
    const cardW = backSrc ? 1020 : 1280;
    const maxH = 820;
    if (backSrc) {
      const backImg = await prepCard(backSrc);
      const y = (sheetH - maxH) / 2;
      drawRoundedCard(frontImg, 155, y, cardW, maxH);
      drawRoundedCard(backImg, 1305, y, cardW, maxH);
    } else {
      drawRoundedCard(frontImg, (sheetW - cardW) / 2, (sheetH - maxH) / 2, cardW, maxH);
    }
  } else {
    const cardW = layout === 'passport' ? 1220 : 1080;
    const maxCardH = layout === 'passport' ? 880 : 720;
    const fx = (sheetW - cardW) / 2;
    const fy = backSrc ? 330 : (sheetH - maxCardH) / 2;
    drawRoundedCard(frontImg, fx, fy, cardW, maxCardH);

    if (backSrc) {
      const backImg = await prepCard(backSrc);
      drawRoundedCard(backImg, fx, fy + maxCardH + 170, cardW, maxCardH);
    }
  }

  if (options.verificationStamp?.trim()) {
    ctx.save();
    ctx.fillStyle = options.stampColor || '#0f766e';
    ctx.globalAlpha = 0.22;
    ctx.font = '700 58px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.translate(sheetW / 2, sheetH / 2);
    ctx.rotate(-Math.PI / 7);
    ctx.fillText(options.verificationStamp.trim().toUpperCase(), 0, 0);
    ctx.restore();
  }

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.95),
    width: sheetW,
    height: sheetH,
  };
}

/**
 * Stitches multi-page document scans vertically into one seamless HD long-scroll JPG
 * (ideal for WhatsApp/Messenger sharing of multi-page bills or notes).
 */
export async function composeLongScrollImage(
  imageUrls: string[],
  targetWidth = 1440
): Promise<{ blob: Blob; width: number; height: number }> {
  const imgs = await Promise.all(imageUrls.map((u) => loadImage(u)));
  const gap = 14;
  const dims = imgs.map((img) => {
    const h = Math.max(
      120,
      Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * targetWidth)
    );
    return { img, w: targetWidth, h };
  });

  const maxCanvasH = 14000;
  const totalH = Math.min(
    maxCanvasH,
    dims.reduce((acc, d) => acc + d.h, 0) + Math.max(0, dims.length - 1) * gap
  );

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, targetWidth, totalH);

  let y = 0;
  for (const item of dims) {
    if (y >= totalH) break;
    ctx.drawImage(item.img, 0, y, item.w, item.h);
    y += item.h + gap;
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode long image'))),
      'image/jpeg',
      0.93
    );
  });

  return { blob, width: targetWidth, height: totalH };
}

/**
 * Packs 2 pages per landscape A4 sheet (2-up) or 4 pages per portrait A4 sheet (4-up)
 * for printing student lecture notes & cheat sheets while saving paper.
 */
export async function composeNUpSheetImages(
  imageUrls: string[],
  perSheet: 2 | 4
): Promise<Array<{ dataUrl: string; width: number; height: number }>> {
  const imgs = await Promise.all(imageUrls.map((u) => loadImage(u)));
  const sheetW = perSheet === 2 ? 2200 : 1654;
  const sheetH = perSheet === 2 ? 1556 : 2338;
  const cols = 2;
  const rows = perSheet === 2 ? 1 : 2;
  const pad = 54;
  const gap = 36;
  const cellW = (sheetW - pad * 2 - gap * (cols - 1)) / cols;
  const cellH = (sheetH - pad * 2 - gap * (rows - 1)) / rows;

  const sheets: Array<{ dataUrl: string; width: number; height: number }> = [];
  for (let start = 0; start < imgs.length; start += perSheet) {
    const chunk = imgs.slice(start, start + perSheet);
    const canvas = document.createElement('canvas');
    canvas.width = sheetW;
    canvas.height = sheetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sheetW, sheetH);

    chunk.forEach((img, idx) => {
      const col = idx % cols;
      const row = Math.floor(idx / cols);
      const cx = pad + col * (cellW + gap);
      const cy = pad + row * (cellH + gap);

      const ratio = Math.min(cellW / img.naturalWidth, cellH / img.naturalHeight);
      const dw = img.naturalWidth * ratio;
      const dh = img.naturalHeight * ratio;
      const dx = cx + (cellW - dw) / 2;
      const dy = cy + (cellH - dh) / 2;

      ctx.drawImage(img, dx, dy, dw, dh);
      ctx.strokeStyle = '#cbd5e1';
      ctx.lineWidth = 2;
      ctx.strokeRect(dx, dy, dw, dh);
    });

    sheets.push({
      dataUrl: canvas.toDataURL('image/jpeg', 0.94),
      width: sheetW,
      height: sheetH,
    });
  }

  return sheets;
}

/**
 * Crops & resizes any portrait/signature photo to exact portal pixel dimensions
 * (e.g. 300x300 Photo <= 100KB, 300x80 Signature <= 60KB) using JPEG quality binary search.
 */
export async function resizeImageForPortal(
  src: string,
  targetW: number,
  targetH: number,
  maxKb: number,
  mode: 'cover' | 'contain' = 'cover'
): Promise<{
  dataUrl: string;
  blob: Blob;
  width: number;
  height: number;
  sizeBytes: number;
}> {
  const img = await loadImage(src);
  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, targetW, targetH);

  const srcAspect = img.naturalWidth / Math.max(1, img.naturalHeight);
  const dstAspect = targetW / Math.max(1, targetH);

  if (mode === 'cover') {
    let sx = 0;
    let sy = 0;
    let sw = img.naturalWidth;
    let sh = img.naturalHeight;
    if (srcAspect > dstAspect) {
      sw = img.naturalHeight * dstAspect;
      sx = (img.naturalWidth - sw) / 2;
    } else {
      sh = img.naturalWidth / dstAspect;
      sy = (img.naturalHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, targetW, targetH);
  } else {
    const ratio = Math.min(targetW / img.naturalWidth, targetH / img.naturalHeight);
    const dw = img.naturalWidth * ratio;
    const dh = img.naturalHeight * ratio;
    ctx.drawImage(img, (targetW - dw) / 2, (targetH - dh) / 2, dw, dh);
  }

  const maxBytes = maxKb * 1024;
  const toJpegBlob = (q: number) =>
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Encoding failed'))),
        'image/jpeg',
        q
      );
    });

  let bestBlob = await toJpegBlob(0.95);
  if (bestBlob.size > maxBytes) {
    let lo = 0.25;
    let hi = 0.94;
    let candidate = await toJpegBlob(lo);
    if (candidate.size <= maxBytes) {
      bestBlob = candidate;
      for (let i = 0; i < 6; i++) {
        const mid = (lo + hi) / 2;
        const probe = await toJpegBlob(mid);
        if (probe.size <= maxBytes) {
          bestBlob = probe;
          lo = mid;
        } else {
          hi = mid;
        }
      }
    } else {
      bestBlob = candidate;
    }
  }

  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(bestBlob);
  });

  return {
    dataUrl,
    blob: bestBlob,
    width: targetW,
    height: targetH,
    sizeBytes: bestBlob.size,
  };
}

export interface PageOpticalHealth {
  dark: boolean;
  glare: boolean;
  lowContrast: boolean;
  blurry: boolean;
  healthy: boolean;
  issues: string[];
}

/**
 * Inspects a scanned page for uneven shadows, flash glare, low contrast, or blur
 * so Document Doctor can suggest a 1-click optical cleanup.
 */
export async function inspectPageOpticalHealth(
  imageUrl: string
): Promise<PageOpticalHealth> {
  try {
    const img = await loadImage(imageUrl);
    const w = 180;
    const h = Math.max(90, Math.round((img.naturalHeight / Math.max(1, img.naturalWidth)) * w));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { dark: false, glare: false, lowContrast: false, blurry: false, healthy: true, issues: [] };
    }
    ctx.drawImage(img, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const stats = analyzeScanFrameHealth(data, w, h);

    const dark = stats.meanLum < 105;
    const glare = stats.glareRatio > 0.36 && stats.contrastSpread > 120 && stats.meanLum > 228;
    const lowContrast = stats.contrastSpread < 95;
    const blurry = stats.blurScore < 6.5;

    const issues: string[] = [];
    if (dark) issues.push('Dim / shadowy lighting');
    if (lowContrast) issues.push('Low ink contrast');
    if (blurry) issues.push('Soft focus');
    if (glare) issues.push('Overexposed paper');

    return {
      dark,
      glare,
      lowContrast,
      blurry,
      healthy: issues.length === 0,
      issues,
    };
  } catch {
    return { dark: false, glare: false, lowContrast: false, blurry: false, healthy: true, issues: [] };
  }
}

