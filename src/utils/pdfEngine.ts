import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { degrees, PDFDocument, rgb, StandardFonts } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ScanDocument } from '../types/scanner';
import { loadImage } from './imageProcessing';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export interface PdfExportOptions {
  pageSize: 'a4' | 'letter' | 'fit';
  quality: 'high' | 'medium' | 'compact';
  marginMm: number;
  password?: string;
  includePageNumbers?: boolean;
  searchablePdf?: boolean;
  targetSizeKb?: number;
}

interface LoadedUnicodeFonts {
  bengaliBase64: string | null;
  latinBase64: string | null;
}

let cachedBengaliFontPromise: Promise<string | null> | null = null;
let cachedLatinFontPromise: Promise<string | null> | null = null;

async function fetchFontAsBase64(url: string): Promise<string | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const buf = await res.arrayBuffer();
    if (buf.byteLength < 1000) return null;
    const bytes = new Uint8Array(buf);
    let binary = '';
    const CHUNK = 0x8000;
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const sub = bytes.subarray(i, i + CHUNK);
      binary += String.fromCharCode.apply(null, Array.from(sub));
    }
    return btoa(binary);
  } catch {
    return null;
  }
}

function getBengaliFontBase64(): Promise<string | null> {
  if (!cachedBengaliFontPromise) {
    cachedBengaliFontPromise = fetchFontAsBase64('/fonts/NotoSansBengali-Regular.ttf');
  }
  return cachedBengaliFontPromise;
}

function getLatinFontBase64(): Promise<string | null> {
  if (!cachedLatinFontPromise) {
    cachedLatinFontPromise = fetchFontAsBase64('/fonts/DejaVuSans.ttf');
  }
  return cachedLatinFontPromise;
}

async function prepareUnicodeFontsForDocument(
  doc: ScanDocument,
  searchable: boolean | undefined
): Promise<LoadedUnicodeFonts> {
  if (!searchable) {
    return { bengaliBase64: null, latinBase64: null };
  }
  const combinedText = doc.pages.map((p) => p.ocrText || '').join('\n');
  if (!combinedText.trim()) {
    return { bengaliBase64: null, latinBase64: null };
  }

  const hasBengali = /[\u0980-\u09FF]/.test(combinedText);
  const hasExtendedUnicode = /[^\x20-\x7E\n\r\t]/.test(combinedText);

  const [bengaliBase64, latinBase64] = await Promise.all([
    hasBengali ? getBengaliFontBase64() : Promise.resolve(null),
    hasExtendedUnicode ? getLatinFontBase64() : Promise.resolve(null),
  ]);

  return { bengaliBase64, latinBase64 };
}

function registerUnicodeFontsOnPdf(pdf: jsPDF, fonts: LoadedUnicodeFonts): {
  hasBengali: boolean;
  hasLatin: boolean;
} {
  let hasBengali = false;
  let hasLatin = false;

  if (fonts.bengaliBase64) {
    try {
      pdf.addFileToVFS('NotoSansBengali-Regular.ttf', fonts.bengaliBase64);
      pdf.addFont('NotoSansBengali-Regular.ttf', 'NotoSansBengali', 'normal');
      hasBengali = true;
    } catch {
      hasBengali = false;
    }
  }

  if (fonts.latinBase64) {
    try {
      pdf.addFileToVFS('DejaVuSans.ttf', fonts.latinBase64);
      pdf.addFont('DejaVuSans.ttf', 'DejaVuSans', 'normal');
      hasLatin = true;
    } catch {
      hasLatin = false;
    }
  }

  return { hasBengali, hasLatin };
}

function getJpegQuality(q: PdfExportOptions['quality']): number {
  if (q === 'high') return 0.94;
  if (q === 'medium') return 0.76;
  return 0.52;
}

function encodeImageScaledJpeg(
  img: HTMLImageElement,
  quality: number,
  scaleRatio = 1
): { dataUrl: string; width: number; height: number } {
  const w = Math.max(120, Math.round(img.naturalWidth * scaleRatio));
  const h = Math.max(120, Math.round(img.naturalHeight * scaleRatio));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);
  return {
    dataUrl: canvas.toDataURL('image/jpeg', quality),
    width: w,
    height: h,
  };
}

function buildPdfBlobFromPreloadedImages(
  doc: ScanDocument,
  images: HTMLImageElement[],
  options: PdfExportOptions,
  loadedFonts: LoadedUnicodeFonts,
  jpegQuality: number,
  scaleRatio: number
): Blob {
  const password = options.password?.trim() || '';
  const encryption = password
    ? {
        userPassword: password,
        ownerPassword: password,
        userPermissions: ['print', 'copy', 'modify', 'annot-forms'] as (
          | 'print'
          | 'modify'
          | 'copy'
          | 'annot-forms'
        )[],
      }
    : undefined;

  let registeredFonts = { hasBengali: false, hasLatin: false };
  let pdf: jsPDF | null = null;
  const total = doc.pages.length;

  for (let i = 0; i < total; i++) {
    const page = doc.pages[i];
    const { dataUrl, width, height } = encodeImageScaledJpeg(
      images[i],
      jpegQuality,
      scaleRatio
    );
    const isLandscape = width > height;

    if (options.pageSize === 'fit') {
      const pxToMm = 25.4 / (150 * scaleRatio);
      const wMm = Math.max(40, width * pxToMm);
      const hMm = Math.max(40, height * pxToMm);
      if (!pdf) {
        pdf = new jsPDF({
          orientation: isLandscape ? 'landscape' : 'portrait',
          unit: 'mm',
          format: [wMm, hMm],
          encryption,
        });
        registeredFonts = registerUnicodeFontsOnPdf(pdf, loadedFonts);
      } else {
        pdf.addPage([wMm, hMm], isLandscape ? 'landscape' : 'portrait');
      }
      pdf.addImage(dataUrl, 'JPEG', 0, 0, wMm, hMm, undefined, 'FAST');
      if (options.searchablePdf && page.ocrText?.trim()) {
        embedSearchableTextLayer(
          pdf,
          page.ocrText,
          4,
          8,
          wMm - 8,
          hMm - 16,
          registeredFonts
        );
      }
      if (options.includePageNumbers) {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(100, 116, 139);
        pdf.text(`${i + 1} / ${total}`, wMm / 2, hMm - 4, { align: 'center' });
      }
    } else {
      const format = options.pageSize;
      const orientation = isLandscape ? 'landscape' : 'portrait';
      if (!pdf) {
        pdf = new jsPDF({ orientation, unit: 'mm', format, encryption });
        registeredFonts = registerUnicodeFontsOnPdf(pdf, loadedFonts);
      } else {
        pdf.addPage(format, orientation);
      }

      const pageW = pdf.internal.pageSize.getWidth();
      const pageH = pdf.internal.pageSize.getHeight();
      const bottomReserve = options.includePageNumbers ? 6 : 0;
      const availW = pageW - options.marginMm * 2;
      const availH = pageH - options.marginMm * 2 - bottomReserve;
      const ratio = Math.min(availW / width, availH / height);
      const drawW = width * ratio;
      const drawH = height * ratio;
      const x = (pageW - drawW) / 2;
      const y = (pageH - bottomReserve - drawH) / 2;

      pdf.addImage(dataUrl, 'JPEG', x, y, drawW, drawH, undefined, 'FAST');

      if (options.searchablePdf && page.ocrText?.trim()) {
        embedSearchableTextLayer(
          pdf,
          page.ocrText,
          x + 2,
          y + 4,
          drawW - 4,
          drawH - 8,
          registeredFonts
        );
      }

      if (options.includePageNumbers) {
        pdf.setFont('helvetica', 'normal');
        pdf.setFontSize(9);
        pdf.setTextColor(100, 116, 139);
        pdf.text(`Page ${i + 1} of ${total}`, pageW / 2, pageH - 4.5, {
          align: 'center',
        });
      }
    }
  }

  if (!pdf) {
    throw new Error('Failed to build PDF');
  }

  return pdf.output('blob');
}

export async function exportDocumentToPdf(
  doc: ScanDocument,
  options: PdfExportOptions = { pageSize: 'a4', quality: 'high', marginMm: 8 }
): Promise<Blob> {
  if (doc.pages.length === 0) {
    throw new Error('Document has no pages to export.');
  }

  const [loadedFonts, images] = await Promise.all([
    prepareUnicodeFontsForDocument(doc, options.searchablePdf),
    Promise.all(doc.pages.map((p) => loadImage(p.processedUrl))),
  ]);

  const baseQuality = getJpegQuality(options.quality);
  let bestBlob = buildPdfBlobFromPreloadedImages(
    doc,
    images,
    options,
    loadedFonts,
    baseQuality,
    1
  );

  const targetBytes =
    options.targetSizeKb && options.targetSizeKb > 0
      ? options.targetSizeKb * 1024
      : 0;
  if (!targetBytes || bestBlob.size <= targetBytes) {
    return bestBlob;
  }

  // Adaptive resolution + JPEG quality binary search to land cleanly under targetSizeKb
  const scaleTiers = [1, 0.78, 0.6, 0.45, 0.34];
  let smallestBlob = bestBlob;

  for (const scaleRatio of scaleTiers) {
    const minProbe = buildPdfBlobFromPreloadedImages(
      doc,
      images,
      options,
      loadedFonts,
      0.22,
      scaleRatio
    );
    if (minProbe.size < smallestBlob.size) {
      smallestBlob = minProbe;
    }
    if (minProbe.size > targetBytes) {
      continue;
    }

    let lo = 0.22;
    let hi = Math.min(baseQuality, 0.88);
    let tierBest = minProbe;

    for (let iter = 0; iter < 5; iter++) {
      const mid = (lo + hi) / 2;
      const probe = buildPdfBlobFromPreloadedImages(
        doc,
        images,
        options,
        loadedFonts,
        mid,
        scaleRatio
      );
      if (probe.size <= targetBytes) {
        tierBest = probe;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return tierBest;
  }

  return smallestBlob;
}

/**
 * Splits a single OCR line into Bengali-script runs vs Latin/other runs
 * so both Bengali (NotoSansBengali) and English/numbers (DejaVuSans/Helvetica)
 * are embedded as genuinely searchable, selectable Unicode text layers.
 */
function splitScriptRuns(
  line: string
): Array<{ text: string; isBengali: boolean }> {
  const runs: Array<{ text: string; isBengali: boolean }> = [];
  let buf = '';
  let currentIsBn: boolean | null = null;

  for (const ch of line) {
    const code = ch.codePointAt(0) ?? 0;
    const isBnChar = code >= 0x0980 && code <= 0x09ff;
    const isNeutral = ch === ' ' || ch === '\t' || (code >= 0x0021 && code <= 0x002f);

    if (currentIsBn === null) {
      currentIsBn = isBnChar;
      buf = ch;
    } else if (isNeutral || isBnChar === currentIsBn) {
      buf += ch;
    } else {
      runs.push({ text: buf, isBengali: currentIsBn });
      buf = ch;
      currentIsBn = isBnChar;
    }
  }
  if (buf) {
    runs.push({ text: buf, isBengali: Boolean(currentIsBn) });
  }
  return runs;
}

function embedSearchableTextLayer(
  pdf: jsPDF,
  ocrText: string,
  boxX: number,
  boxY: number,
  boxW: number,
  boxH: number,
  fonts: { hasBengali: boolean; hasLatin: boolean }
) {
  // Preserve NFC-composed Bengali (\u0980-\u09FF) and printable Unicode; strip control bytes & astral emojis unsupported by standard TTF cmap
  const sanitized = ocrText
    .normalize('NFC')
    .replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ')
    .replace(/[\uD800-\uDFFF]/g, '');

  const cleanLines = sanitized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  if (cleanLines.length === 0) return;

  pdf.setFontSize(9);
  const lineStep = Math.min(5.5, Math.max(3.0, boxH / Math.max(cleanLines.length, 1)));
  let curY = boxY + 4;
  const maxWidth = Math.max(30, boxW);

  for (const line of cleanLines) {
    if (curY > boxY + boxH) break;
    const runs = splitScriptRuns(line);
    const hasMixedScripts = runs.length > 1;

    if (!hasMixedScripts) {
      const onlyRun = runs[0];
      const useBn = onlyRun?.isBengali && fonts.hasBengali;
      const targetFont = useBn
        ? 'NotoSansBengali'
        : fonts.hasLatin
        ? 'DejaVuSans'
        : 'helvetica';
      const safeText =
        targetFont === 'helvetica'
          ? line.replace(/[^\x20-\x7E]/g, ' ').trim()
          : line;
      if (!safeText) continue;

      try {
        pdf.setFont(targetFont, 'normal');
        const wrapped = pdf.splitTextToSize(safeText, maxWidth) as string[];
        for (const part of wrapped) {
          if (curY > boxY + boxH) break;
          pdf.text(part, boxX, curY, { renderingMode: 'invisible' });
          curY += lineStep;
        }
      } catch {
        // Fallback to safe ASCII if glyph unsupported
        const ascii = safeText.replace(/[^\x20-\x7E]/g, ' ').trim();
        if (ascii) {
          pdf.setFont('helvetica', 'normal');
          pdf.text(ascii, boxX, curY, { renderingMode: 'invisible' });
          curY += lineStep;
        }
      }
    } else {
      // Render mixed Bengali + English runs horizontally on the same line
      let cursorX = boxX;
      for (const run of runs) {
        if (!run.text.trim()) continue;
        const targetFont =
          run.isBengali && fonts.hasBengali
            ? 'NotoSansBengali'
            : fonts.hasLatin
            ? 'DejaVuSans'
            : 'helvetica';
        const safeText =
          targetFont === 'helvetica'
            ? run.text.replace(/[^\x20-\x7E]/g, ' ')
            : run.text;
        if (!safeText.trim()) continue;
        try {
          pdf.setFont(targetFont, 'normal');
          const runWidth = pdf.getTextWidth(safeText);
          if (cursorX + runWidth > boxX + maxWidth && cursorX > boxX) {
            curY += lineStep;
            cursorX = boxX;
          }
          if (curY > boxY + boxH) break;
          pdf.text(safeText, cursorX, curY, { renderingMode: 'invisible' });
          cursorX += runWidth + 1.2;
        } catch {
          // Ignore unrenderable glyph
        }
      }
      curY += lineStep;
    }
  }

  pdf.setFont('helvetica', 'normal');
}

export async function exportDocumentAsZip(doc: ScanDocument): Promise<Blob> {
  const zip = new JSZip();
  const safeTitle = (doc.title || 'scanned_doc')
    .replace(/[^a-zA-Z0-9-_ ]/g, '')
    .replace(/\s+/g, '_');

  for (let i = 0; i < doc.pages.length; i++) {
    const pg = doc.pages[i];
    const res = await fetch(pg.processedUrl);
    const blob = await res.blob();
    zip.file(`${safeTitle}_page_${String(i + 1).padStart(2, '0')}.jpg`, blob);
  }

  const allText = doc.pages
    .map((p, idx) => (p.ocrText ? `--- Page ${idx + 1} ---\n${p.ocrText}` : ''))
    .filter(Boolean)
    .join('\n\n');
  if (allText) {
    zip.file(`${safeTitle}_OCR.txt`, allText);
  }

  return zip.generateAsync({ type: 'blob' });
}

export async function exportBulkDocumentsAsZip(docs: ScanDocument[]): Promise<Blob> {
  const zip = new JSZip();
  for (let dIdx = 0; dIdx < docs.length; dIdx++) {
    const doc = docs[dIdx];
    const folderName =
      (doc.title || `document_${dIdx + 1}`)
        .replace(/[^a-zA-Z0-9-_ ]/g, '')
        .replace(/\s+/g, '_') || `document_${dIdx + 1}`;
    const folder = zip.folder(`${String(dIdx + 1).padStart(2, '0')}_${folderName}`);
    if (!folder) continue;

    for (let i = 0; i < doc.pages.length; i++) {
      const pg = doc.pages[i];
      const res = await fetch(pg.processedUrl);
      const blob = await res.blob();
      folder.file(`page_${String(i + 1).padStart(2, '0')}.jpg`, blob);
    }
    const allText = doc.pages
      .map((p, idx) => (p.ocrText ? `--- Page ${idx + 1} ---\n${p.ocrText}` : ''))
      .filter(Boolean)
      .join('\n\n');
    if (allText) {
      folder.file('OCR_Text.txt', allText);
    }
  }
  return zip.generateAsync({ type: 'blob' });
}

export async function compressPdfBytes(
  bytes: ArrayBuffer,
  preset: 'extreme' | 'balanced' | 'high'
): Promise<{ blob: Blob; pageCount: number }> {
  const scale = preset === 'extreme' ? 1.05 : preset === 'balanced' ? 1.35 : 1.7;
  const jpegQuality = preset === 'extreme' ? 0.45 : preset === 'balanced' ? 0.68 : 0.84;

  const copy = bytes.slice(0);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;
  let outPdf: jsPDF | null = null;

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);

    const pxToMm = 25.4 / (72 * scale);
    const wMm = Math.max(40, canvas.width * pxToMm);
    const hMm = Math.max(40, canvas.height * pxToMm);
    const orientation = wMm > hMm ? 'landscape' : 'portrait';

    if (!outPdf) {
      outPdf = new jsPDF({ orientation, unit: 'mm', format: [wMm, hMm] });
    } else {
      outPdf.addPage([wMm, hMm], orientation);
    }
    outPdf.addImage(dataUrl, 'JPEG', 0, 0, wMm, hMm, undefined, 'FAST');
  }

  if (!outPdf) {
    throw new Error('Failed to compress PDF pages.');
  }

  return { blob: outPdf.output('blob'), pageCount: pdf.numPages };
}

function encodeRenderedCanvasesToPdf(
  rendered: Array<{ canvas: HTMLCanvasElement; wMm: number; hMm: number }>,
  jpegQuality: number,
  resScale: number
): Blob {
  let outPdf: jsPDF | null = null;
  for (const item of rendered) {
    const sw = Math.max(80, Math.round(item.canvas.width * resScale));
    const sh = Math.max(80, Math.round(item.canvas.height * resScale));
    let dataUrl: string;
    if (resScale >= 0.99) {
      dataUrl = item.canvas.toDataURL('image/jpeg', jpegQuality);
    } else {
      const c = document.createElement('canvas');
      c.width = sw;
      c.height = sh;
      const ctx = c.getContext('2d');
      if (!ctx) continue;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, sw, sh);
      ctx.drawImage(item.canvas, 0, 0, sw, sh);
      dataUrl = c.toDataURL('image/jpeg', jpegQuality);
    }

    const orientation = item.wMm > item.hMm ? 'landscape' : 'portrait';
    if (!outPdf) {
      outPdf = new jsPDF({ orientation, unit: 'mm', format: [item.wMm, item.hMm] });
    } else {
      outPdf.addPage([item.wMm, item.hMm], orientation);
    }
    outPdf.addImage(dataUrl, 'JPEG', 0, 0, item.wMm, item.hMm, undefined, 'FAST');
  }

  if (!outPdf) {
    throw new Error('Failed to build target-size PDF.');
  }
  return outPdf.output('blob');
}

export async function compressPdfToTargetSize(
  bytes: ArrayBuffer,
  targetKb: number
): Promise<{
  blob: Blob;
  pageCount: number;
  matchedTarget: boolean;
  usedQualityPct: number;
}> {
  const targetBytes = Math.max(20 * 1024, Math.round(targetKb * 1024));
  const baseRenderScale = 1.6;
  const copy = bytes.slice(0);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;

  const rendered: Array<{ canvas: HTMLCanvasElement; wMm: number; hMm: number }> = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: baseRenderScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    const pxToMm = 25.4 / (72 * baseRenderScale);
    rendered.push({
      canvas,
      wMm: Math.max(40, canvas.width * pxToMm),
      hMm: Math.max(40, canvas.height * pxToMm),
    });
  }

  if (rendered.length === 0) {
    throw new Error('No PDF pages available to compress.');
  }

  const resTiers = [1.0, 0.78, 0.62, 0.48, 0.36];
  let smallestBlob: Blob | null = null;

  for (const resScale of resTiers) {
    const minProbe = encodeRenderedCanvasesToPdf(rendered, 0.2, resScale);
    if (!smallestBlob || minProbe.size < smallestBlob.size) {
      smallestBlob = minProbe;
    }
    if (minProbe.size > targetBytes) {
      continue;
    }

    let lo = 0.2;
    let hi = 0.92;
    let bestInTier = minProbe;
    let bestQ = 0.2;

    for (let iter = 0; iter < 6; iter++) {
      const mid = (lo + hi) / 2;
      const probe = encodeRenderedCanvasesToPdf(rendered, mid, resScale);
      if (probe.size <= targetBytes) {
        bestInTier = probe;
        bestQ = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    return {
      blob: bestInTier,
      pageCount: pdf.numPages,
      matchedTarget: true,
      usedQualityPct: Math.round(bestQ * 100),
    };
  }

  return {
    blob: smallestBlob!,
    pageCount: pdf.numPages,
    matchedTarget: smallestBlob!.size <= targetBytes,
    usedQualityPct: 20,
  };
}

export async function mergePdfSources(
  items: Array<
    | { kind: 'pdf'; name: string; bytes: ArrayBuffer }
    | { kind: 'doc'; doc: ScanDocument }
  >
): Promise<Uint8Array> {
  const merged = await PDFDocument.create();

  for (const item of items) {
    if (item.kind === 'pdf') {
      const donor = await PDFDocument.load(item.bytes);
      const copied = await merged.copyPages(donor, donor.getPageIndices());
      copied.forEach((p) => merged.addPage(p));
    } else {
      const blob = await exportDocumentToPdf(item.doc, {
        pageSize: 'a4',
        quality: 'high',
        marginMm: 6,
        searchablePdf: true,
      });
      const buf = await blob.arrayBuffer();
      const donor = await PDFDocument.load(buf);
      const copied = await merged.copyPages(donor, donor.getPageIndices());
      copied.forEach((p) => merged.addPage(p));
    }
  }

  return merged.save();
}

export async function getPdfPageCount(bytes: ArrayBuffer): Promise<number> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPageCount();
}

export function parsePageRange(rangeStr: string, totalPages: number): number[] {
  const result = new Set<number>();
  const parts = rangeStr
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [aStr, bStr] = part.split('-');
      const a = Math.max(1, parseInt(aStr, 10));
      const b = Math.min(totalPages, parseInt(bStr, 10));
      if (!Number.isNaN(a) && !Number.isNaN(b) && a <= b) {
        for (let p = a; p <= b; p++) {
          result.add(p - 1);
        }
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= totalPages) {
        result.add(p - 1);
      }
    }
  }

  return Array.from(result).sort((a, b) => a - b);
}

export async function splitPdfByIndices(
  bytes: ArrayBuffer,
  indicesZeroBased: number[]
): Promise<Uint8Array> {
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const validIndices = indicesZeroBased.filter(
    (idx) => idx >= 0 && idx < src.getPageCount()
  );
  if (validIndices.length === 0) {
    throw new Error('No valid pages selected to split.');
  }
  const copied = await out.copyPages(src, validIndices);
  copied.forEach((p) => out.addPage(p));
  return out.save();
}

export async function renderPdfToImages(
  bytes: ArrayBuffer,
  scale = 1.8,
  maxPages = 40
): Promise<Array<{ pageNumber: number; dataUrl: string; width: number; height: number }>> {
  const copy = bytes.slice(0);
  const loadingTask = pdfjsLib.getDocument({ data: copy });
  const pdf = await loadingTask.promise;
  const count = Math.min(pdf.numPages, maxPages);
  const pages: Array<{
    pageNumber: number;
    dataUrl: string;
    width: number;
    height: number;
  }> = [];

  for (let p = 1; p <= count; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    pages.push({
      pageNumber: p,
      dataUrl: canvas.toDataURL('image/jpeg', 0.94),
      width: canvas.width,
      height: canvas.height,
    });
  }

  return pages;
}

export async function exportRenderedImagesAsZip(
  pages: Array<{ pageNumber: number; dataUrl: string }>,
  baseName: string
): Promise<Blob> {
  const zip = new JSZip();
  const clean =
    (baseName || 'pdf_pages')
      .replace(/[^a-zA-Z0-9-_ ]/g, '')
      .replace(/\s+/g, '_') || 'pdf_pages';

  for (const pg of pages) {
    const res = await fetch(pg.dataUrl);
    const blob = await res.blob();
    zip.file(`${clean}_page_${String(pg.pageNumber).padStart(2, '0')}.jpg`, blob);
  }
  return zip.generateAsync({ type: 'blob' });
}

/**
 * Lossless vector PDF page reorganization (reorder, rotate, duplicate, delete pages)
 */
export async function reorganizePdfPages(
  bytes: ArrayBuffer,
  ops: Array<{ pageIndex: number; rotateDeg: number }>
): Promise<Uint8Array> {
  if (ops.length === 0) {
    throw new Error('Keep at least one page in the PDF.');
  }
  const src = await PDFDocument.load(bytes);
  const out = await PDFDocument.create();
  const indices = ops.map((o) => o.pageIndex);
  const copied = await out.copyPages(src, indices);

  copied.forEach((page, idx) => {
    const rotDelta = ((ops[idx].rotateDeg % 360) + 360) % 360;
    if (rotDelta !== 0) {
      const existingAngle = page.getRotation().angle;
      page.setRotation(degrees((existingAngle + rotDelta) % 360));
    }
    out.addPage(page);
  });

  return out.save();
}

/**
 * Stamps vector watermark & page numbers onto any PDF (using pdf-lib when open,
 * or 2x HD rasterized encrypted jsPDF when a user password is specified).
 */
export async function protectAndStampPdfBytes(
  bytes: ArrayBuffer,
  opts: {
    watermarkText?: string;
    watermarkOpacity?: number;
    addPageNumbers?: boolean;
    password?: string;
  }
): Promise<Blob> {
  const wm = opts.watermarkText?.trim() || '';
  const opacity = Math.max(0.06, Math.min(0.65, opts.watermarkOpacity ?? 0.22));
  const password = opts.password?.trim() || '';

  if (!password) {
    const pdfDoc = await PDFDocument.load(bytes);
    const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
    const pages = pdfDoc.getPages();
    const total = pages.length;

    pages.forEach((page, idx) => {
      const { width, height } = page.getSize();
      if (wm) {
        const fontSize = Math.max(24, Math.min(54, Math.round(width / 11)));
        const textWidth = font.widthOfTextAtSize(wm.toUpperCase(), fontSize);
        page.drawText(wm.toUpperCase(), {
          x: Math.max(24, (width - textWidth * 0.78) / 2),
          y: height * 0.44,
          size: fontSize,
          font,
          color: rgb(0.06, 0.46, 0.43),
          opacity,
          rotate: degrees(34),
        });
      }
      if (opts.addPageNumbers) {
        const label = `Page ${idx + 1} of ${total}`;
        const labelW = font.widthOfTextAtSize(label, 9);
        page.drawText(label, {
          x: Math.max(12, (width - labelW) / 2),
          y: 16,
          size: 9,
          font,
          color: rgb(0.39, 0.45, 0.55),
        });
      }
    });

    const outBytes = await pdfDoc.save();
    const cleanBuf = outBytes.buffer.slice(
      outBytes.byteOffset,
      outBytes.byteOffset + outBytes.byteLength
    ) as ArrayBuffer;
    return new Blob([cleanBuf], { type: 'application/pdf' });
  }

  // Password-protected export at crisp 2.0x scale
  const copy = bytes.slice(0);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;
  const encryption = {
    userPassword: password,
    ownerPassword: password,
    userPermissions: ['print', 'copy'] as ('print' | 'copy')[],
  };

  let outPdf: jsPDF | null = null;
  const total = pdf.numPages;

  for (let p = 1; p <= total; p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    if (wm) {
      ctx.save();
      ctx.fillStyle = '#0f766e';
      ctx.globalAlpha = opacity;
      const pxSize = Math.max(28, Math.round(canvas.width / 12));
      ctx.font = `700 ${pxSize}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate(-Math.PI / 5);
      ctx.fillText(wm.toUpperCase(), 0, 0);
      ctx.restore();
    }

    const pxToMm = 25.4 / (72 * 2.0);
    const wMm = Math.max(40, canvas.width * pxToMm);
    const hMm = Math.max(40, canvas.height * pxToMm);
    const orientation = wMm > hMm ? 'landscape' : 'portrait';

    if (!outPdf) {
      outPdf = new jsPDF({ orientation, unit: 'mm', format: [wMm, hMm], encryption });
    } else {
      outPdf.addPage([wMm, hMm], orientation);
    }
    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
    outPdf.addImage(dataUrl, 'JPEG', 0, 0, wMm, hMm, undefined, 'FAST');

    if (opts.addPageNumbers) {
      outPdf.setFont('helvetica', 'normal');
      outPdf.setFontSize(9);
      outPdf.setTextColor(100, 116, 139);
      outPdf.text(`Page ${p} of ${total}`, wMm / 2, hMm - 4.5, { align: 'center' });
    }
  }

  if (!outPdf) {
    throw new Error('Failed to build protected PDF.');
  }
  return outPdf.output('blob');
}

/**
 * Instant offline text extractor for digital/searchable PDFs (no AI API required).
 */
export async function extractPdfTextOffline(
  bytes: ArrayBuffer,
  maxPages = 80
): Promise<{ text: string; pageCount: number; hasText: boolean }> {
  const copy = bytes.slice(0);
  const pdf = await pdfjsLib.getDocument({ data: copy }).promise;
  const total = pdf.numPages;
  const count = Math.min(total, maxPages);
  const chunks: string[] = [];

  for (let p = 1; p <= count; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    const lines: string[] = [];
    let currentLine = '';

    for (const item of content.items) {
      if ('str' in item) {
        currentLine += item.str;
        if ('hasEOL' in item && item.hasEOL) {
          if (currentLine.trim()) lines.push(currentLine.trim());
          currentLine = '';
        } else {
          currentLine += ' ';
        }
      }
    }
    if (currentLine.trim()) lines.push(currentLine.trim());
    const pageBody = lines.join('\n').trim();
    if (pageBody) {
      chunks.push(`--- Page ${p} ---\n${pageBody}`);
    }
  }

  const combined = chunks.join('\n\n');
  return {
    text: combined,
    pageCount: total,
    hasText: combined.trim().length > 0,
  };
}

/**
 * Converts an array of sheet/image dataUrls (e.g. 2-Up / 4-Up A4 study sheets or ID card sheet)
 * directly into a crisp print-ready PDF blob.
 */
export async function exportImageListToPdf(
  items: Array<{ dataUrl: string; width: number; height: number }>
): Promise<Blob> {
  if (items.length === 0) {
    throw new Error('No pages to export.');
  }
  let pdf: jsPDF | null = null;
  for (const item of items) {
    const isLandscape = item.width > item.height;
    const format: 'a4' = 'a4';
    const orientation = isLandscape ? 'landscape' : 'portrait';
    if (!pdf) {
      pdf = new jsPDF({ orientation, unit: 'mm', format });
    } else {
      pdf.addPage(format, orientation);
    }
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const ratio = Math.min(pageW / item.width, pageH / item.height);
    const dw = item.width * ratio;
    const dh = item.height * ratio;
    pdf.addImage(
      item.dataUrl,
      'JPEG',
      (pageW - dw) / 2,
      (pageH - dh) / 2,
      dw,
      dh,
      undefined,
      'FAST'
    );
  }
  if (!pdf) throw new Error('Failed to create PDF.');
  return pdf.output('blob');
}

export type VectorPdfOverlay =
  | {
      id: string;
      pageIndex: number;
      kind: 'signature';
      xNorm: number;
      yNorm: number;
      wNorm: number;
      dataUrl: string;
      rotationDeg?: number;
      opacity?: number;
    }
  | {
      id: string;
      pageIndex: number;
      kind: 'text';
      xNorm: number;
      yNorm: number;
      text: string;
      fontSizePt?: number;
      colorHex?: string;
      rotationDeg?: number;
      opacity?: number;
    };

function hexToRgbTuple(hex?: string): [number, number, number] {
  const cleaned = (hex || '#0f172a').replace('#', '');
  if (cleaned.length !== 6) return [0.06, 0.09, 0.16];
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  return [
    Number.isFinite(r) ? r : 0.06,
    Number.isFinite(g) ? g : 0.09,
    Number.isFinite(b) ? b : 0.16,
  ];
}

/**
 * Non-Destructive Vector PDF Fill & Sign:
 * Stamps PNG signatures, dates, or checkmarks directly onto an existing PDF's
 * vector pages via pdf-lib without rasterizing original text or links.
 */
export async function fillAndSignVectorPdf(
  bytes: ArrayBuffer,
  overlays: VectorPdfOverlay[]
): Promise<Blob> {
  const pdfDoc = await PDFDocument.load(bytes);
  const pages = pdfDoc.getPages();
  const font = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const imgCache = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();

  for (const ov of overlays) {
    const page = pages[ov.pageIndex];
    if (!page) continue;
    const { width: pageW, height: pageH } = page.getSize();
    const rotDeg = -(ov.rotationDeg ?? 0);
    const alpha = Math.max(0.15, Math.min(1, ov.opacity ?? 1));

    if (ov.kind === 'signature') {
      let embedded = imgCache.get(ov.dataUrl);
      if (!embedded) {
        const res = await fetch(ov.dataUrl);
        const buf = await res.arrayBuffer();
        const isPng = ov.dataUrl.includes('image/png') || ov.dataUrl.startsWith('blob:');
        try {
          embedded = isPng ? await pdfDoc.embedPng(buf) : await pdfDoc.embedJpg(buf);
        } catch {
          embedded = await pdfDoc.embedJpg(buf);
        }
        imgCache.set(ov.dataUrl, embedded);
      }
      const drawW = Math.max(24, ov.wNorm * pageW);
      const ratio = embedded.height / Math.max(1, embedded.width);
      const drawH = drawW * ratio;
      const x = Math.max(4, Math.min(pageW - drawW - 4, ov.xNorm * pageW - drawW / 2));
      const y = Math.max(4, Math.min(pageH - drawH - 4, pageH - ov.yNorm * pageH - drawH / 2));

      page.drawImage(embedded, {
        x,
        y,
        width: drawW,
        height: drawH,
        opacity: alpha,
        rotate: rotDeg !== 0 ? degrees(rotDeg) : undefined,
      });
    } else if (ov.kind === 'text' && ov.text.trim()) {
      const safeTxt = ov.text.replace(/[^\x20-\x7E]/g, ' ').trim();
      if (!safeTxt) continue;
      const size = Math.max(8, Math.min(36, ov.fontSizePt ?? 12));
      const [r, g, b] = hexToRgbTuple(ov.colorHex);
      const textW = font.widthOfTextAtSize(safeTxt, size);
      const x = Math.max(6, Math.min(pageW - textW - 6, ov.xNorm * pageW - textW / 2));
      const y = Math.max(8, Math.min(pageH - size - 4, pageH - ov.yNorm * pageH - size * 0.35));

      page.drawText(safeTxt, {
        x,
        y,
        size,
        font,
        color: rgb(r, g, b),
        opacity: alpha,
        rotate: rotDeg !== 0 ? degrees(rotDeg) : undefined,
      });
    }
  }

  const saved = await pdfDoc.save();
  const buf = saved.buffer.slice(
    saved.byteOffset,
    saved.byteOffset + saved.byteLength
  ) as ArrayBuffer;
  return new Blob([buf], { type: 'application/pdf' });
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function downloadWordDocument(title: string, textContent: string): void {
  const escHtml = (raw: string) =>
    raw
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');

  const safeTitle = escHtml(title || 'Document');
  const escaped = escHtml(textContent).replace(/\n/g, '<br/>');

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${safeTitle}</title><style>body{font-family:'Noto Sans Bengali',Calibri,Arial,sans-serif;font-size:11pt;line-height:1.55;color:#111;margin:24px;}h1{font-size:15pt;margin-bottom:12px;}</style></head><body><h1>${safeTitle}</h1><div>${escaped}</div></body></html>`;
  const blob = new Blob(['\ufeff', html], { type: 'application/msword' });
  const clean = (title || 'document').replace(/[^a-zA-Z0-9-_ ]/g, '').replace(/\s+/g, '_');
  downloadBlob(blob, `${clean || 'document'}.doc`);
}
