import { Point, ScanFilter } from '../types/scanner';
import {
  BookSpineOptions,
  detectBookSpineAndFlatten,
  runCoreFilterOnPixelBuffer,
  warpPixelBuffer,
} from '../utils/pixelAlgorithms';

type WorkerRequest =
  | {
      id: number;
      type: 'filter';
      buffer: ArrayBuffer;
      width: number;
      height: number;
      filter: ScanFilter;
      brightness: number;
      contrast: number;
      sharpness: number;
    }
  | {
      id: number;
      type: 'warp';
      buffer: ArrayBuffer;
      srcW: number;
      srcH: number;
      outW: number;
      outH: number;
      srcPts: [Point, Point, Point, Point];
    }
  | {
      id: number;
      type: 'spine';
      buffer: ArrayBuffer;
      width: number;
      height: number;
      options?: BookSpineOptions;
    };

self.onmessage = (e: MessageEvent<WorkerRequest>) => {
  const msg = e.data;
  try {
    if (msg.type === 'filter') {
      const data = new Uint8ClampedArray(msg.buffer);
      runCoreFilterOnPixelBuffer(
        data,
        msg.width,
        msg.height,
        msg.filter,
        msg.brightness,
        msg.contrast,
        msg.sharpness
      );
      const outBuf = data.buffer;
      self.postMessage({ id: msg.id, ok: true, buffer: outBuf }, { transfer: [outBuf] });
      return;
    }

    if (msg.type === 'warp') {
      const srcData = new Uint8ClampedArray(msg.buffer);
      const outData = warpPixelBuffer(
        srcData,
        msg.srcW,
        msg.srcH,
        msg.outW,
        msg.outH,
        msg.srcPts
      );
      const outBuf = outData.buffer;
      self.postMessage({ id: msg.id, ok: true, buffer: outBuf }, { transfer: [outBuf] });
      return;
    }

    if (msg.type === 'spine') {
      const data = new Uint8ClampedArray(msg.buffer);
      const { spineX, spinePos } = detectBookSpineAndFlatten(
        data,
        msg.width,
        msg.height,
        msg.options
      );
      const outBuf = data.buffer;
      self.postMessage(
        { id: msg.id, ok: true, buffer: outBuf, spineX, spinePos },
        { transfer: [outBuf] }
      );
    }
  } catch (err) {
    self.postMessage({
      id: msg.id,
      ok: false,
      error: err instanceof Error ? err.message : 'Worker processing failed',
    });
  }
};
