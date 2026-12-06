import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  BookOpen,
  Camera,
  Check,
  Copy,
  CreditCard,
  ExternalLink,
  FileStack,
  Grid3X3,
  ImagePlus,
  QrCode,
  RotateCcw,
  ScanLine,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import { Point } from '../types/scanner';
import {
  composeIdCardSheet,
  detectCornersFromCanvas,
  loadImage,
} from '../utils/imageProcessing';
import { analyzeScanFrameHealth } from '../utils/pixelAlgorithms';

export type ScanCaptureMode = 'document' | 'book' | 'batch' | 'id-card' | 'qr';

interface CameraScannerModalProps {
  initialMode?: ScanCaptureMode;
  onClose: () => void;
  onComplete: (images: string[], mode: ScanCaptureMode) => void;
  onQrDecoded?: (content: string) => void;
}

export const CameraScannerModal: React.FC<CameraScannerModalProps> = ({
  initialMode = 'document',
  onClose,
  onComplete,
  onQrDecoded,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sampleCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [mode, setMode] = useState<ScanCaptureMode>(initialMode);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [showGrid, setShowGrid] = useState(true);
  const [torchOn, setTorchOn] = useState(false);
  const [autoCapture, setAutoCapture] = useState(initialMode === 'document');
  const [soundOn, setSoundOn] = useState(true);
  const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
  const [zoomLevel, setZoomLevel] = useState<number>(1);
  const [shutterFlash, setShutterFlash] = useState(false);

  // Live edge detection overlay state
  const [liveCorners, setLiveCorners] = useState<[Point, Point, Point, Point] | null>(
    null
  );
  const [autoCountdown, setAutoCountdown] = useState<number | null>(null);
  const [frameHealthHint, setFrameHealthHint] = useState<string | null>(null);
  const stableFramesRef = useRef(0);
  const prevCornersRef = useRef<[Point, Point, Point, Point] | null>(null);

  // Batch & ID Card queues
  const [capturedQueue, setCapturedQueue] = useState<string[]>([]);
  const [idFront, setIdFront] = useState<string | null>(null);
  const [idBack, setIdBack] = useState<string | null>(null);
  const [isComposingId, setIsComposingId] = useState(false);
  const [dragActive, setDragActive] = useState(false);

  // QR decoded state
  const [qrResult, setQrResult] = useState<string | null>(null);
  const [qrCopied, setQrCopied] = useState(false);
  const [qrError, setQrError] = useState<string | null>(null);

  const stopStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
  };

  useEffect(() => {
    let active = true;
    const startCamera = async () => {
      stopStream();
      setCameraError(null);
      setCameraReady(false);

      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        setCameraError(
          'Camera API unavailable in this browser. Upload photos or drop files below.'
        );
        return;
      }

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: facingMode },
            width: { ideal: 2560 },
            height: { ideal: 1920 },
          },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          setCameraReady(true);
        }
      } catch {
        if (active) {
          setCameraError(
            'Camera permission was declined or no camera is connected. You can upload document or QR photos directly below.'
          );
        }
      }
    };

    startCamera();
    return () => {
      active = false;
      stopStream();
    };
  }, [facingMode]);

  const handleCapturedImage = useCallback(
    async (dataUrl: string) => {
      if (mode === 'document') {
        stopStream();
        onComplete([dataUrl], mode);
        return;
      }

      if (mode === 'batch' || mode === 'book') {
        setCapturedQueue((prev) => [...prev, dataUrl]);
        return;
      }

      if (mode === 'id-card') {
        if (!idFront) {
          setIdFront(dataUrl);
        } else {
          setIdBack(dataUrl);
        }
      }
    },
    [mode, idFront, onComplete]
  );

  const playShutterClick = useCallback(() => {
    if (!soundOn) return;
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext })
          .webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(1150, now);
      osc.frequency.exponentialRampToValueAtTime(220, now + 0.055);
      gain.gain.setValueAtTime(0.14, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.065);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.07);
      setTimeout(() => ctx.close().catch(() => {}), 150);
    } catch {
      // Ignore audio blocks
    }
  }, [soundOn]);

  const handleCaptureFrame = useCallback(() => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth === 0 || video.videoHeight === 0) {
      return;
    }

    playShutterClick();
    setShutterFlash(true);
    setTimeout(() => setShutterFlash(false), 160);

    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const cropW = Math.round(vw / zoomLevel);
    const cropH = Math.round(vh / zoomLevel);
    const sx = Math.round((vw - cropW) / 2);
    const sy = Math.round((vh - cropH) / 2);

    const canvas = document.createElement('canvas');
    canvas.width = vw;
    canvas.height = vh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(video, sx, sy, cropW, cropH, 0, 0, vw, vh);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    handleCapturedImage(dataUrl);
  }, [cameraReady, zoomLevel, handleCapturedImage, playShutterClick]);

  useEffect(() => {
    if (!cameraReady || !videoRef.current) return;

    const interval = setInterval(() => {
      const video = videoRef.current;
      if (!video || video.readyState < 2) return;

      if (!sampleCanvasRef.current) {
        sampleCanvasRef.current = document.createElement('canvas');
      }
      const canvas = sampleCanvasRef.current;

      if (mode === 'qr' && !qrResult) {
        const w = Math.min(720, video.videoWidth || 720);
        const h = Math.round(
          (w / Math.max(1, video.videoWidth || 720)) * (video.videoHeight || 540)
        );
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, w, h);
        const imgData = ctx.getImageData(0, 0, w, h);
        const code = jsQR(imgData.data, w, h, { inversionAttempts: 'attemptBoth' });
        if (code && code.data) {
          setQrResult(code.data);
          setQrError(null);
          onQrDecoded?.(code.data);
        }
        return;
      }

      if (mode === 'document' || mode === 'batch' || mode === 'book') {
        canvas.width = 160;
        canvas.height = 120;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, 160, 120);

        const stats = analyzeScanFrameHealth(ctx.getImageData(0, 0, 160, 120).data, 160, 120);
        if (stats.meanLum < 95 && !torchOn) {
          setFrameHealthHint('Low Light · Tap Flash for clearer text');
        } else if (stats.glareRatio > 0.35) {
          setFrameHealthHint('Glare Spot · Tilt slightly to avoid shine');
        } else if (stats.blurScore < 6.0) {
          setFrameHealthHint('Hold Steady · Refocusing edge');
        } else {
          setFrameHealthHint(null);
        }

        if ((mode === 'document' || mode === 'batch') && autoCapture) {
          const { corners, confidence } = detectCornersFromCanvas(canvas);
          if (confidence > 0.25) {
            setLiveCorners(corners);
            const prev = prevCornersRef.current;
            let steady = false;
            if (prev) {
              const delta = corners.reduce(
                (acc, pt, idx) =>
                  acc + Math.hypot(pt.x - prev[idx].x, pt.y - prev[idx].y),
                0
              );
              steady = delta < 0.08;
            }
            prevCornersRef.current = corners;

            if (steady) {
              stableFramesRef.current += 1;
              const rem = Math.max(1, 4 - Math.floor(stableFramesRef.current / 2));
              setAutoCountdown(rem);
              if (stableFramesRef.current >= 7) {
                stableFramesRef.current = 0;
                setAutoCountdown(null);
                handleCaptureFrame();
              }
            } else {
              stableFramesRef.current = 0;
              setAutoCountdown(null);
            }
          } else {
            setLiveCorners(null);
            stableFramesRef.current = 0;
            setAutoCountdown(null);
          }
        } else {
          setLiveCorners(null);
          setAutoCountdown(null);
        }
      } else {
        setFrameHealthHint(null);
        setLiveCorners(null);
        setAutoCountdown(null);
      }
    }, 240);

    return () => clearInterval(interval);
  }, [cameraReady, mode, autoCapture, torchOn, qrResult, handleCaptureFrame, onQrDecoded]);

  const toggleTorch = async () => {
    if (!streamRef.current) return;
    const track = streamRef.current.getVideoTracks()[0];
    if (!track) return;
    try {
      const next = !torchOn;
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setCameraError('Hardware flash/torch is only supported on compatible mobile cameras.');
      setTimeout(() => setCameraError(null), 2600);
    }
  };

  const decodeQrFromDataUrl = async (dataUrl: string) => {
    setQrError(null);
    try {
      const img = await loadImage(dataUrl);
      const canvas = document.createElement('canvas');
      const maxDim = 1000;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight, 1));
      canvas.width = Math.round(img.naturalWidth * scale);
      canvas.height = Math.round(img.naturalHeight * scale);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(imgData.data, canvas.width, canvas.height);
      if (code && code.data) {
        setQrResult(code.data);
        onQrDecoded?.(code.data);
      } else {
        setQrError('No QR code detected in that image. Try a clearer photo.');
      }
    } catch {
      setQrError('Could not decode this image file. Please choose a valid JPG or PNG.');
    }
  };

  const readFiles = (files: FileList | File[]) => {
    const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
    if (imageFiles.length === 0) return;

    Promise.all(
      imageFiles.map(
        (file) =>
          new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsDataURL(file);
          })
      )
    ).then((urls) => {
      if (mode === 'qr') {
        decodeQrFromDataUrl(urls[0]);
      } else if (mode === 'book') {
        stopStream();
        onComplete(urls, 'book');
      } else if (mode === 'document') {
        stopStream();
        onComplete(urls, urls.length > 1 ? 'batch' : 'document');
      } else if (mode === 'batch') {
        setCapturedQueue((prev) => [...prev, ...urls]);
      } else if (mode === 'id-card') {
        if (!idFront) {
          setIdFront(urls[0]);
          if (urls[1]) setIdBack(urls[1]);
        } else {
          setIdBack(urls[0]);
        }
      }
    });
  };

  const handleFinishIdCard = async () => {
    if (!idFront) return;
    setIsComposingId(true);
    try {
      const sheet = await composeIdCardSheet(idFront, idBack, { enhanceCards: true });
      stopStream();
      onComplete([sheet.dataUrl], 'id-card');
    } finally {
      setIsComposingId(false);
    }
  };

  const handleFinishBatch = () => {
    if (capturedQueue.length === 0) return;
    stopStream();
    onComplete(capturedQueue, mode === 'book' ? 'book' : 'batch');
  };

  const isUrl = qrResult ? /^https?:\/\//i.test(qrResult.trim()) : false;

  return (
    <div className="fixed inset-0 z-50 bg-[#050811]/95 flex flex-col">
      {/* Top Camera Toolbar */}
      <div className="h-16 px-4 sm:px-6 flex items-center justify-between border-b border-slate-800 text-white shrink-0">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => {
              stopStream();
              onClose();
            }}
            className="w-10 h-10 rounded-lg flex items-center justify-center text-slate-300 hover:text-white hover:bg-slate-800 transition-colors cursor-pointer"
            aria-label="Close scanner"
          >
            <X className="w-5 h-5" />
          </button>
          <div>
            <h2 className="text-sm font-semibold text-white">Optical Scanner</h2>
            <p className="text-xs text-slate-400">
              {mode === 'document' &&
                (autoCapture ? 'Auto-edge detection active' : 'Manual capture or import')}
              {mode === 'book' && 'Align open book spine along center dashed line (auto splits L+R)'}
              {mode === 'batch' && `Batch tray · ${capturedQueue.length} page(s)`}
              {mode === 'id-card' &&
                (!idFront
                  ? 'Step 1 of 2 · Front Side'
                  : !idBack
                  ? 'Step 2 of 2 · Back Side'
                  : 'Both sides captured')}
              {mode === 'qr' && 'Point camera at QR code or import QR image'}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {(mode === 'document' || mode === 'batch') && (
            <button
              type="button"
              onClick={() => setAutoCapture((v) => !v)}
              className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                autoCapture
                  ? 'bg-teal-600 text-white'
                  : 'bg-slate-800 text-slate-300 hover:text-white'
              }`}
            >
              <ScanLine className="w-4 h-4" />
              <span className="hidden sm:inline">
                {autoCapture ? 'Auto On' : 'Auto Off'}
              </span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowGrid((v) => !v)}
            className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              showGrid
                ? 'bg-teal-600/20 text-teal-300 border border-teal-500/40'
                : 'bg-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            <Grid3X3 className="w-4 h-4" />
            <span className="hidden sm:inline">Grid</span>
          </button>
          <button
            type="button"
            onClick={toggleTorch}
            className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              torchOn
                ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                : 'bg-slate-800 text-slate-300 hover:text-white'
            }`}
          >
            <Zap className="w-4 h-4" />
            <span className="hidden sm:inline">Flash</span>
          </button>
          <button
            type="button"
            onClick={() => setSoundOn((v) => !v)}
            className={`px-3 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              soundOn
                ? 'bg-slate-800 text-teal-300'
                : 'bg-slate-800/60 text-slate-500 hover:text-slate-300'
            }`}
            aria-label={soundOn ? 'Mute shutter sound' : 'Unmute shutter sound'}
          >
            {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={() =>
              setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))
            }
            className="px-3 py-2 rounded-lg text-xs font-medium bg-slate-800 text-slate-300 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span className="hidden sm:inline">Flip</span>
          </button>
        </div>
      </div>

      {/* Center Viewfinder */}
      <div
        className="flex-1 relative flex items-center justify-center p-4 overflow-hidden"
        onDragOver={(e) => {
          e.preventDefault();
          setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (e.dataTransfer.files) readFiles(e.dataTransfer.files);
        }}
      >
        {!cameraError ? (
          <div className="relative w-full max-w-3xl h-full max-h-[64vh] bg-black rounded-2xl overflow-hidden border border-slate-800 flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              style={{
                transform: `scale(${zoomLevel})`,
                transition: 'transform 160ms ease-out',
              }}
              className="w-full h-full object-contain"
            />

            {shutterFlash && (
              <div className="pointer-events-none absolute inset-0 bg-white/75 transition-opacity" />
            )}

            {cameraReady && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 flex items-center gap-1 p-1 rounded-full bg-slate-950/80 border border-slate-700/80 backdrop-blur-sm z-10">
                {[1, 1.5, 2, 3].map((z) => (
                  <button
                    key={z}
                    type="button"
                    onClick={() => setZoomLevel(z)}
                    className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold tabular-nums cursor-pointer transition-colors ${
                      zoomLevel === z
                        ? 'bg-teal-600 text-white'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {z}x
                  </button>
                ))}
              </div>
            )}

            {showGrid && mode !== 'qr' && (
              <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
                {Array.from({ length: 9 }).map((_, idx) => (
                  <div key={idx} className="border border-white/10" />
                ))}
              </div>
            )}

            {liveCorners && (
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 w-full h-full"
              >
                <polygon
                  points={liveCorners
                    .map((p) => `${p.x * 100},${p.y * 100}`)
                    .join(' ')}
                  fill="rgba(20, 184, 166, 0.14)"
                  stroke="#14b8a6"
                  strokeWidth="0.6"
                />
              </svg>
            )}

            {autoCountdown !== null ? (
              <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 px-4 py-1.5 rounded-lg bg-teal-600 text-white text-xs font-semibold shadow-lg tabular-nums">
                Hold steady · Capturing in {autoCountdown}
              </div>
            ) : (
              frameHealthHint && (
                <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-lg bg-slate-950/85 border border-amber-500/40 text-amber-200 text-xs font-medium shadow-lg whitespace-nowrap">
                  {frameHealthHint}
                </div>
              )
            )}

            {mode === 'book' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-[88%] h-[82%] border-2 border-teal-400/90 rounded-xl relative grid grid-cols-2">
                  <div className="border-r-2 border-dashed border-amber-400/90 flex items-end justify-center pb-3">
                    <span className="px-2.5 py-1 rounded bg-slate-950/80 text-[11px] font-semibold text-teal-300">
                      Left Page
                    </span>
                  </div>
                  <div className="flex items-end justify-center pb-3">
                    <span className="px-2.5 py-1 rounded bg-slate-950/80 text-[11px] font-semibold text-teal-300">
                      Right Page
                    </span>
                  </div>
                </div>
              </div>
            )}

            {mode === 'id-card' && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-[78%] max-w-md aspect-[1.586/1] border-2 border-teal-400 rounded-xl shadow-[0_0_0_9999px_rgba(2,6,23,0.45)] flex items-end justify-center pb-3">
                  <span className="px-3 py-1 rounded bg-slate-950/80 text-xs font-medium text-teal-300">
                    {!idFront ? 'Align ID Card Front' : 'Align ID Card Back'}
                  </span>
                </div>
              </div>
            )}

            {mode === 'qr' && !qrResult && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="w-56 h-56 border-2 border-teal-400 rounded-2xl shadow-[0_0_0_9999px_rgba(2,6,23,0.5)] flex items-end justify-center pb-3">
                  <span className="px-3 py-1 rounded bg-slate-950/80 text-xs font-medium text-teal-300">
                    Center QR Code
                  </span>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div
            className={`w-full max-w-xl rounded-2xl border-2 border-dashed p-8 text-center transition-colors ${
              dragActive
                ? 'border-teal-400 bg-teal-950/30'
                : 'border-slate-700 bg-slate-900/70'
            }`}
          >
            <div className="w-14 h-14 rounded-2xl bg-slate-800 text-teal-400 flex items-center justify-center mx-auto mb-4">
              <Upload className="w-7 h-7" />
            </div>
            <h3 className="text-lg font-semibold text-white mb-2">
              {mode === 'qr' ? 'Upload QR Code Image' : 'Import Document Photos'}
            </h3>
            <p className="text-sm text-slate-400 max-w-md mx-auto mb-6">
              {cameraError}
            </p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              <ImagePlus className="w-4 h-4" />
              <span>Choose Photos from Device</span>
            </button>
          </div>
        )}

        {/* QR Result Card */}
        {mode === 'qr' && (qrResult || qrError) && (
          <div className="absolute bottom-6 left-4 right-4 max-w-lg mx-auto bg-slate-900 border border-slate-700 rounded-2xl p-4 shadow-2xl space-y-3">
            {qrError ? (
              <p className="text-xs text-rose-300">{qrError}</p>
            ) : (
              <>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-teal-400">
                    QR Code Decoded
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setQrResult(null);
                      setQrError(null);
                    }}
                    className="text-xs text-slate-400 hover:text-white cursor-pointer"
                  >
                    Scan Again
                  </button>
                </div>
                <div className="p-3 rounded-xl bg-slate-950 border border-slate-800 text-xs text-slate-200 font-mono break-all max-h-28 overflow-y-auto">
                  {qrResult}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (qrResult) {
                        navigator.clipboard.writeText(qrResult);
                        setQrCopied(true);
                        setTimeout(() => setQrCopied(false), 1600);
                      }
                    }}
                    className="px-3.5 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                  >
                    {qrCopied ? (
                      <Check className="w-3.5 h-3.5 text-teal-400" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{qrCopied ? 'Copied' : 'Copy'}</span>
                  </button>
                  {isUrl && qrResult && (
                    <a
                      href={qrResult.trim()}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3.5 py-2 rounded-lg bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Open Link</span>
                    </a>
                  )}
                </div>
              </>
            )}
          </div>
        )}

        {/* ID Card Dual Preview */}
        {mode === 'id-card' && (idFront || idBack) && (
          <div className="absolute bottom-4 left-4 right-4 max-w-xl mx-auto bg-slate-900/95 border border-slate-700 rounded-xl p-3 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-16 h-11 rounded bg-slate-800 border border-slate-700 overflow-hidden flex items-center justify-center text-[11px] text-slate-400">
                {idFront ? (
                  <img
                    src={idFront}
                    alt="ID Front"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  'Front'
                )}
              </div>
              <div className="w-16 h-11 rounded bg-slate-800 border border-slate-700 overflow-hidden flex items-center justify-center text-[11px] text-slate-400">
                {idBack ? (
                  <img
                    src={idBack}
                    alt="ID Back"
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  'Back'
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setIdFront(null);
                  setIdBack(null);
                }}
                className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-300 hover:bg-slate-800 cursor-pointer"
              >
                Reset
              </button>
              <button
                type="button"
                disabled={isComposingId}
                onClick={handleFinishIdCard}
                className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-500 text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                <Check className="w-4 h-4" />
                <span>{isComposingId ? 'Building Sheet...' : 'Create A4 ID Sheet'}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Batch Queue Thumbnail Strip inside Camera */}
      {mode === 'batch' && capturedQueue.length > 0 && (
        <div className="bg-slate-950/90 border-t border-slate-800 px-4 py-2.5 flex items-center gap-2.5 overflow-x-auto">
          {capturedQueue.map((url, idx) => (
            <div
              key={idx}
              className="relative shrink-0 w-12 h-16 rounded-lg overflow-hidden border border-slate-700 group"
            >
              <img
                src={url}
                alt={`Captured ${idx + 1}`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <button
                type="button"
                onClick={() =>
                  setCapturedQueue((prev) => prev.filter((_, i) => i !== idx))
                }
                className="absolute inset-0 bg-black/60 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center cursor-pointer"
                aria-label="Remove shot"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Bottom Controls */}
      <div className="bg-slate-900 border-t border-slate-800 px-4 py-4 shrink-0">
        <div className="max-w-3xl mx-auto flex flex-col gap-4">
          <div className="flex items-center justify-center gap-2 overflow-x-auto">
            {(
              [
                { id: 'document', label: 'Single Doc', icon: Camera },
                { id: 'book', label: 'Book 2-Page', icon: BookOpen },
                { id: 'batch', label: 'Batch Pages', icon: FileStack },
                { id: 'id-card', label: 'ID Card', icon: CreditCard },
                { id: 'qr', label: 'QR Code', icon: QrCode },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = mode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setMode(item.id);
                    setQrResult(null);
                    setQrError(null);
                  }}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-teal-600 text-white'
                      : 'text-slate-400 hover:text-white hover:bg-slate-800'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-4">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-w-[110px] px-3.5 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <ImagePlus className="w-4 h-4 text-teal-400" />
              <span>Import Photo</span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple={mode === 'batch' || mode === 'id-card'}
              className="hidden"
              onChange={(e) => {
                if (e.target.files) readFiles(e.target.files);
                e.target.value = '';
              }}
            />

            {mode !== 'qr' ? (
              <button
                type="button"
                disabled={!cameraReady}
                onClick={handleCaptureFrame}
                aria-label="Capture photo"
                className="w-16 h-16 rounded-full border-4 border-white bg-teal-600 hover:bg-teal-500 disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center active:scale-95 transition-all cursor-pointer shadow-lg"
              >
                <span className="w-12 h-12 rounded-full border border-white/40" />
              </button>
            ) : (
              <div className="text-xs text-slate-400 font-medium">
                Live QR Scanner Active
              </div>
            )}

            <div className="min-w-[110px] flex justify-end">
              {mode === 'batch' && capturedQueue.length > 0 ? (
                <button
                  type="button"
                  onClick={handleFinishBatch}
                  className="px-4 py-2.5 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer tabular-nums"
                >
                  <Check className="w-4 h-4" />
                  <span>Review ({capturedQueue.length})</span>
                </button>
              ) : (
                <span className="text-xs text-slate-500 hidden sm:inline">
                  Auto edge crop ready
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
