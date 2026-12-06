import React, { useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  Camera,
  Check,
  Copy,
  CreditCard,
  Crop,
  Download,
  ExternalLink,
  FileArchive,
  FileDown,
  FolderOpen,
  ImagePlus,
  Loader2,
  PenTool,
  Plus,
  QrCode,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import JSZip from 'jszip';
import {
  Point,
  QrScanRecord,
  SavedSignature,
  ScanDocument,
  ScanFilter,
} from '../types/scanner';
import {
  applyScanFilterAndOverlays,
  composeIdCardSheet,
  DEFAULT_WATERMARK,
  detectDocumentCorners,
  loadImage,
  perspectiveWarp,
  resizeImageForPortal,
} from '../utils/imageProcessing';
import {
  compressPdfToTargetSize,
  downloadBlob,
  exportImageListToPdf,
  mergePdfSources,
} from '../utils/pdfEngine';
import { PerspectiveCropper } from './PerspectiveCropper';
import { SignaturePadModal } from './SignaturePadModal';

interface IdSignViewProps {
  documents?: ScanDocument[];
  savedSignatures: SavedSignature[];
  qrHistory: QrScanRecord[];
  onSaveSignature: (sig: SavedSignature) => void;
  onDeleteSignature: (id: string) => void;
  onCreateIdDocument: (sheetUrl: string, title: string) => void;
  onOpenIdCamera?: () => void;
  onOpenQrCamera: () => void;
  onDeleteQrRecord: (id: string) => void;
}

type QrTemplate = 'text' | 'wifi' | 'vcard' | 'payment';
type IdLayout = 'a4-vertical' | 'a4-horizontal' | 'passport' | 'passport-8grid';
type PackPresetId = 'teletalk' | 'university' | 'passport' | 'custom';

interface PackItemOutput {
  fileName: string;
  detail: string;
  blob: Blob;
  previewUrl?: string;
}

export const IdSignView: React.FC<IdSignViewProps> = ({
  documents = [],
  savedSignatures,
  qrHistory,
  onSaveSignature,
  onDeleteSignature,
  onCreateIdDocument,
  onOpenIdCamera,
  onOpenQrCamera,
  onDeleteQrRecord,
}) => {
  const frontInputRef = useRef<HTMLInputElement | null>(null);
  const backInputRef = useRef<HTMLInputElement | null>(null);

  // ID Card Studio state
  const [frontImg, setFrontImg] = useState<string | null>(
    '/src/assets/images/sample_id_card_1796496396706.jpg'
  );
  const [backImg, setBackImg] = useState<string | null>(null);
  const [cardTitle, setCardTitle] = useState('ID Card Copy (A4)');
  const [idLayout, setIdLayout] = useState<IdLayout>('a4-vertical');
  const [enhanceCards, setEnhanceCards] = useState(true);
  const [cardFilter, setCardFilter] = useState<ScanFilter>('clear');
  const [cardCutGuides, setCardCutGuides] = useState(true);
  const [verificationStamp, setVerificationStamp] = useState('');
  const [idPreviewUrl, setIdPreviewUrl] = useState<string | null>(null);
  const [composing, setComposing] = useState(false);
  const [cropSide, setCropSide] = useState<{
    side: 'front' | 'back';
    imageUrl: string;
    corners: [Point, Point, Point, Point];
  } | null>(null);

  // E-Signature state
  const [showSigModal, setShowSigModal] = useState(false);
  const [showPackSigModal, setShowPackSigModal] = useState(false);

  // Pro QR Studio state
  const [qrTemplate, setQrTemplate] = useState<QrTemplate>('text');
  const [qrTextValue, setQrTextValue] = useState('https://genesis22.ai.studio');
  const [wifiSsid, setWifiSsid] = useState('Genesis22_Studio');
  const [wifiPass, setWifiPass] = useState('secure2026');
  const [wifiEnc, setWifiEnc] = useState<'WPA' | 'WEP' | 'nopass'>('WPA');
  const [vcardName, setVcardName] = useState('Arafat Rahman');
  const [vcardPhone, setVcardPhone] = useState('+8801700000000');
  const [vcardOrg, setVcardOrg] = useState('Genesis22 AI Studio');
  const [vcardEmail, setVcardEmail] = useState('hello@genesis22.ai.studio');
  const [payLabel, setPayLabel] = useState('ScanDesk Invoice #10452 — Paid');
  const [qrFgColor, setQrFgColor] = useState('#0f172a');
  const [qrBgColor, setQrBgColor] = useState('#ffffff');
  const [qrEcc, setQrEcc] = useState<'L' | 'M' | 'Q' | 'H'>('M');
  const [qrCaption, setQrCaption] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [qrSvgString, setQrSvgString] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Portal Photo & Signature Resizer state
  const portalInputRef = useRef<HTMLInputElement | null>(null);
  const [portalRawImg, setPortalRawImg] = useState<string | null>(null);
  const [portalOrigBytes, setPortalOrigBytes] = useState<number>(0);
  const [portalPreset, setPortalPreset] = useState<
    'job-photo' | 'job-sig' | 'nid-square' | 'bd-passport'
  >('job-photo');
  const [portalResult, setPortalResult] = useState<{
    dataUrl: string;
    blob: Blob;
    width: number;
    height: number;
    sizeBytes: number;
  } | null>(null);
  const [portalBusy, setPortalBusy] = useState(false);

  // 1-Click Job / Admission Portal ZIP Bundle state
  const bundlePhotoInputRef = useRef<HTMLInputElement | null>(null);
  const bundleSigInputRef = useRef<HTMLInputElement | null>(null);
  const bundleDocsInputRef = useRef<HTMLInputElement | null>(null);
  const [packPreset, setPackPreset] = useState<PackPresetId>('teletalk');
  const [bundleTitle, setBundleTitle] = useState('Job_Admission_Pack');
  const [bundlePhotoUrl, setBundlePhotoUrl] = useState<string | null>(null);
  const [bundleSigUrl, setBundleSigUrl] = useState<string | null>(null);
  const [bundleCleanSigBg, setBundleCleanSigBg] = useState(true);
  const [bundlePhotoSpec, setBundlePhotoSpec] = useState({ w: 300, h: 300, maxKb: 100 });
  const [bundleSigSpec, setBundleSigSpec] = useState({ w: 300, h: 80, maxKb: 60 });
  const [bundleCertFiles, setBundleCertFiles] = useState<File[]>([]);
  const [bundleCertDocIds, setBundleCertDocIds] = useState<string[]>([]);
  const [bundlePdfLimitKb, setBundlePdfLimitKb] = useState<number>(500);
  const [bundleBuilding, setBundleBuilding] = useState(false);
  const [bundleError, setBundleError] = useState<string | null>(null);
  const [bundleSummary, setBundleSummary] = useState<PackItemOutput[] | null>(null);

  const computedQrPayload = useMemo(() => {
    if (qrTemplate === 'wifi') {
      return `WIFI:T:${wifiEnc};S:${wifiSsid};P:${wifiPass};;`;
    }
    if (qrTemplate === 'vcard') {
      return `BEGIN:VCARD\nVERSION:3.0\nFN:${vcardName}\nORG:${vcardOrg}\nTEL:${vcardPhone}\nEMAIL:${vcardEmail}\nEND:VCARD`;
    }
    if (qrTemplate === 'payment') {
      return payLabel.trim();
    }
    return qrTextValue.trim();
  }, [
    qrTemplate,
    qrTextValue,
    wifiEnc,
    wifiSsid,
    wifiPass,
    vcardName,
    vcardOrg,
    vcardPhone,
    vcardEmail,
    payLabel,
  ]);

  useEffect(() => {
    if (!computedQrPayload) {
      setQrDataUrl('');
      setQrSvgString('');
      return;
    }
    QRCode.toDataURL(computedQrPayload, {
      width: 360,
      margin: 2,
      errorCorrectionLevel: qrEcc,
      color: { dark: qrFgColor, light: qrBgColor },
    })
      .then((url) => setQrDataUrl(url))
      .catch(() => setQrDataUrl(''));

    QRCode.toString(computedQrPayload, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: qrEcc,
      color: { dark: qrFgColor, light: qrBgColor },
    })
      .then((svg) => setQrSvgString(svg))
      .catch(() => setQrSvgString(''));
  }, [computedQrPayload, qrFgColor, qrBgColor, qrEcc]);

  const handleFileLoad = (
    file: File | undefined,
    setter: (val: string) => void
  ) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => setter(String(reader.result));
    reader.readAsDataURL(file);
  };

  const openCropForSide = async (side: 'front' | 'back') => {
    const src = side === 'front' ? frontImg : backImg;
    if (!src) return;
    try {
      const img = await loadImage(src);
      const detected = detectDocumentCorners(img);
      setCropSide({ side, imageUrl: src, corners: detected });
    } catch {
      setCropSide({
        side,
        imageUrl: src,
        corners: [
          { x: 0.05, y: 0.05 },
          { x: 0.95, y: 0.05 },
          { x: 0.95, y: 0.95 },
          { x: 0.05, y: 0.95 },
        ],
      });
    }
  };

  // Debounced live preview for ID Card A4/Passport Sheet
  useEffect(() => {
    if (!frontImg) {
      setIdPreviewUrl(null);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      composeIdCardSheet(frontImg, backImg, {
        layout: idLayout,
        enhanceCards,
        cardFilter,
        cutGuides: cardCutGuides,
        verificationStamp: verificationStamp.trim() || undefined,
      })
        .then((sheet) => {
          if (!cancelled) setIdPreviewUrl(sheet.dataUrl);
        })
        .catch(() => {
          if (!cancelled) setIdPreviewUrl(null);
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [frontImg, backImg, idLayout, enhanceCards, cardFilter, cardCutGuides, verificationStamp]);

  const handleGenerateSheet = async () => {
    if (!frontImg) return;
    setComposing(true);
    try {
      const sheet = await composeIdCardSheet(frontImg, backImg, {
        layout: idLayout,
        enhanceCards,
        cardFilter,
        cutGuides: cardCutGuides,
        verificationStamp: verificationStamp.trim() || undefined,
      });
      onCreateIdDocument(sheet.dataUrl, cardTitle.trim() || 'ID Card Copy (A4)');
    } finally {
      setComposing(false);
    }
  };

  const handleDownloadSheetPdf = async () => {
    if (!frontImg) return;
    setComposing(true);
    try {
      const sheet = await composeIdCardSheet(frontImg, backImg, {
        layout: idLayout,
        enhanceCards,
        cardFilter,
        cutGuides: cardCutGuides,
        verificationStamp: verificationStamp.trim() || undefined,
      });
      const blob = await exportImageListToPdf([sheet]);
      const cleanName = (cardTitle.trim() || 'id_card_sheet')
        .replace(/[^a-zA-Z0-9-_ ]/g, '')
        .replace(/\s+/g, '_');
      downloadBlob(blob, `${cleanName || 'id_card_sheet'}.pdf`);
    } finally {
      setComposing(false);
    }
  };

  const handleDownloadHdQrPng = async () => {
    if (!computedQrPayload) return;
    const qrHighRes = await QRCode.toDataURL(computedQrPayload, {
      width: 960,
      margin: 2,
      errorCorrectionLevel: qrEcc,
      color: { dark: qrFgColor, light: qrBgColor },
    });
    const img = await loadImage(qrHighRes);
    const hasCaption = Boolean(qrCaption.trim());
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = hasCaption ? 1140 : 1024;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.fillStyle = qrBgColor;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 32, 32, 960, 960);

    if (hasCaption) {
      ctx.fillStyle = qrFgColor;
      ctx.font = '700 44px "Plus Jakarta Sans", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(qrCaption.trim(), canvas.width / 2, 1062, 920);
    }

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), 'image/png')
    );
    if (blob) {
      downloadBlob(blob, 'scandesk_qr_1024px.png');
    }
  };

  const PORTAL_PRESETS = {
    'job-photo': { label: 'Govt Job Photo', w: 300, h: 300, maxKb: 100, mode: 'cover' as const },
    'job-sig': { label: 'Portal Signature', w: 300, h: 80, maxKb: 60, mode: 'contain' as const },
    'nid-square': { label: 'NID / Square HD', w: 600, h: 600, maxKb: 200, mode: 'cover' as const },
    'bd-passport': { label: 'Passport 35×45mm', w: 413, h: 531, maxKb: 150, mode: 'cover' as const },
  };

  const runPortalResize = async (
    src: string,
    presetKey: keyof typeof PORTAL_PRESETS
  ) => {
    const spec = PORTAL_PRESETS[presetKey];
    setPortalBusy(true);
    try {
      const res = await resizeImageForPortal(src, spec.w, spec.h, spec.maxKb, spec.mode);
      setPortalResult(res);
    } finally {
      setPortalBusy(false);
    }
  };

  const applyPackPreset = (preset: PackPresetId) => {
    setPackPreset(preset);
    if (preset === 'teletalk') {
      setBundlePhotoSpec({ w: 300, h: 300, maxKb: 100 });
      setBundleSigSpec({ w: 300, h: 80, maxKb: 60 });
      setBundlePdfLimitKb(500);
    } else if (preset === 'university') {
      setBundlePhotoSpec({ w: 300, h: 300, maxKb: 100 });
      setBundleSigSpec({ w: 300, h: 80, maxKb: 60 });
      setBundlePdfLimitKb(1024);
    } else if (preset === 'passport') {
      setBundlePhotoSpec({ w: 413, h: 531, maxKb: 150 });
      setBundleSigSpec({ w: 300, h: 100, maxKb: 80 });
      setBundlePdfLimitKb(2048);
    }
  };

  const handleBuildApplicationBundle = async () => {
    const selectedDocs = documents.filter((d) => bundleCertDocIds.includes(d.id));
    if (
      !bundlePhotoUrl &&
      !bundleSigUrl &&
      bundleCertFiles.length === 0 &&
      selectedDocs.length === 0
    ) {
      setBundleError(
        'Add at least a photo, signature, or certificate PDF/image/document to build a portal pack.'
      );
      return;
    }
    setBundleBuilding(true);
    setBundleError(null);
    setBundleSummary(null);

    try {
      const zip = new JSZip();
      const itemsSummary: PackItemOutput[] = [];

      if (bundlePhotoUrl) {
        const photoOut = await resizeImageForPortal(
          bundlePhotoUrl,
          bundlePhotoSpec.w,
          bundlePhotoSpec.h,
          bundlePhotoSpec.maxKb,
          'cover'
        );
        const fname = `01_photo_${bundlePhotoSpec.w}x${bundlePhotoSpec.h}.jpg`;
        zip.file(fname, photoOut.blob);
        itemsSummary.push({
          fileName: fname,
          detail: `${bundlePhotoSpec.w}×${bundlePhotoSpec.h}px · ${(photoOut.sizeBytes / 1024).toFixed(1)} KB (≤${bundlePhotoSpec.maxKb} KB)`,
          blob: photoOut.blob,
          previewUrl: photoOut.dataUrl,
        });
      }

      if (bundleSigUrl) {
        let sigSource = bundleSigUrl;
        if (bundleCleanSigBg) {
          const cleaned = await applyScanFilterAndOverlays(bundleSigUrl, {
            filter: 'magic',
            brightness: 6,
            contrast: 12,
            sharpness: 36,
            signatures: [],
            watermark: { ...DEFAULT_WATERMARK },
          });
          sigSource = cleaned.dataUrl;
        }
        const sigOut = await resizeImageForPortal(
          sigSource,
          bundleSigSpec.w,
          bundleSigSpec.h,
          bundleSigSpec.maxKb,
          'contain'
        );
        const fname = `02_signature_${bundleSigSpec.w}x${bundleSigSpec.h}.jpg`;
        zip.file(fname, sigOut.blob);
        itemsSummary.push({
          fileName: fname,
          detail: `${bundleSigSpec.w}×${bundleSigSpec.h}px · ${(sigOut.sizeBytes / 1024).toFixed(1)} KB (≤${bundleSigSpec.maxKb} KB)`,
          blob: sigOut.blob,
          previewUrl: sigOut.dataUrl,
        });
      }

      if (bundleCertFiles.length > 0 || selectedDocs.length > 0) {
        const pdfSources: Array<{ kind: 'pdf'; name: string; bytes: ArrayBuffer }> = [];
        const imageItems: Array<{ dataUrl: string; width: number; height: number }> = [];

        for (const docItem of selectedDocs) {
          for (const pg of docItem.pages) {
            imageItems.push({
              dataUrl: pg.processedUrl,
              width: pg.width || 1200,
              height: pg.height || 1600,
            });
          }
        }

        for (const file of bundleCertFiles) {
          if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
            const bytes = await file.arrayBuffer();
            pdfSources.push({ kind: 'pdf', name: file.name, bytes });
          } else if (file.type.startsWith('image/')) {
            const dataUrl = await new Promise<string>((resolve) => {
              const r = new FileReader();
              r.onload = () => resolve(String(r.result));
              r.readAsDataURL(file);
            });
            const img = await loadImage(dataUrl);
            imageItems.push({
              dataUrl,
              width: img.naturalWidth || 1200,
              height: img.naturalHeight || 1600,
            });
          }
        }

        if (imageItems.length > 0) {
          const imgPdfBlob = await exportImageListToPdf(imageItems);
          const imgPdfBytes = await imgPdfBlob.arrayBuffer();
          pdfSources.push({ kind: 'pdf', name: 'attached_images.pdf', bytes: imgPdfBytes });
        }

        if (pdfSources.length > 0) {
          const mergedArr =
            pdfSources.length === 1
              ? new Uint8Array(pdfSources[0].bytes)
              : await mergePdfSources(pdfSources);
          const mergedBuf = mergedArr.buffer.slice(
            mergedArr.byteOffset,
            mergedArr.byteOffset + mergedArr.byteLength
          ) as ArrayBuffer;

          let finalBlob = new Blob([mergedBuf], { type: 'application/pdf' });
          if (finalBlob.size > bundlePdfLimitKb * 1024) {
            const compressed = await compressPdfToTargetSize(mergedBuf, bundlePdfLimitKb);
            finalBlob = compressed.blob;
          }

          const pdfName = `03_certificates_under_${
            bundlePdfLimitKb >= 1024 ? `${Math.round(bundlePdfLimitKb / 1024)}mb` : `${bundlePdfLimitKb}kb`
          }.pdf`;
          zip.file(pdfName, finalBlob);
          itemsSummary.push({
            fileName: pdfName,
            detail: `${(finalBlob.size / 1024).toFixed(0)} KB ${
              finalBlob.size <= bundlePdfLimitKb * 1024 ? '✓ Under limit' : '· Compressed min'
            }`,
            blob: finalBlob,
          });
        }
      }

      const zipBlob = await zip.generateAsync({ type: 'blob' });
      const cleanPrefix =
        (bundleTitle || 'Job_Admission_Pack')
          .trim()
          .replace(/[^a-zA-Z0-9-_ ]/g, '')
          .replace(/\s+/g, '_') || 'Job_Admission_Pack';

      downloadBlob(zipBlob, `${cleanPrefix}.zip`);
      setBundleSummary(itemsSummary);
    } catch (err) {
      setBundleError(err instanceof Error ? err.message : 'Failed to build application bundle.');
    } finally {
      setBundleBuilding(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 pb-24 md:pb-12 space-y-10">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
          Pro QR Studio, ID Card Composer &amp; E-Signatures
        </h1>
        <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
          Build custom styled QR codes (WiFi, vCard, URL) in SVG/PNG, perspective-crop &amp; stamp two-sided IDs, and manage reusable e-signatures.
        </p>
      </div>

      {/* PRO QR STUDIO */}
      <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
              <QrCode className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                QR Code Studio &amp; Live Decoder
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Create styled URL, WiFi &amp; vCard QR codes in high-res PNG or vector SVG
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onOpenQrCamera}
            className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            <Camera className="w-4 h-4" />
            <span>Open QR Scanner</span>
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* QR Generator */}
          <div className="lg:col-span-7 p-4 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-center sm:items-start gap-5">
            <div className="w-44 shrink-0 space-y-2.5">
              <div
                style={{ backgroundColor: qrBgColor }}
                className="w-44 rounded-xl p-2.5 border border-slate-200 dark:border-slate-700 flex flex-col items-center justify-center shadow-sm"
              >
                {qrDataUrl ? (
                  <>
                    <img
                      src={qrDataUrl}
                      alt="Generated QR code"
                      referrerPolicy="no-referrer"
                      className="w-38 h-38 object-contain"
                    />
                    {qrCaption.trim() && (
                      <div
                        style={{ color: qrFgColor }}
                        className="mt-1 text-[11px] font-bold text-center truncate w-full px-1"
                      >
                        {qrCaption.trim()}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="h-38 flex items-center justify-center">
                    <span className="text-xs text-slate-400">Enter content</span>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={!qrDataUrl}
                  onClick={handleDownloadHdQrPng}
                  title="Download 1024px HD PNG"
                  className="px-2.5 py-2 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>HD PNG</span>
                </button>
                <button
                  type="button"
                  disabled={!qrSvgString}
                  onClick={() => {
                    if (!qrSvgString) return;
                    const blob = new Blob([qrSvgString], {
                      type: 'image/svg+xml;charset=utf-8',
                    });
                    downloadBlob(blob, 'scandesk_qr.svg');
                  }}
                  className="px-2.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 disabled:opacity-40 text-white text-xs font-semibold flex items-center justify-center gap-1 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>SVG</span>
                </button>
              </div>
            </div>

            <div className="flex-1 w-full space-y-3">
              {/* Template tabs */}
              <div className="flex items-center gap-1 p-1 bg-white dark:bg-[#111827] border border-slate-200 dark:border-slate-800 rounded-lg overflow-x-auto">
                {(
                  [
                    { id: 'text', label: 'URL / Text' },
                    { id: 'wifi', label: 'WiFi' },
                    { id: 'vcard', label: 'vCard' },
                    { id: 'payment', label: 'Note / Pay' },
                  ] as const
                ).map((tpl) => (
                  <button
                    key={tpl.id}
                    type="button"
                    onClick={() => setQrTemplate(tpl.id)}
                    className={`flex-1 py-1.5 px-2.5 rounded-md text-xs font-semibold whitespace-nowrap cursor-pointer ${
                      qrTemplate === tpl.id
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                    }`}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>

              {qrTemplate === 'text' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    URL or Text Content
                  </label>
                  <input
                    type="text"
                    value={qrTextValue}
                    onChange={(e) => setQrTextValue(e.target.value)}
                    placeholder="https://genesis22.ai.studio"
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                  />
                </div>
              )}

              {qrTemplate === 'wifi' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={wifiSsid}
                    onChange={(e) => setWifiSsid(e.target.value)}
                    placeholder="WiFi Network Name (SSID)"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                  />
                  <input
                    type="text"
                    value={wifiPass}
                    onChange={(e) => setWifiPass(e.target.value)}
                    placeholder="Password"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
                  />
                  <select
                    value={wifiEnc}
                    onChange={(e) =>
                      setWifiEnc(e.target.value as 'WPA' | 'WEP' | 'nopass')
                    }
                    className="sm:col-span-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-800 dark:text-white"
                  >
                    <option value="WPA">Security: WPA / WPA2</option>
                    <option value="WEP">Security: WEP</option>
                    <option value="nopass">Open Network (No Password)</option>
                  </select>
                </div>
              )}

              {qrTemplate === 'vcard' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={vcardName}
                    onChange={(e) => setVcardName(e.target.value)}
                    placeholder="Full Name"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="text"
                    value={vcardPhone}
                    onChange={(e) => setVcardPhone(e.target.value)}
                    placeholder="Phone Number"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="text"
                    value={vcardOrg}
                    onChange={(e) => setVcardOrg(e.target.value)}
                    placeholder="Company / Organization"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                  <input
                    type="email"
                    value={vcardEmail}
                    onChange={(e) => setVcardEmail(e.target.value)}
                    placeholder="Email Address"
                    className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                  />
                </div>
              )}

              {qrTemplate === 'payment' && (
                <input
                  type="text"
                  value={payLabel}
                  onChange={(e) => setPayLabel(e.target.value)}
                  placeholder="Payment URI or reference note"
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white"
                />
              )}

              {/* QR Styling & Error Correction */}
              <div className="grid grid-cols-3 gap-2 pt-1">
                <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                  <span>Ink</span>
                  <input
                    type="color"
                    value={qrFgColor}
                    onChange={(e) => setQrFgColor(e.target.value)}
                    className="w-5 h-5 rounded cursor-pointer bg-transparent"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-medium text-slate-600 dark:text-slate-300 cursor-pointer">
                  <span>BG</span>
                  <input
                    type="color"
                    value={qrBgColor}
                    onChange={(e) => setQrBgColor(e.target.value)}
                    className="w-5 h-5 rounded cursor-pointer bg-transparent"
                  />
                </label>

                <select
                  value={qrEcc}
                  onChange={(e) =>
                    setQrEcc(e.target.value as 'L' | 'M' | 'Q' | 'H')
                  }
                  aria-label="QR error correction level"
                  className="px-2 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                >
                  <option value="L">ECC: Low</option>
                  <option value="M">ECC: Med</option>
                  <option value="Q">ECC: High</option>
                  <option value="H">ECC: Max</option>
                </select>
              </div>

              <input
                type="text"
                value={qrCaption}
                onChange={(e) => setQrCaption(e.target.value)}
                placeholder="Optional QR footer label (e.g. SCAN FOR WIFI)"
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
              />
            </div>
          </div>

          {/* Recent Decoded QR History */}
          <div className="lg:col-span-5 space-y-2.5">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-300 tabular-nums">
              Decoded QR History ({qrHistory.length})
            </h3>
            {qrHistory.length === 0 ? (
              <div className="py-12 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center text-xs text-slate-500 dark:text-slate-400">
                No scanned QR codes yet. Click &quot;Open QR Scanner&quot; to decode any QR code.
              </div>
            ) : (
              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {qrHistory.map((item) => {
                  const trimmed = item.content.trim();
                  const isUrl = /^https?:\/\//i.test(trimmed);
                  const isWifi = trimmed.startsWith('WIFI:');
                  const ssidMatch = isWifi ? trimmed.match(/S:([^;]+)/) : null;
                  return (
                    <div
                      key={item.id}
                      className="px-3.5 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-mono text-slate-800 dark:text-slate-200 truncate">
                          {ssidMatch ? `WiFi: ${ssidMatch[1]}` : trimmed}
                        </div>
                        {ssidMatch && (
                          <div className="text-[10px] text-slate-500 truncate">
                            {trimmed}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            navigator.clipboard.writeText(item.content);
                            setCopiedId(item.id);
                            setTimeout(() => setCopiedId(null), 1500);
                          }}
                          className="p-1.5 rounded-lg text-slate-500 hover:text-teal-600 dark:hover:text-teal-400 cursor-pointer"
                          aria-label="Copy QR value"
                        >
                          {copiedId === item.id ? (
                            <Check className="w-3.5 h-3.5 text-teal-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                        {isUrl && (
                          <a
                            href={trimmed}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg text-teal-600 dark:text-teal-400"
                            aria-label="Open decoded URL"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() => onDeleteQrRecord(item.id)}
                          className="p-1.5 rounded-lg text-slate-400 hover:text-rose-500 cursor-pointer"
                          aria-label="Delete QR record"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* GOVT JOB & ADMISSION PORTAL PHOTO / SIGNATURE RESIZER */}
      <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                Govt Job &amp; Admission Portal Photo Resizer
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Exact pixel crop &amp; KB target (300×300px ≤100 KB, 300×80px ≤60 KB) for Teletalk, university &amp; visa portals
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => portalInputRef.current?.click()}
            className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-teal-600 hover:bg-slate-800 dark:hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <ImagePlus className="w-4 h-4" />
            <span>{portalRawImg ? 'Change Image' : 'Upload Photo / Sign'}</span>
          </button>
          <input
            ref={portalInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              setPortalOrigBytes(file.size);
              const reader = new FileReader();
              reader.onload = () => {
                const url = String(reader.result);
                setPortalRawImg(url);
                runPortalResize(url, portalPreset);
              };
              reader.readAsDataURL(file);
              e.target.value = '';
            }}
          />
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {(Object.entries(PORTAL_PRESETS) as Array<
            [keyof typeof PORTAL_PRESETS, (typeof PORTAL_PRESETS)['job-photo']]
          >).map(([key, cfg]) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setPortalPreset(key);
                if (portalRawImg) runPortalResize(portalRawImg, key);
              }}
              className={`p-3 rounded-xl border text-left transition-colors cursor-pointer ${
                portalPreset === key
                  ? 'border-teal-600 bg-teal-50/80 dark:bg-teal-950/50'
                  : 'border-slate-200 dark:border-slate-800 hover:border-slate-400'
              }`}
            >
              <div className="text-xs font-bold text-slate-900 dark:text-white">
                {cfg.label}
              </div>
              <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                {cfg.w}×{cfg.h}px · ≤{cfg.maxKb} KB
              </div>
            </button>
          ))}
        </div>

        {portalResult && (
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <img
                src={portalResult.dataUrl}
                alt="Resized portal output"
                referrerPolicy="no-referrer"
                className="h-20 w-auto max-w-44 rounded-lg border border-slate-200 dark:border-slate-700 bg-white object-contain"
              />
              <div className="space-y-1 tabular-nums">
                <div className="text-xs font-bold text-slate-900 dark:text-white">
                  {portalResult.width} × {portalResult.height}px ·{' '}
                  {(portalResult.sizeBytes / 1024).toFixed(1)} KB
                </div>
                <div className="text-[11px] text-teal-700 dark:text-teal-400 font-medium">
                  {portalOrigBytes > 0
                    ? `Compressed from ${(portalOrigBytes / 1024).toFixed(0)} KB`
                    : 'Portal dimensions verified'}
                  {' · '}
                  {portalResult.sizeBytes <= PORTAL_PRESETS[portalPreset].maxKb * 1024
                    ? 'Under limit ✓ Ready for upload'
                    : 'Minimum JPEG size reached'}
                </div>
              </div>
            </div>

            <button
              type="button"
              disabled={portalBusy}
              onClick={() =>
                downloadBlob(
                  portalResult.blob,
                  `scandesk_${portalPreset}_${portalResult.width}x${portalResult.height}.jpg`
                )
              }
              className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>Download JPG</span>
            </button>
          </div>
        )}
      </section>

      {/* 1-CLICK JOB & UNIVERSITY APPLICATION ZIP BUNDLE */}
      <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
              <FileArchive className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900 dark:text-white">
                1-Click Job &amp; Admission Portal Bundle (.ZIP)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Package portal-exact Photo, clean white-background Signature, and merged/compressed Certificates from files or your ScanDesk library.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'teletalk', label: 'Govt Job (Teletalk)' },
                { id: 'university', label: 'University Admission' },
                { id: 'passport', label: 'Passport / Visa' },
                { id: 'custom', label: 'Custom Spec' },
              ] as const
            ).map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPackPreset(preset.id)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer whitespace-nowrap ${
                  packPreset === preset.id
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:border-teal-500'
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {packPreset === 'custom' && (
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 p-3 rounded-xl bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">Photo W (px)</span>
              <input
                type="number"
                min={100}
                max={2000}
                value={bundlePhotoSpec.w}
                onChange={(e) =>
                  setBundlePhotoSpec((s) => ({ ...s, w: Math.max(100, Number(e.target.value) || 300) }))
                }
                className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">Photo H (px)</span>
              <input
                type="number"
                min={100}
                max={2000}
                value={bundlePhotoSpec.h}
                onChange={(e) =>
                  setBundlePhotoSpec((s) => ({ ...s, h: Math.max(100, Number(e.target.value) || 300) }))
                }
                className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">Photo Max KB</span>
              <input
                type="number"
                min={15}
                max={2000}
                value={bundlePhotoSpec.maxKb}
                onChange={(e) =>
                  setBundlePhotoSpec((s) => ({ ...s, maxKb: Math.max(15, Number(e.target.value) || 100) }))
                }
                className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">Sig W×H</span>
              <div className="flex gap-1">
                <input
                  type="number"
                  min={80}
                  max={1200}
                  value={bundleSigSpec.w}
                  onChange={(e) =>
                    setBundleSigSpec((s) => ({ ...s, w: Math.max(80, Number(e.target.value) || 300) }))
                  }
                  className="w-1/2 px-1.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                />
                <input
                  type="number"
                  min={40}
                  max={600}
                  value={bundleSigSpec.h}
                  onChange={(e) =>
                    setBundleSigSpec((s) => ({ ...s, h: Math.max(40, Number(e.target.value) || 80) }))
                  }
                  className="w-1/2 px-1.5 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
                />
              </div>
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">Sig Max KB</span>
              <input
                type="number"
                min={10}
                max={500}
                value={bundleSigSpec.maxKb}
                onChange={(e) =>
                  setBundleSigSpec((s) => ({ ...s, maxKb: Math.max(10, Number(e.target.value) || 60) }))
                }
                className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
              />
            </label>
            <label className="space-y-1">
              <span className="text-[10px] font-semibold text-slate-500">PDF Limit (KB)</span>
              <input
                type="number"
                min={100}
                max={10240}
                value={bundlePdfLimitKb}
                onChange={(e) => setBundlePdfLimitKb(Math.max(100, Number(e.target.value) || 500))}
                className="w-full px-2 py-1 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 tabular-nums"
              />
            </label>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* 1. Photo Slot */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                1. Portrait Photo
              </span>
              <span className="text-[10px] font-mono text-teal-700 dark:text-teal-400 tabular-nums">
                {bundlePhotoSpec.w}×{bundlePhotoSpec.h} · ≤{bundlePhotoSpec.maxKb} KB
              </span>
            </div>
            <button
              type="button"
              onClick={() => bundlePhotoInputRef.current?.click()}
              className="w-full h-24 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-teal-500 bg-white dark:bg-slate-900 overflow-hidden flex flex-col items-center justify-center gap-1 cursor-pointer"
            >
              {bundlePhotoUrl ? (
                <img
                  src={bundlePhotoUrl}
                  alt="Bundle portrait"
                  referrerPolicy="no-referrer"
                  className="h-full w-auto object-contain"
                />
              ) : (
                <>
                  <ImagePlus className="w-5 h-5 text-slate-400" />
                  <span className="text-[11px] text-slate-500">Select Photo</span>
                </>
              )}
            </button>
            {documents.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const found = documents.find((d) => d.id === e.target.value);
                  if (found?.pages[0]?.processedUrl) {
                    setBundlePhotoUrl(found.pages[0].processedUrl);
                  }
                }}
                aria-label="Pick photo from ScanDesk library"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                <option value="">Pick page from ScanDesk Library...</option>
                {documents.slice(0, 12).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title}
                  </option>
                ))}
              </select>
            )}
            <input
              ref={bundlePhotoInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                handleFileLoad(e.target.files?.[0], setBundlePhotoUrl);
                e.target.value = '';
              }}
            />
          </div>

          {/* 2. Signature Slot */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                2. Signature
              </span>
              <span className="text-[10px] font-mono text-teal-700 dark:text-teal-400 tabular-nums">
                {bundleSigSpec.w}×{bundleSigSpec.h} · ≤{bundleSigSpec.maxKb} KB
              </span>
            </div>
            <button
              type="button"
              onClick={() => bundleSigInputRef.current?.click()}
              className="w-full h-20 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-teal-500 bg-white dark:bg-slate-900 overflow-hidden flex flex-col items-center justify-center gap-1 cursor-pointer"
            >
              {bundleSigUrl ? (
                <img
                  src={bundleSigUrl}
                  alt="Bundle signature"
                  referrerPolicy="no-referrer"
                  className="h-full w-auto object-contain p-1 bg-white"
                />
              ) : (
                <>
                  <PenTool className="w-4 h-4 text-slate-400" />
                  <span className="text-[11px] text-slate-500">Upload Signature</span>
                </>
              )}
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setShowPackSigModal(true)}
                className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-teal-700 dark:text-teal-400 hover:border-teal-500 cursor-pointer"
              >
                Draw Ink
              </button>
              {savedSignatures.length > 0 && (
                <button
                  type="button"
                  onClick={() => setBundleSigUrl(savedSignatures[0].dataUrl)}
                  className="py-1.5 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:border-teal-500 cursor-pointer"
                >
                  Use Saved
                </button>
              )}
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-600 dark:text-slate-400 cursor-pointer">
              <input
                type="checkbox"
                checked={bundleCleanSigBg}
                onChange={(e) => setBundleCleanSigBg(e.target.checked)}
                className="w-3.5 h-3.5 accent-teal-600 rounded"
              />
              <span>Whiten paper background cleanly</span>
            </label>
            <input
              ref={bundleSigInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                handleFileLoad(e.target.files?.[0], setBundleSigUrl);
                e.target.value = '';
              }}
            />
          </div>

          {/* 3. Certificates & Marksheets Slot */}
          <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900/60 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-900 dark:text-white">
                3. Certificates / NID
              </span>
              <span className="text-[10px] font-mono text-teal-700 dark:text-teal-400 tabular-nums">
                {bundleCertFiles.length + bundleCertDocIds.length} item · ≤
                {bundlePdfLimitKb >= 1024
                  ? `${(bundlePdfLimitKb / 1024).toFixed(1).replace(/\.0$/, '')} MB`
                  : `${bundlePdfLimitKb} KB`}
              </span>
            </div>
            <button
              type="button"
              onClick={() => bundleDocsInputRef.current?.click()}
              className="w-full h-18 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 hover:border-teal-500 bg-white dark:bg-slate-900 flex flex-col items-center justify-center gap-1 cursor-pointer px-2 text-center"
            >
              <Plus className="w-4 h-4 text-slate-400" />
              <span className="text-[11px] text-slate-500">
                Add Certificate PDFs &amp; Photos
              </span>
            </button>

            {documents.length > 0 && (
              <select
                value=""
                onChange={(e) => {
                  const id = e.target.value;
                  if (id && !bundleCertDocIds.includes(id)) {
                    setBundleCertDocIds((prev) => [...prev, id]);
                  }
                }}
                aria-label="Attach document from ScanDesk library"
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] text-slate-700 dark:text-slate-300 cursor-pointer"
              >
                <option value="">Attach ScanDesk Document...</option>
                {documents.slice(0, 15).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.title} ({d.pages.length}p)
                  </option>
                ))}
              </select>
            )}

            {(bundleCertFiles.length > 0 || bundleCertDocIds.length > 0) && (
              <div className="space-y-1 max-h-24 overflow-y-auto pr-1 text-[11px]">
                {bundleCertDocIds.map((docId) => {
                  const found = documents.find((d) => d.id === docId);
                  if (!found) return null;
                  return (
                    <div
                      key={docId}
                      className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                    >
                      <span className="truncate text-slate-700 dark:text-slate-300">
                        <FolderOpen className="w-3 h-3 inline mr-1 text-teal-600" />
                        {found.title}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setBundleCertDocIds((prev) => prev.filter((i) => i !== docId))
                        }
                        className="text-rose-500 hover:text-rose-600 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  );
                })}
                {bundleCertFiles.map((file, idx) => (
                  <div
                    key={`${file.name}-${idx}`}
                    className="flex items-center justify-between gap-1 px-2 py-1 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                  >
                    <span className="truncate text-slate-700 dark:text-slate-300">
                      {file.name}
                    </span>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() =>
                          setBundleCertFiles((prev) => {
                            const copy = [...prev];
                            [copy[idx - 1], copy[idx]] = [copy[idx], copy[idx - 1]];
                            return copy;
                          })
                        }
                        className="p-0.5 text-slate-400 hover:text-teal-600 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === bundleCertFiles.length - 1}
                        onClick={() =>
                          setBundleCertFiles((prev) => {
                            const copy = [...prev];
                            [copy[idx], copy[idx + 1]] = [copy[idx + 1], copy[idx]];
                            return copy;
                          })
                        }
                        className="p-0.5 text-slate-400 hover:text-teal-600 disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setBundleCertFiles((prev) => prev.filter((_, i) => i !== idx))
                        }
                        className="p-0.5 text-rose-500 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <input
              ref={bundleDocsInputRef}
              type="file"
              accept="application/pdf,image/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files) {
                  setBundleCertFiles((prev) => [...prev, ...Array.from(e.target.files!)]);
                }
                e.target.value = '';
              }}
            />
          </div>
        </div>

        {bundleError && (
          <div className="p-3 rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/50 text-xs text-rose-700 dark:text-rose-300">
            {bundleError}
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={bundleTitle}
              onChange={(e) => setBundleTitle(e.target.value)}
              placeholder="Bundle zip name"
              className="w-full sm:w-56 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-500"
            />
            <div className="flex items-center gap-1">
              {[500, 1024, 2048].map((kb) => (
                <button
                  key={kb}
                  type="button"
                  onClick={() => setBundlePdfLimitKb(kb)}
                  className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold cursor-pointer tabular-nums ${
                    bundlePdfLimitKb === kb
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
                  }`}
                >
                  PDF ≤{kb >= 1024 ? `${kb / 1024}MB` : `${kb}KB`}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={
              bundleBuilding ||
              (!bundlePhotoUrl &&
                !bundleSigUrl &&
                bundleCertFiles.length === 0 &&
                bundleCertDocIds.length === 0)
            }
            onClick={handleBuildApplicationBundle}
            className="px-5 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-45 text-white text-xs font-semibold flex items-center gap-2 cursor-pointer"
          >
            {bundleBuilding ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Packaging Portal Bundle...</span>
              </>
            ) : (
              <>
                <FileArchive className="w-4 h-4" />
                <span>Generate 1-Click Portal .ZIP</span>
              </>
            )}
          </button>
        </div>

        {bundleSummary && bundleSummary.length > 0 && (
          <div className="p-4 rounded-xl border border-teal-200 dark:border-teal-800 bg-teal-50/70 dark:bg-teal-950/40 grid grid-cols-1 sm:grid-cols-3 gap-3">
            {bundleSummary.map((item) => (
              <div
                key={item.fileName}
                className="p-3 rounded-lg bg-white dark:bg-slate-900 border border-teal-100 dark:border-slate-800 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  {item.previewUrl && (
                    <img
                      src={item.previewUrl}
                      alt={item.fileName}
                      referrerPolicy="no-referrer"
                      className="w-10 h-10 rounded object-contain bg-white border border-slate-200 shrink-0"
                    />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-slate-900 dark:text-white truncate">
                      {item.fileName}
                    </div>
                    <div className="text-[11px] font-mono text-teal-700 dark:text-teal-400 tabular-nums mt-0.5 truncate">
                      {item.detail}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => downloadBlob(item.blob, item.fileName)}
                  className="p-1.5 rounded-lg border border-slate-200 dark:border-slate-700 hover:border-teal-500 text-teal-600 dark:text-teal-400 shrink-0 cursor-pointer"
                  title={`Download ${item.fileName}`}
                >
                  <Download className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8 items-start">
        {/* Two-Sided ID Card Composer */}
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
                <CreditCard className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Pro ID Card &amp; Passport Sheet Studio
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Crop card edges, pick photocopy/color presets, and preview live A4 sheets
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {backImg && frontImg && (
                <button
                  type="button"
                  onClick={() => {
                    const f = frontImg;
                    setFrontImg(backImg);
                    setBackImg(f);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-[11px] font-semibold text-slate-700 dark:text-slate-300 hover:border-teal-500 flex items-center gap-1 cursor-pointer"
                  title="Swap Front & Back"
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 text-teal-600" />
                  <span>Swap</span>
                </button>
              )}
              {onOpenIdCamera && (
                <button
                  type="button"
                  onClick={onOpenIdCamera}
                  className="px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-teal-400" />
                  <span>Camera</span>
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Document Name
              </label>
              <input
                type="text"
                value={cardTitle}
                onChange={(e) => setCardTitle(e.target.value)}
                className="w-full px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Sheet Layout Preset
              </label>
              <select
                value={idLayout}
                onChange={(e) => setIdLayout(e.target.value as IdLayout)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-800 dark:text-white focus:outline-none focus:border-teal-600 cursor-pointer"
              >
                <option value="a4-vertical">A4 Vertical (Front Top / Back Bottom)</option>
                <option value="a4-horizontal">A4 Horizontal (Side by Side)</option>
                <option value="passport">Passport Bio Sheet (Large Format)</option>
                <option value="passport-8grid">8-Copy Passport Photo Sheet (A4 Cut-Guides)</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Front Side
                </span>
                {frontImg && (
                  <button
                    type="button"
                    onClick={() => openCropForSide('front')}
                    className="text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1 cursor-pointer"
                  >
                    <Crop className="w-3 h-3" />
                    <span>Crop &amp; Straighten</span>
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => frontInputRef.current?.click()}
                className="w-full aspect-[1.58/1] rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 overflow-hidden flex flex-col items-center justify-center gap-1.5 cursor-pointer"
              >
                {frontImg ? (
                  <img
                    src={frontImg}
                    alt="ID Front"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <>
                    <ImagePlus className="w-5 h-5 text-slate-400" />
                    <span className="text-xs text-slate-500">Upload Front</span>
                  </>
                )}
              </button>
              <input
                ref={frontInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  handleFileLoad(e.target.files?.[0], setFrontImg);
                  e.target.value = '';
                }}
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Back Side (Optional)
                </span>
                {backImg && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openCropForSide('back')}
                      className="text-[11px] font-semibold text-teal-600 dark:text-teal-400 hover:underline flex items-center gap-1 cursor-pointer"
                    >
                      <Crop className="w-3 h-3" />
                      <span>Crop</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBackImg(null)}
                      className="text-[11px] text-rose-500 hover:underline cursor-pointer"
                    >
                      Remove
                    </button>
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => backInputRef.current?.click()}
                className="w-full aspect-[1.58/1] rounded-xl border-2 border-dashed border-slate-200 dark:border-slate-700 hover:border-teal-500 bg-slate-50 dark:bg-slate-900 overflow-hidden flex flex-col items-center justify-center gap-1.5 cursor-pointer"
              >
                {backImg ? (
                  <img
                    src={backImg}
                    alt="ID Back"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <>
                    <ImagePlus className="w-5 h-5 text-slate-400" />
                    <span className="text-xs text-slate-500">Upload Back</span>
                  </>
                )}
              </button>
              <input
                ref={backInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  handleFileLoad(e.target.files?.[0], setBackImg);
                  e.target.value = '';
                }}
              />
            </div>
          </div>

          {/* Card Filter & Cut-Guides */}
          <div className="space-y-2.5">
            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
              <span className="text-[11px] font-semibold text-slate-500 shrink-0">Tone:</span>
              {(
                [
                  { id: 'clear', label: 'Clear Color' },
                  { id: 'magic', label: 'Super Magic' },
                  { id: 'bw', label: 'B&W Photocopy' },
                  { id: 'deshadow', label: 'De-Shadow' },
                  { id: 'original', label: 'Original' },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setCardFilter(f.id);
                    setEnhanceCards(f.id !== 'original');
                  }}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold whitespace-nowrap cursor-pointer ${
                    cardFilter === f.id
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-center pt-1">
              <label className="flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cardCutGuides}
                  onChange={(e) => setCardCutGuides(e.target.checked)}
                  className="w-4 h-4 accent-teal-600 rounded cursor-pointer"
                />
                <span>Dashed scissor cut-guides</span>
              </label>

              <input
                type="text"
                value={verificationStamp}
                onChange={(e) => setVerificationStamp(e.target.value)}
                placeholder="Optional stamp (e.g. KYC VERIFICATION)"
                className="px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs text-slate-900 dark:text-white focus:outline-none focus:border-teal-600"
              />
            </div>
          </div>

          {/* Live Composed A4 Sheet Preview */}
          {idPreviewUrl && (
            <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-semibold">Live Sheet Print Preview</span>
                <span className="font-mono">{idLayout}</span>
              </div>
              <div className="flex justify-center">
                <img
                  src={idPreviewUrl}
                  alt="Live ID Sheet Preview"
                  referrerPolicy="no-referrer"
                  className="max-h-56 w-auto rounded border border-slate-300 dark:border-slate-700 shadow-sm bg-white"
                />
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              disabled={!frontImg || composing}
              onClick={handleGenerateSheet}
              className="py-3 px-4 rounded-xl bg-teal-600 hover:bg-teal-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              {composing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Composing Sheet...</span>
                </>
              ) : (
                <>
                  <Sparkles className="w-4 h-4" />
                  <span>Open in Studio</span>
                </>
              )}
            </button>

            <button
              type="button"
              disabled={!frontImg || composing}
              onClick={handleDownloadSheetPdf}
              className="py-3 px-4 rounded-xl bg-slate-900 dark:bg-slate-800 hover:bg-slate-800 dark:hover:bg-slate-700 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              <FileDown className="w-4 h-4 text-teal-400" />
              <span>Export Print PDF</span>
            </button>
          </div>
        </section>

        {/* E-Signature Vault */}
        <section className="bg-white dark:bg-[#111827] rounded-2xl border border-slate-200 dark:border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-teal-50 dark:bg-teal-950/60 text-teal-700 dark:text-teal-400 flex items-center justify-center">
                <PenTool className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-base font-bold text-slate-900 dark:text-white">
                  Saved E-Signatures
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Reuse your signatures inside any scanned contract or form
                </p>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowSigModal(true)}
              className="px-3.5 py-2 rounded-xl bg-slate-900 dark:bg-teal-600 hover:bg-slate-800 dark:hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>New</span>
            </button>
          </div>

          {savedSignatures.length === 0 ? (
            <div className="py-14 rounded-xl border border-dashed border-slate-200 dark:border-slate-700 text-center space-y-3">
              <p className="text-xs text-slate-500 dark:text-slate-400">
                No signatures saved yet. Create one to stamp onto contracts and forms.
              </p>
              <button
                type="button"
                onClick={() => setShowSigModal(true)}
                className="px-4 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold cursor-pointer"
              >
                Draw First Signature
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {savedSignatures.map((sig) => (
                <div
                  key={sig.id}
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-checkered flex items-center justify-between gap-2"
                >
                  <img
                    src={sig.dataUrl}
                    alt="Saved signature"
                    referrerPolicy="no-referrer"
                    className="h-14 w-auto object-contain"
                  />
                  <button
                    type="button"
                    onClick={() => onDeleteSignature(sig.id)}
                    className="p-2 rounded-lg bg-white/90 dark:bg-slate-900 hover:bg-rose-50 text-rose-600 dark:text-rose-400 border border-slate-200 dark:border-slate-700 cursor-pointer"
                    aria-label="Delete signature"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {showSigModal && (
        <SignaturePadModal
          onClose={() => setShowSigModal(false)}
          onSave={(dataUrl) => {
            onSaveSignature({
              id: `sig-${Date.now()}`,
              dataUrl,
              createdAt: Date.now(),
            });
            setShowSigModal(false);
          }}
        />
      )}

      {showPackSigModal && (
        <SignaturePadModal
          onClose={() => setShowPackSigModal(false)}
          onSave={(dataUrl) => {
            setBundleSigUrl(dataUrl);
            onSaveSignature({
              id: `sig-${Date.now()}`,
              dataUrl,
              createdAt: Date.now(),
            });
            setShowPackSigModal(false);
          }}
        />
      )}

      {cropSide && (
        <PerspectiveCropper
          imageUrl={cropSide.imageUrl}
          initialCorners={cropSide.corners}
          initialRotation={0}
          onCancel={() => setCropSide(null)}
          onApply={async (corners, rotation) => {
            const side = cropSide.side;
            const src = cropSide.imageUrl;
            setCropSide(null);
            const warped = await perspectiveWarp(src, corners, rotation);
            if (side === 'front') {
              setFrontImg(warped.dataUrl);
            } else {
              setBackImg(warped.dataUrl);
            }
          }}
        />
      )}
    </div>
  );
};
