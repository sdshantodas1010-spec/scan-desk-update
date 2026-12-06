export class ApiRequestError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

export async function postApiJson<T>(
  url: string,
  payload: Record<string, unknown>
): Promise<T> {
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const rawText = await resp.text();
  let parsed: Record<string, unknown> | null = null;
  try {
    parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
  } catch {
    parsed = null;
  }

  if (!parsed) {
    const trimmed = rawText.trim().toLowerCase();
    if (trimmed.startsWith('<!doctype') || trimmed.startsWith('<html')) {
      throw new ApiRequestError(
        'Server gateway returned an HTML page instead of JSON. Please refresh or retry in a moment.',
        resp.status || 500,
        'NON_JSON_GATEWAY'
      );
    }
    throw new ApiRequestError(
      rawText.slice(0, 180) || `Request failed (HTTP ${resp.status}).`,
      resp.status || 500,
      'INVALID_JSON'
    );
  }

  if (!resp.ok) {
    const msg =
      typeof parsed.error === 'string' && parsed.error
        ? parsed.error
        : `Request failed (HTTP ${resp.status}).`;
    const code = typeof parsed.code === 'string' ? parsed.code : undefined;
    throw new ApiRequestError(msg, resp.status, code);
  }

  return parsed as T;
}

export async function compactImageForUpload(
  src: string,
  maxDim = 1800,
  quality = 0.88
): Promise<{ dataUrl: string; mimeType: string }> {
  if (typeof document === 'undefined') {
    return { dataUrl: src, mimeType: 'image/jpeg' };
  }

  let resolvedSrc = src;
  if (!src.startsWith('data:')) {
    const res = await fetch(src);
    const blob = await res.blob();
    resolvedSrc = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error('Failed to read image data.'));
      reader.readAsDataURL(blob);
    });
  }

  return new Promise<{ dataUrl: string; mimeType: string }>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const w = img.naturalWidth || 900;
        const h = img.naturalHeight || 1200;
        const scale = Math.min(1, maxDim / Math.max(w, h));
        const outW = Math.max(64, Math.round(w * scale));
        const outH = Math.max(64, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve({ dataUrl: resolvedSrc, mimeType: 'image/jpeg' });
          return;
        }
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, outW, outH);
        ctx.drawImage(img, 0, 0, outW, outH);
        const dataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve({ dataUrl, mimeType: 'image/jpeg' });
      } catch {
        resolve({ dataUrl: resolvedSrc, mimeType: 'image/jpeg' });
      }
    };
    img.onerror = () => resolve({ dataUrl: resolvedSrc, mimeType: 'image/jpeg' });
    img.src = resolvedSrc;
  });
}
