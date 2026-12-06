export type OfflineOcrLang = 'eng' | 'ben' | 'ben+eng';

export interface OfflineOcrResult {
  text: string;
  confidence: number;
  lang: OfflineOcrLang;
  isLowConfidence: boolean;
}

/**
 * Enhances mobile/paper photos for Tesseract WASM OCR:
 * - Scales small photos up to ~1600px+ (300 DPI equivalent) and caps huge images at 2400px.
 * - Flattens uneven paper illumination & shadows using a fast O(W*H) integral-image local mean.
 * - Stretches ink-stroke contrast against pure white paper while suppressing faint ruled lines/tint.
 */
async function prepareImageForTesseract(src: string): Promise<string> {
  if (typeof document === 'undefined') return src;
  return new Promise<string>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const natW = img.naturalWidth || 800;
        const natH = img.naturalHeight || 1000;
        const longest = Math.max(natW, natH);
        // Upscale low-res snapshots moderately so small Bengali matras & glyphs reach >= 24px height
        const targetLongest = longest < 1400 ? Math.min(1800, longest * 1.6) : Math.min(2400, longest);
        const scale = targetLongest / longest;
        const w = Math.max(64, Math.round(natW * scale));
        const h = Math.max(64, Math.round(natH * scale));

        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const ctx = c.getContext('2d');
        if (!ctx) {
          resolve(src);
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const px = imgData.data;
        const n = w * h;
        const gray = new Float32Array(n);

        // 1. Convert to perceptual luminance (blue pen ink darkens well when red+green weighted)
        for (let i = 0; i < n; i++) {
          const idx = i * 4;
          const r = px[idx];
          const g = px[idx + 1];
          const b = px[idx + 2];
          // Give extra weight to R/G so blue ballpoint ink registers darker than white/ruled paper
          gray[i] = 0.36 * r + 0.50 * g + 0.14 * b;
        }

        // 2. Build 2D summed-area table (Float64) for O(1) local illumination estimate
        const stride = w + 1;
        const integral = new Float64Array((w + 1) * (h + 1));
        for (let y = 1; y <= h; y++) {
          let rowSum = 0;
          const gOffset = (y - 1) * w;
          const iOffset = y * stride;
          const prevOffset = (y - 1) * stride;
          for (let x = 1; x <= w; x++) {
            rowSum += gray[gOffset + x - 1];
            integral[iOffset + x] = integral[prevOffset + x] + rowSum;
          }
        }

        // Window radius ~2% of longest side (good for eliminating phone shadows & paper gradients)
        const rad = Math.max(18, Math.min(48, Math.round(Math.max(w, h) * 0.022)));
        const normalized = new Uint8ClampedArray(n);

        for (let y = 0; y < h; y++) {
          const y1 = Math.max(0, y - rad);
          const y2 = Math.min(h - 1, y + rad);
          const r1 = y1 * stride;
          const r2 = (y2 + 1) * stride;
          const rowOff = y * w;

          for (let x = 0; x < w; x++) {
            const x1 = Math.max(0, x - rad);
            const x2 = Math.min(w - 1, x + rad);
            const area = (x2 - x1 + 1) * (y2 - y1 + 1);
            const sum =
              integral[r2 + x2 + 1] -
              integral[r1 + x2 + 1] -
              integral[r2 + x1] +
              integral[r1 + x1];
            const localMean = Math.max(24, sum / area);

            // Illumination division: push local paper mean to ~236 and darken relative ink strokes
            const ratio = (gray[rowOff + x] / localMean) * 232;
            // Whiten background & faint ruled lines (> 206 -> 255), deepen ink (< 190)
            let out: number;
            if (ratio >= 206) {
              out = 255;
            } else {
              // Gamma-boost dark strokes for crisp LSTM segmentation
              const t = Math.max(0, Math.min(1, ratio / 206));
              out = Math.round(Math.pow(t, 1.45) * 235);
            }
            normalized[rowOff + x] = out;
          }
        }

        // Write normalized monochrome back to RGBA
        for (let i = 0; i < n; i++) {
          const v = normalized[i];
          const idx = i * 4;
          px[idx] = v;
          px[idx + 1] = v;
          px[idx + 2] = v;
          px[idx + 3] = 255;
        }
        ctx.putImageData(imgData, 0, 0);

        resolve(c.toDataURL('image/png'));
      } catch {
        resolve(src);
      }
    };
    img.onerror = () => resolve(src);
    img.src = src;
  });
}

function cleanTesseractNoise(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => {
      if (!line) return false;
      // Drop pure punctuation / stray ruled-line artifacts with zero letters/digits
      const meaningful = line.replace(/[^a-zA-Z0-9\u0980-\u09FF]/g, '');
      return meaningful.length > 0;
    })
    .join('\n')
    .trim();
}

/**
 * Runs 100% client-side WebAssembly OCR via dynamically loaded Tesseract.js.
 * Zero image bytes leave the user's browser — safe for printed docs, IDs & PDFs.
 */
export async function runOfflineWasmOcr(
  imageSrc: string,
  lang: OfflineOcrLang = 'ben+eng',
  onProgress?: (pct: number, status: string) => void
): Promise<OfflineOcrResult> {
  const { createWorker, PSM } = await import('tesseract.js');

  onProgress?.(6, 'Flattening lighting & sharpening ink strokes...');
  const cleanSrc = await prepareImageForTesseract(imageSrc);

  let worker;
  try {
    worker = await createWorker(lang, 1, {
      logger: (m) => {
        if (m && typeof m.progress === 'number') {
          onProgress?.(
            Math.max(12, Math.round(m.progress * 100)),
            m.status || 'Recognizing text...'
          );
        }
      },
    });
  } catch (err) {
    const detail =
      err instanceof Error ? err.message : 'Unable to load offline OCR language pack';
    throw new Error(
      `Offline OCR engine could not initialize (${detail}). Check your internet connection once to cache language data, or retry.`
    );
  }

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: '1',
      user_defined_dpi: '300',
    });
    const result = await worker.recognize(cleanSrc);
    const cleaned = cleanTesseractNoise(result.data?.text || '');
    const confidence = Math.round(result.data?.confidence || 0);
    return {
      text: cleaned,
      confidence,
      lang,
      isLowConfidence: confidence < 62 || cleaned.length < 15,
    };
  } finally {
    await worker.terminate();
  }
}

export function mapLanguageHintToTesseract(hint: string): OfflineOcrLang {
  const lower = (hint || '').toLowerCase();
  if (lower.includes('bengali') && !lower.includes('english')) return 'ben';
  if (lower.includes('english') && !lower.includes('bengali')) return 'eng';
  return 'ben+eng';
}
