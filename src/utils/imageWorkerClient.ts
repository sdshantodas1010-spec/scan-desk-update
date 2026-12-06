import { Point, ScanFilter } from '../types/scanner';
import {
  BookSpineOptions,
  detectBookSpineAndFlatten,
  runCoreFilterOnPixelBuffer,
  warpPixelBuffer,
} from './pixelAlgorithms';

interface PendingJob {
  resolve: (data: { buffer: ArrayBuffer; spineX?: number; spinePos?: number }) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let workerInstance: Worker | null = null;
let workerFailed = false;
let nextId = 1;
const pendingJobs = new Map<number, PendingJob>();

function getWorker(): Worker | null {
  if (workerFailed || typeof Worker === 'undefined') return null;
  if (workerInstance) return workerInstance;
  try {
    const w = new Worker(
      new URL('../workers/imageProcessor.worker.ts', import.meta.url),
      { type: 'module' }
    );
    w.onmessage = (e: MessageEvent) => {
      const { id, ok, buffer, spineX, spinePos, error } = e.data || {};
      const job = pendingJobs.get(id);
      if (!job) return;
      pendingJobs.delete(id);
      clearTimeout(job.timer);
      if (ok && buffer) {
        job.resolve({ buffer, spineX, spinePos });
      } else {
        job.reject(new Error(error || 'Worker failed'));
      }
    };
    w.onerror = () => {
      workerFailed = true;
      for (const [, job] of pendingJobs) {
        clearTimeout(job.timer);
        job.reject(new Error('Worker crashed'));
      }
      pendingJobs.clear();
      workerInstance = null;
    };
    workerInstance = w;
    return w;
  } catch {
    workerFailed = true;
    return null;
  }
}

function runWorkerJob(
  payload: Record<string, unknown>,
  transferBuffer: ArrayBuffer
): Promise<{ buffer: ArrayBuffer; spineX?: number; spinePos?: number }> {
  const worker = getWorker();
  if (!worker) {
    return Promise.reject(new Error('Worker unavailable'));
  }

  const id = nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingJobs.delete(id);
      reject(new Error('Worker timeout'));
    }, 15000);
    pendingJobs.set(id, { resolve, reject, timer });
    worker.postMessage({ ...payload, id, buffer: transferBuffer }, [transferBuffer]);
  });
}

export async function runFilterAsync(
  imageData: ImageData,
  filter: ScanFilter,
  brightness: number,
  contrast: number,
  sharpness = 25
): Promise<ImageData> {
  const needsPixelPass =
    filter !== 'original' || brightness !== 0 || contrast !== 0 || sharpness > 0;
  if (!needsPixelPass) return imageData;

  const copy = new Uint8ClampedArray(imageData.data);
  try {
    const res = await runWorkerJob(
      {
        type: 'filter',
        width: imageData.width,
        height: imageData.height,
        filter,
        brightness,
        contrast,
        sharpness,
      },
      copy.buffer
    );
    return new ImageData(
      new Uint8ClampedArray(res.buffer),
      imageData.width,
      imageData.height
    );
  } catch {
    const fallback = new Uint8ClampedArray(imageData.data);
    runCoreFilterOnPixelBuffer(
      fallback,
      imageData.width,
      imageData.height,
      filter,
      brightness,
      contrast,
      sharpness
    );
    return new ImageData(fallback, imageData.width, imageData.height);
  }
}

export async function warpPixelsAsync(
  srcImageData: ImageData,
  outW: number,
  outH: number,
  srcPts: [Point, Point, Point, Point]
): Promise<ImageData> {
  const copy = new Uint8ClampedArray(srcImageData.data);
  try {
    const res = await runWorkerJob(
      {
        type: 'warp',
        srcW: srcImageData.width,
        srcH: srcImageData.height,
        outW,
        outH,
        srcPts,
      },
      copy.buffer
    );
    return new ImageData(new Uint8ClampedArray(res.buffer), outW, outH);
  } catch {
    const outData = warpPixelBuffer(
      srcImageData.data,
      srcImageData.width,
      srcImageData.height,
      outW,
      outH,
      srcPts
    );
    const cleanOut = new Uint8ClampedArray(outData.length);
    cleanOut.set(outData);
    return new ImageData(cleanOut, outW, outH);
  }
}

export async function flattenBookSpineAsync(
  imageData: ImageData,
  options?: BookSpineOptions
): Promise<{ imageData: ImageData; spineX: number; spinePos: number }> {
  const copy = new Uint8ClampedArray(imageData.data);
  try {
    const res = await runWorkerJob(
      {
        type: 'spine',
        width: imageData.width,
        height: imageData.height,
        options,
      },
      copy.buffer
    );
    const defaultPos = Math.floor(
      (options?.axis === 'horizontal' ? imageData.height : imageData.width) / 2
    );
    const pos = res.spinePos ?? res.spineX ?? defaultPos;
    return {
      imageData: new ImageData(
        new Uint8ClampedArray(res.buffer),
        imageData.width,
        imageData.height
      ),
      spineX: pos,
      spinePos: pos,
    };
  } catch {
    const fallback = new Uint8ClampedArray(imageData.data);
    const { spineX, spinePos } = detectBookSpineAndFlatten(
      fallback,
      imageData.width,
      imageData.height,
      options
    );
    return {
      imageData: new ImageData(fallback, imageData.width, imageData.height),
      spineX,
      spinePos,
    };
  }
}
