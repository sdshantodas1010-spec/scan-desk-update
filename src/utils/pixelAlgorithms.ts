import { Point, ScanFilter } from '../types/scanner';

export function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[pivotRow][col])) {
        pivotRow = row;
      }
    }
    const tmp = M[col];
    M[col] = M[pivotRow];
    M[pivotRow] = tmp;

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-10) {
      continue;
    }

    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row !== col && M[row][col] !== 0) {
        const factor = M[row][col];
        for (let j = col; j <= n; j++) {
          M[row][j] -= factor * M[col][j];
        }
      }
    }
  }

  return M.map((row) => row[n]);
}

export function computeHomography(
  dst: [Point, Point, Point, Point],
  src: [Point, Point, Point, Point]
): number[] {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const x = dst[i].x;
    const y = dst[i].y;
    const u = src[i].x;
    const v = src[i].y;

    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);

    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }

  const h = solveLinearSystem(A, b);
  return [...h, 1];
}

export function warpPixelBuffer(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  outW: number,
  outH: number,
  srcPts: [Point, Point, Point, Point]
): Uint8ClampedArray {
  const dstPts: [Point, Point, Point, Point] = [
    { x: 0, y: 0 },
    { x: outW - 1, y: 0 },
    { x: outW - 1, y: outH - 1 },
    { x: 0, y: outH - 1 },
  ];

  const H = computeHomography(dstPts, srcPts);
  const outData = new Uint8ClampedArray(outW * outH * 4);

  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outW; x++) {
      const denom = H[6] * x + H[7] * y + H[8];
      const sx = (H[0] * x + H[1] * y + H[2]) / denom;
      const sy = (H[3] * x + H[4] * y + H[5]) / denom;

      const outIdx = (y * outW + x) * 4;
      if (sx >= 0 && sx < srcW - 1 && sy >= 0 && sy < srcH - 1) {
        const x0 = sx | 0;
        const y0 = sy | 0;
        const fx = sx - x0;
        const fy = sy - y0;

        const i00 = (y0 * srcW + x0) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + srcW * 4;
        const i11 = i01 + 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        outData[outIdx] =
          srcData[i00] * w00 +
          srcData[i10] * w10 +
          srcData[i01] * w01 +
          srcData[i11] * w11;
        outData[outIdx + 1] =
          srcData[i00 + 1] * w00 +
          srcData[i10 + 1] * w10 +
          srcData[i01 + 1] * w01 +
          srcData[i11 + 1] * w11;
        outData[outIdx + 2] =
          srcData[i00 + 2] * w00 +
          srcData[i10 + 2] * w10 +
          srcData[i01 + 2] * w01 +
          srcData[i11 + 2] * w11;
        outData[outIdx + 3] = 255;
      } else {
        outData[outIdx] = 255;
        outData[outIdx + 1] = 255;
        outData[outIdx + 2] = 255;
        outData[outIdx + 3] = 255;
      }
    }
  }

  return outData;
}

function buildChannelIntegral(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  channelOffset: number
): Float64Array {
  const integral = new Float64Array((w + 1) * (h + 1));
  const stride = w + 1;
  for (let y = 1; y <= h; y++) {
    let rowSum = 0;
    const srcRow = (y - 1) * w;
    const dstRow = y * stride;
    const prevRow = (y - 1) * stride;
    for (let x = 1; x <= w; x++) {
      const idx = (srcRow + (x - 1)) * 4;
      const val =
        channelOffset === -1
          ? 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2]
          : data[idx + channelOffset];
      rowSum += val;
      integral[dstRow + x] = integral[prevRow + x] + rowSum;
    }
  }
  return integral;
}

function queryWindowMean(
  integral: Float64Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number
): number {
  const x1 = Math.max(0, cx - radius);
  const y1 = Math.max(0, cy - radius);
  const x2 = Math.min(w, cx + radius + 1);
  const y2 = Math.min(h, cy + radius + 1);
  const stride = w + 1;
  const sum =
    integral[y2 * stride + x2] -
    integral[y1 * stride + x2] -
    integral[y2 * stride + x1] +
    integral[y1 * stride + x1];
  return sum / Math.max(1, (x2 - x1) * (y2 - y1));
}

function applyUnsharpMask(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  amount = 0.6
): void {
  const src = new Uint8ClampedArray(data);
  const threshold = 7; // Skip subtle sensor grain on flat white paper
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const center = src[idx + c];
        const blur =
          (src[((y - 1) * w + x) * 4 + c] +
            src[((y + 1) * w + x) * 4 + c] +
            src[(y * w + (x - 1)) * 4 + c] +
            src[(y * w + (x + 1)) * 4 + c] +
            center * 2) /
          6;
        const diff = center - blur;
        if (Math.abs(diff) > threshold) {
          data[idx + c] = clampByte(center + diff * amount);
        }
      }
    }
  }
}

export function runCoreFilterOnPixelBuffer(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  filter: ScanFilter,
  brightness: number,
  contrast: number,
  sharpness = 25
): void {
  const needsPixelPass =
    filter !== 'original' || brightness !== 0 || contrast !== 0 || sharpness > 0;
  if (!needsPixelPass) return;

  const radius = Math.max(18, Math.round(Math.min(w, h) * 0.048));
  const smallRadius = Math.max(10, Math.round(Math.min(w, h) * 0.022));

  const lumIntegral =
    filter === 'magic' ||
    filter === 'bw' ||
    filter === 'clear' ||
    filter === 'grayscale' ||
    filter === 'deshadow'
      ? buildChannelIntegral(data, w, h, -1)
      : null;

  const rIntegral =
    filter === 'magic' || filter === 'clear' || filter === 'deshadow'
      ? buildChannelIntegral(data, w, h, 0)
      : null;
  const gIntegral =
    filter === 'magic' || filter === 'clear' || filter === 'deshadow'
      ? buildChannelIntegral(data, w, h, 1)
      : null;
  const bIntegral =
    filter === 'magic' || filter === 'clear' || filter === 'deshadow'
      ? buildChannelIntegral(data, w, h, 2)
      : null;

  const bOffset = brightness * 1.4;
  const cFactor =
    (259 * (contrast * 1.6 + 255)) / (255 * (259 - contrast * 1.6));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let r = data[i];
      let g = data[i + 1];
      let b = data[i + 2];

      if (filter === 'magic' && rIntegral && gIntegral && bIntegral && lumIntegral) {
        const bgR = Math.max(68, queryWindowMean(rIntegral, w, h, x, y, radius));
        const bgG = Math.max(68, queryWindowMean(gIntegral, w, h, x, y, radius));
        const bgB = Math.max(68, queryWindowMean(bIntegral, w, h, x, y, radius));

        let nr = (r / bgR) * 253;
        let ng = (g / bgG) * 253;
        let nb = (b / bgB) * 253;

        const maxC = Math.max(nr, ng, nb);
        const minC = Math.min(nr, ng, nb);
        const sat = maxC - minC;
        const l = 0.299 * nr + 0.587 * ng + 0.114 * nb;

        // Clean uncolored paper creases/grain to crisp white while preserving stamps & colored ink
        if (l > 214 && sat < 34) {
          nr = 255;
          ng = 255;
          nb = 255;
        } else if (l < 196) {
          const inkGain = Math.max(0.22, Math.pow(l / 198, 1.18));
          nr *= inkGain;
          ng *= inkGain;
          nb *= inkGain;
          const avg = (nr + ng + nb) / 3;
          const chromaBoost = sat > 22 ? 1.48 : 1.15;
          nr = avg + (nr - avg) * chromaBoost;
          ng = avg + (ng - avg) * chromaBoost;
          nb = avg + (nb - avg) * chromaBoost;
        }
        r = clampByte(nr);
        g = clampByte(ng);
        b = clampByte(nb);
      } else if (filter === 'bw' && lumIntegral) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const localMean = queryWindowMean(lumIntegral, w, h, x, y, smallRadius);
        const macroMean = queryWindowMean(lumIntegral, w, h, x, y, radius);
        const ref = localMean * 0.72 + macroMean * 0.28;
        const ratio = lum / Math.max(18, ref);
        // Smooth anti-aliased Sauvola-like ramp preserves thin strokes & cursive ink
        const bin =
          ratio < 0.82
            ? 10
            : ratio > 0.94
            ? 255
            : clampByte(((ratio - 0.82) / 0.12) * 245 + 10);
        r = bin;
        g = bin;
        b = bin;
      } else if (filter === 'clear' && rIntegral && gIntegral && bIntegral) {
        const bgR = Math.max(85, queryWindowMean(rIntegral, w, h, x, y, radius));
        const bgG = Math.max(85, queryWindowMean(gIntegral, w, h, x, y, radius));
        const bgB = Math.max(85, queryWindowMean(bIntegral, w, h, x, y, radius));
        const mix = 0.58;
        const nr = r * (1 - mix) + (r / bgR) * 250 * mix;
        const ng = g * (1 - mix) + (g / bgG) * 250 * mix;
        const nb = b * (1 - mix) + (b / bgB) * 250 * mix;
        r = clampByte((nr - 128) * 1.14 + 133);
        g = clampByte((ng - 128) * 1.14 + 133);
        b = clampByte((nb - 128) * 1.14 + 133);
      } else if (filter === 'grayscale' && lumIntegral) {
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const localBg = Math.max(65, queryWindowMean(lumIntegral, w, h, x, y, radius));
        const norm = (lum / localBg) * 250;
        const crisp = norm > 222 ? 255 : clampByte((norm - 128) * 1.36 + 128);
        r = crisp;
        g = crisp;
        b = crisp;
      } else if (filter === 'deshadow' && rIntegral && gIntegral && bIntegral) {
        // Dual-scale shadow illumination elimination
        const fineR = queryWindowMean(rIntegral, w, h, x, y, smallRadius);
        const fineG = queryWindowMean(gIntegral, w, h, x, y, smallRadius);
        const fineB = queryWindowMean(bIntegral, w, h, x, y, smallRadius);
        const wideR = queryWindowMean(rIntegral, w, h, x, y, radius);
        const wideG = queryWindowMean(gIntegral, w, h, x, y, radius);
        const wideB = queryWindowMean(bIntegral, w, h, x, y, radius);

        const bgR = Math.max(52, fineR * 0.65 + wideR * 0.35);
        const bgG = Math.max(52, fineG * 0.65 + wideG * 0.35);
        const bgB = Math.max(52, fineB * 0.65 + wideB * 0.35);
        const nr = (r / bgR) * 255;
        const ng = (g / bgG) * 255;
        const nb = (b / bgB) * 255;
        const lum = 0.299 * nr + 0.587 * ng + 0.114 * nb;
        const boost = lum > 208 ? 255 : lum < 176 ? lum * 0.7 : lum;
        const scale = lum > 1 ? boost / lum : 1;
        r = clampByte(nr * scale);
        g = clampByte(ng * scale);
        b = clampByte(nb * scale);
      }

      if (brightness !== 0 || contrast !== 0) {
        r = clampByte(cFactor * (r + bOffset - 128) + 128);
        g = clampByte(cFactor * (g + bOffset - 128) + 128);
        b = clampByte(cFactor * (b + bOffset - 128) + 128);
      }

      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }

  if (filter !== 'original' && sharpness > 0) {
    const amount =
      filter === 'bw'
        ? 0.28
        : filter === 'deshadow'
        ? 0.82
        : Math.min(0.95, (sharpness / 100) * 1.15);
    applyUnsharpMask(data, w, h, amount);
  }
}

export interface BookSpineOptions {
  axis?: 'vertical' | 'horizontal';
  spineRatio?: number;
  flattenShadow?: boolean;
  dewarpStrength?: number; // 0 = off, 0.35 = gentle, 0.7 = medium
}

export interface BookSplitDefaults {
  axis: 'vertical' | 'horizontal';
  splitRatio: number;
  trimBounds: { left: number; top: number; right: number; bottom: number };
}

/**
 * Estimates smart initial trimBounds and center spine split ratio without clipping text.
 */
export function estimateBookSplitDefaults(
  data: Uint8ClampedArray,
  w: number,
  h: number
): BookSplitDefaults {
  const axis: 'vertical' | 'horizontal' = w >= h * 0.92 ? 'vertical' : 'horizontal';
  let left = 0;
  let top = 0;
  let right = 1;
  let bottom = 1;

  // Estimate outer border brightness; only suggest trim if clear dark desk border surrounds book
  if (w >= 48 && h >= 48) {
    const lum = (x: number, y: number) => {
      const i = (y * w + x) * 4;
      return 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    };
    let borderSum = 0;
    let borderCnt = 0;
    for (let x = 0; x < w; x += 2) {
      borderSum += lum(x, 1) + lum(x, h - 2);
      borderCnt += 2;
    }
    let centerSum = 0;
    let centerCnt = 0;
    for (let y = Math.floor(h * 0.25); y < Math.floor(h * 0.75); y += 3) {
      for (let x = Math.floor(w * 0.25); x < Math.floor(w * 0.75); x += 3) {
        centerSum += lum(x, y);
        centerCnt++;
      }
    }
    const borderAvg = borderSum / Math.max(1, borderCnt);
    const centerAvg = centerSum / Math.max(1, centerCnt);

    if (centerAvg - borderAvg > 38) {
      const paperThresh = borderAvg + (centerAvg - borderAvg) * 0.42;
      const rowAvg = (y: number) => {
        let s = 0;
        let c = 0;
        for (let x = Math.floor(w * 0.15); x < Math.floor(w * 0.85); x += 2) {
          s += lum(x, y);
          c++;
        }
        return s / Math.max(1, c);
      };
      const colAvg = (x: number) => {
        let s = 0;
        let c = 0;
        for (let y = Math.floor(h * 0.15); y < Math.floor(h * 0.85); y += 2) {
          s += lum(x, y);
          c++;
        }
        return s / Math.max(1, c);
      };

      let lx = 0;
      while (lx < w * 0.22 && colAvg(lx) < paperThresh) lx++;
      let rx = w - 1;
      while (rx > w * 0.78 && colAvg(rx) < paperThresh) rx--;
      let ty = 0;
      while (ty < h * 0.22 && rowAvg(ty) < paperThresh) ty++;
      let by = h - 1;
      while (by > h * 0.78 && rowAvg(by) < paperThresh) by--;

      if (rx - lx > w * 0.55 && by - ty > h * 0.55) {
        left = Math.max(0, (lx - 2) / w);
        right = Math.min(1, (rx + 2) / w);
        top = Math.max(0, (ty - 2) / h);
        bottom = Math.min(1, (by + 2) / h);
      }
    }
  }

  // Locate spine valley within trimmed region (bias cleanly toward true midpoint 0.5)
  const bx0 = Math.floor(left * w);
  const bx1 = Math.ceil(right * w);
  const by0 = Math.floor(top * h);
  const by1 = Math.ceil(bottom * h);
  const bw = Math.max(10, bx1 - bx0);
  const bh = Math.max(10, by1 - by0);

  let splitRatio = 0.5;
  if (axis === 'vertical') {
    const profile = new Float32Array(bw);
    const stepY = Math.max(1, Math.floor(bh / 80));
    for (let x = 0; x < bw; x++) {
      let s = 0;
      let c = 0;
      for (let y = by0 + Math.floor(bh * 0.1); y < by0 + Math.floor(bh * 0.9); y += stepY) {
        const i = (y * w + (bx0 + x)) * 4;
        s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        c++;
      }
      profile[x] = s / Math.max(1, c);
    }
    let bestX = Math.floor(bw * 0.5);
    let bestScore = Infinity;
    const minX = Math.floor(bw * 0.34);
    const maxX = Math.ceil(bw * 0.66);
    for (let x = minX; x <= maxX; x++) {
      let winSum = 0;
      let winCnt = 0;
      for (let k = -3; k <= 3; k++) {
        const nx = x + k;
        if (nx >= 0 && nx < bw) {
          winSum += profile[nx];
          winCnt++;
        }
      }
      const avg = winSum / Math.max(1, winCnt);
      // Strong quadratic bias toward center 0.5 unless clear gutter dip exists
      const distNorm = Math.abs(x - bw * 0.5) / Math.max(1, bw);
      const score = avg + distNorm * distNorm * 180;
      if (score < bestScore) {
        bestScore = score;
        bestX = x;
      }
    }
    splitRatio = Math.max(0.2, Math.min(0.8, bestX / Math.max(1, bw)));
  } else {
    const profile = new Float32Array(bh);
    const stepX = Math.max(1, Math.floor(bw / 80));
    for (let y = 0; y < bh; y++) {
      let s = 0;
      let c = 0;
      for (let x = bx0 + Math.floor(bw * 0.1); x < bx0 + Math.floor(bw * 0.9); x += stepX) {
        const i = ((by0 + y) * w + x) * 4;
        s += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
        c++;
      }
      profile[y] = s / Math.max(1, c);
    }
    let bestY = Math.floor(bh * 0.5);
    let bestScore = Infinity;
    const minY = Math.floor(bh * 0.34);
    const maxY = Math.ceil(bh * 0.66);
    for (let y = minY; y <= maxY; y++) {
      let winSum = 0;
      let winCnt = 0;
      for (let k = -3; k <= 3; k++) {
        const ny = y + k;
        if (ny >= 0 && ny < bh) {
          winSum += profile[ny];
          winCnt++;
        }
      }
      const avg = winSum / Math.max(1, winCnt);
      const distNorm = Math.abs(y - bh * 0.5) / Math.max(1, bh);
      const score = avg + distNorm * distNorm * 180;
      if (score < bestScore) {
        bestScore = score;
        bestY = y;
      }
    }
    splitRatio = Math.max(0.2, Math.min(0.8, bestY / Math.max(1, bh)));
  }

  return { axis, splitRatio, trimBounds: { left, top, right, bottom } };
}

/**
 * Spine-Aware Flattener & Optional Gentle Cylindrical Dewarp:
 * Respects manual/detected splitRatio & axis so flat or asymmetric book spreads
 * never warp or clip off margin text.
 */
export function detectBookSpineAndFlatten(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  options: BookSpineOptions = {}
): { spineX: number; spinePos: number } {
  const axis = options.axis ?? 'vertical';
  const flattenShadow = options.flattenShadow ?? true;
  const dewarpStrength = Math.max(0, Math.min(1, options.dewarpStrength ?? 0.32));
  const span = axis === 'vertical' ? w : h;
  const ortho = axis === 'vertical' ? h : w;

  const lineLum = new Float32Array(span);
  const stepO = Math.max(2, Math.floor(ortho / 160));
  const oStart = Math.floor(ortho * 0.1);
  const oEnd = Math.floor(ortho * 0.9);

  for (let p = 0; p < span; p++) {
    let sum = 0;
    let cnt = 0;
    for (let o = oStart; o < oEnd; o += stepO) {
      const idx = axis === 'vertical' ? (o * w + p) * 4 : (p * w + o) * 4;
      sum += 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
      cnt++;
    }
    lineLum[p] = sum / Math.max(1, cnt);
  }

  let spinePos =
    typeof options.spineRatio === 'number'
      ? Math.max(24, Math.min(span - 24, Math.round(span * options.spineRatio)))
      : Math.floor(span / 2);

  if (typeof options.spineRatio !== 'number') {
    const startP = Math.max(20, Math.floor(span * 0.36));
    const endP = Math.min(span - 20, Math.floor(span * 0.64));
    let minScore = Infinity;
    const halfWin = Math.max(4, Math.round(span * 0.008));
    for (let p = startP; p <= endP; p++) {
      let winSum = 0;
      let winCnt = 0;
      for (let k = -halfWin; k <= halfWin; k++) {
        const np = p + k;
        if (np >= 0 && np < span) {
          winSum += lineLum[np];
          winCnt++;
        }
      }
      const avg = winSum / Math.max(1, winCnt);
      const distNorm = Math.abs(p - span * 0.5) / Math.max(1, span);
      const score = avg + distNorm * distNorm * 160;
      if (score < minScore) {
        minScore = score;
        spinePos = p;
      }
    }
  }

  // Estimate flat paper luminance on left & right wings outside central gutter zone
  let wingSum = 0;
  let wingCnt = 0;
  for (let p = Math.floor(span * 0.14); p < Math.floor(span * 0.32); p++) {
    wingSum += lineLum[p];
    wingCnt++;
  }
  for (let p = Math.floor(span * 0.68); p < Math.floor(span * 0.86); p++) {
    wingSum += lineLum[p];
    wingCnt++;
  }
  const targetLum = wingCnt > 0 ? wingSum / wingCnt : 220;
  const spineDarkness = Math.max(0, targetLum - lineLum[spinePos]);
  const curveRatio = Math.min(1, spineDarkness / 100);

  // Flatten gutter shadow & book crease illumination smoothly within +-15% of spinePos
  if (flattenShadow && spineDarkness > 8) {
    const gutterRadius = Math.max(20, Math.floor(span * 0.15));
    for (
      let p = Math.max(0, spinePos - gutterRadius);
      p < Math.min(span, spinePos + gutterRadius);
      p++
    ) {
      const dist = Math.abs(p - spinePos);
      const localLum = Math.max(38, lineLum[p]);
      if (localLum >= targetLum) continue;
      const falloff = Math.cos((dist / gutterRadius) * (Math.PI / 2));
      const rawGain = Math.min(1.95, targetLum / localLum);
      const gain = 1 + (rawGain - 1) * falloff * 0.88;
      if (gain <= 1.01) continue;

      for (let o = 0; o < ortho; o++) {
        const idx = axis === 'vertical' ? (o * w + p) * 4 : (p * w + o) * 4;
        data[idx] = clampByte(data[idx] * gain);
        data[idx + 1] = clampByte(data[idx + 1] * gain);
        data[idx + 2] = clampByte(data[idx + 2] * gain);
      }
    }
  }

  // Optional gentle cylindrical mesh dewarp (only activates meaningfully when curvature exists)
  if (dewarpStrength > 0.02 && curveRatio > 0.08 && axis === 'vertical') {
    const srcCopy = new Uint8ClampedArray(data);
    const dewarpRadius = Math.max(20, Math.floor(w * 0.14));
    const maxShiftY = Math.max(1, Math.round(h * (0.004 + curveRatio * 0.011) * dewarpStrength));
    const maxHorizontalStretch = 0.042 * curveRatio * dewarpStrength;

    for (
      let x = Math.max(1, spinePos - dewarpRadius);
      x < Math.min(w - 1, spinePos + dewarpRadius);
      x++
    ) {
      const signedOffset = x - spinePos;
      const u = Math.abs(signedOffset) / dewarpRadius;
      const weight = Math.pow(Math.cos(u * (Math.PI / 2)), 1.5);
      if (weight < 0.02) continue;

      const sign = signedOffset >= 0 ? 1 : -1;
      const sxFloat = Math.max(
        0,
        Math.min(w - 1.001, x - sign * weight * dewarpRadius * maxHorizontalStretch * (1 - u))
      );
      const x0 = sxFloat | 0;
      const fx = sxFloat - x0;
      const x1 = Math.min(w - 1, x0 + 1);

      for (let y = 0; y < h; y++) {
        const vNorm = (y / Math.max(1, h - 1)) * 2 - 1;
        const sy = Math.max(0, Math.min(h - 1.001, y - vNorm * maxShiftY * weight));
        const y0 = sy | 0;
        const fy = sy - y0;
        const y1 = Math.min(h - 1, y0 + 1);

        const i00 = (y0 * w + x0) * 4;
        const i10 = (y0 * w + x1) * 4;
        const i01 = (y1 * w + x0) * 4;
        const i11 = (y1 * w + x1) * 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        const idxDst = (y * w + x) * 4;
        data[idxDst] = srcCopy[i00] * w00 + srcCopy[i10] * w10 + srcCopy[i01] * w01 + srcCopy[i11] * w11;
        data[idxDst + 1] =
          srcCopy[i00 + 1] * w00 + srcCopy[i10 + 1] * w10 + srcCopy[i01 + 1] * w01 + srcCopy[i11 + 1] * w11;
        data[idxDst + 2] =
          srcCopy[i00 + 2] * w00 + srcCopy[i10 + 2] * w10 + srcCopy[i01 + 2] * w01 + srcCopy[i11 + 2] * w11;
      }
    }
  }

  return { spineX: spinePos, spinePos };
}

/**
 * Sobel Gradient + Chroma/Luminance Hybrid Quadrilateral Paper Detector:
 * Combines border desk tone modeling with Sobel edge response so white sheets on
 * bright/neutral tables still produce reliable 4-corner coordinates.
 */
export function detectHybridPaperCorners(
  data: Uint8ClampedArray,
  w: number,
  h: number
): { corners: [Point, Point, Point, Point]; confidence: number } {
  const fallback: [Point, Point, Point, Point] = [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
  ];
  if (w < 24 || h < 24) {
    return { corners: fallback, confidence: 0 };
  }

  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; p < w * h; p++, i += 4) {
    lum[p] = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  }

  // Sample outer frame desk background color
  let bgR = 0;
  let bgG = 0;
  let bgB = 0;
  let bgLum = 0;
  let bgCount = 0;
  for (let x = 0; x < w; x++) {
    for (const y of [1, 2, h - 3, h - 2]) {
      const i = (y * w + x) * 4;
      bgR += data[i];
      bgG += data[i + 1];
      bgB += data[i + 2];
      bgLum += lum[y * w + x];
      bgCount++;
    }
  }
  for (let y = 0; y < h; y++) {
    for (const x of [1, 2, w - 3, w - 2]) {
      const i = (y * w + x) * 4;
      bgR += data[i];
      bgG += data[i + 1];
      bgB += data[i + 2];
      bgLum += lum[y * w + x];
      bgCount++;
    }
  }
  bgR /= Math.max(1, bgCount);
  bgG /= Math.max(1, bgCount);
  bgB /= Math.max(1, bgCount);
  bgLum /= Math.max(1, bgCount);

  // Build hybrid foreground mask (luminance separation + Sobel edge magnitude interior fill)
  const mask = new Uint8Array(w * h);
  let hitCount = 0;

  for (let y = 3; y < h - 3; y++) {
    for (let x = 3; x < w - 3; x++) {
      const p = y * w + x;
      const i = p * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      const l = lum[p];
      const colorDist = Math.abs(r - bgR) + Math.abs(g - bgG) + Math.abs(b - bgB);
      const sat = Math.max(r, g, b) - Math.min(r, g, b);

      // Sobel 3x3 edge gradient magnitude
      const gx =
        -lum[(y - 1) * w + (x - 1)] +
        lum[(y - 1) * w + (x + 1)] -
        2 * lum[y * w + (x - 1)] +
        2 * lum[y * w + (x + 1)] -
        lum[(y + 1) * w + (x - 1)] +
        lum[(y + 1) * w + (x + 1)];
      const gy =
        -lum[(y - 1) * w + (x - 1)] -
        2 * lum[(y - 1) * w + x] -
        lum[(y - 1) * w + (x + 1)] +
        lum[(y + 1) * w + (x - 1)] +
        2 * lum[(y + 1) * w + x] +
        lum[(y + 1) * w + (x + 1)];
      const grad = Math.abs(gx) + Math.abs(gy);

      const isBrightPaper = l > bgLum + 18 && sat < 60;
      const isDistinctCard = colorDist > 75 && l > 95;
      const isStrongEdgeOnPaper = grad > 110 && l > Math.max(105, bgLum - 12);

      if (isBrightPaper || isDistinctCard || isStrongEdgeOnPaper) {
        mask[p] = 1;
        hitCount++;
      }
    }
  }

  const coverage = hitCount / (w * h);
  if (coverage < 0.08 || coverage > 0.94) {
    return { corners: fallback, confidence: 0 };
  }

  let nwScore = Infinity;
  let seScore = -Infinity;
  let neScore = -Infinity;
  let swScore = Infinity;

  let nwPt: Point = fallback[0];
  let nePt: Point = fallback[1];
  let sePt: Point = fallback[2];
  let swPt: Point = fallback[3];
  let validCount = 0;

  for (let y = 4; y < h - 4; y++) {
    for (let x = 4; x < w - 4; x++) {
      const idx = y * w + x;
      if (!mask[idx]) continue;
      const neighbors =
        mask[idx - 1] +
        mask[idx + 1] +
        mask[idx - w] +
        mask[idx + w] +
        mask[idx - w - 1] +
        mask[idx - w + 1] +
        mask[idx + w - 1] +
        mask[idx + w + 1];
      if (neighbors < 4) continue;

      validCount++;
      const s1 = x + y;
      const s2 = x - y;

      if (s1 < nwScore) {
        nwScore = s1;
        nwPt = { x: x / w, y: y / h };
      }
      if (s1 > seScore) {
        seScore = s1;
        sePt = { x: x / w, y: y / h };
      }
      if (s2 > neScore) {
        neScore = s2;
        nePt = { x: x / w, y: y / h };
      }
      if (s2 < swScore) {
        swScore = s2;
        swPt = { x: x / w, y: y / h };
      }
    }
  }

  if (validCount < w * h * 0.06) {
    return { corners: fallback, confidence: 0 };
  }

  // Quadrilateral area sanity check (prevent collapsed or twisted corners)
  const topW = nePt.x - nwPt.x;
  const botW = sePt.x - swPt.x;
  const leftH = swPt.y - nwPt.y;
  const rightH = sePt.y - nePt.y;
  if (topW < 0.18 || botW < 0.18 || leftH < 0.18 || rightH < 0.18) {
    return { corners: fallback, confidence: 0 };
  }

  const clamp = (v: number) => Math.max(0.01, Math.min(0.99, v));
  const corners: [Point, Point, Point, Point] = [
    { x: clamp(nwPt.x - 0.008), y: clamp(nwPt.y - 0.008) },
    { x: clamp(nePt.x + 0.008), y: clamp(nePt.y - 0.008) },
    { x: clamp(sePt.x + 0.008), y: clamp(sePt.y + 0.008) },
    { x: clamp(swPt.x - 0.008), y: clamp(swPt.y + 0.008) },
  ];

  return {
    corners,
    confidence: Math.min(1, validCount / (w * h * 0.4)),
  };
}

/**
 * Evaluates frame lighting, glare spots, contrast spread, and Laplacian focus sharpness
 * for live Camera HUD feedback & Document Quality Doctor warnings.
 */
export function analyzeScanFrameHealth(
  data: Uint8ClampedArray,
  w: number,
  h: number
): {
  meanLum: number;
  glareRatio: number;
  blurScore: number;
  contrastSpread: number;
} {
  const total = Math.max(1, w * h);
  const lum = new Float32Array(w * h);
  let sum = 0;
  let glareCount = 0;
  let minL = 255;
  let maxL = 0;

  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    lum[p] = l;
    sum += l;
    if (l > 249) glareCount++;
    if (l < minL) minL = l;
    if (l > maxL) maxL = l;
  }

  let lapSum = 0;
  let lapCount = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const p = y * w + x;
      const lap = Math.abs(
        lum[p - w] + lum[p + w] + lum[p - 1] + lum[p + 1] - 4 * lum[p]
      );
      lapSum += lap;
      lapCount++;
    }
  }

  return {
    meanLum: sum / total,
    glareRatio: glareCount / total,
    blurScore: lapSum / Math.max(1, lapCount),
    contrastSpread: maxL - minL,
  };
}
