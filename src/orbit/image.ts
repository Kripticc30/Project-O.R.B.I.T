import type { OrbitAttachment } from './types';

export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB target for fast mobile/cloud payloads
export const MAX_RAW_UPLOAD_BYTES = 15 * 1024 * 1024; // 15 MB hard browser guard
export const MAX_BATCH_IMAGES = 12;

export type ImagePrepTarget = 'cloud' | 'local-vision' | 'local-ocr';

export function normalizeAttachmentList(
  attachments?: OrbitAttachment[] | null,
  single?: OrbitAttachment | null,
  maxLimit = MAX_BATCH_IMAGES
): OrbitAttachment[] {
  const safeLimit = Math.min(MAX_BATCH_IMAGES, Math.max(1, Math.round(maxLimit)));
  if (Array.isArray(attachments) && attachments.length > 0) {
    return attachments.slice(0, safeLimit);
  }
  return single ? [single] : [];
}

function makeAttachmentId(): string {
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export async function fileToAttachment(file: File): Promise<OrbitAttachment> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a standard image file (PNG, JPG, or WebP).');
  }
  if (file.size > MAX_RAW_UPLOAD_BYTES) {
    throw new Error('That image is over 15 MB. Please pick a smaller image.');
  }

  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.readAsDataURL(file);
  });

  const commaIndex = dataUrl.indexOf(',');
  const base64 = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : '';
  return {
    id: makeAttachmentId(),
    name: file.name || 'image',
    mimeType: file.type || 'image/jpeg',
    data: base64,
    previewUrl: dataUrl,
    sizeBytes: file.size,
  };
}

/**
 * Pure helper computing safe downscale/center-crop bounds so extreme aspect ratios
 * and oversized screenshots never overflow local vision projectors or cloud limits.
 */
export function computeSafeCropBounds(
  srcWidth: number,
  srcHeight: number,
  maxDimension: number,
  maxAspectRatio = 3
): {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
  dw: number;
  dh: number;
  cropped: boolean;
} {
  let sx = 0;
  let sy = 0;
  let sw = Math.max(1, srcWidth);
  let sh = Math.max(1, srcHeight);
  let cropped = false;

  if (sw / sh > maxAspectRatio) {
    const targetSw = Math.round(sh * maxAspectRatio);
    sx = Math.round((sw - targetSw) / 2);
    sw = targetSw;
    cropped = true;
  } else if (sh / sw > maxAspectRatio) {
    const targetSh = Math.round(sw * maxAspectRatio);
    sy = Math.round((sh - targetSh) / 2);
    sh = targetSh;
    cropped = true;
  }

  const scale = Math.min(1, maxDimension / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  return { sx, sy, sw, sh, dw, dh, cropped };
}

/**
 * Resizes/compresses (and optionally crops extreme aspect ratios) client-side via canvas.
 */
export async function resizeAttachment(
  attachment: OrbitAttachment,
  maxDimension = 1024,
  quality = 0.8,
  options?: { cropExtremeAspect?: boolean; grayscaleContrast?: boolean }
): Promise<OrbitAttachment> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('Unable to resize this image.'));
    el.src = attachment.previewUrl;
  });

  const bounds = options?.cropExtremeAspect
    ? computeSafeCropBounds(img.width, img.height, maxDimension, 3)
    : (() => {
        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
        return {
          sx: 0,
          sy: 0,
          sw: img.width,
          sh: img.height,
          dw: Math.max(1, Math.round(img.width * scale)),
          dh: Math.max(1, Math.round(img.height * scale)),
          cropped: false,
        };
      })();

  const canvas = document.createElement('canvas');
  canvas.width = bounds.dw;
  canvas.height = bounds.dh;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Image compression is unavailable on this device.');
  }

  if (options?.grayscaleContrast) {
    ctx.filter = 'grayscale(100%) contrast(135%)';
  }
  ctx.drawImage(img, bounds.sx, bounds.sy, bounds.sw, bounds.sh, 0, 0, bounds.dw, bounds.dh);
  ctx.filter = 'none';

  const outMime = 'image/jpeg';
  const compressedUrl = canvas.toDataURL(outMime, quality);
  const base64 = compressedUrl.split(',')[1] ?? '';
  const estimatedBytes = Math.round((base64.length * 3) / 4);

  return {
    id: attachment.id,
    name: attachment.name.replace(/\.[^.]+$/, '') + '.jpg',
    mimeType: outMime,
    data: base64,
    previewUrl: compressedUrl,
    sizeBytes: estimatedBytes,
  };
}

/**
 * Automatically optimizes an image for its target inference route to prevent
 * HTTP 413 / context-size overflows while keeping code text sharp for OCR.
 */
export async function prepareImageForInference(
  attachment: OrbitAttachment,
  target: ImagePrepTarget,
  batchSize = 1,
  options?: { lowEndMode?: boolean }
): Promise<{ attachment: OrbitAttachment; optimized: boolean }> {
  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return { attachment, optimized: false };
  }

  const tightBatch = batchSize >= 3 || Boolean(options?.lowEndMode);
  const lowEnd = Boolean(options?.lowEndMode);
  const profile =
    target === 'local-vision'
      ? {
          maxDim: lowEnd ? 512 : tightBatch ? 640 : 768,
          quality: lowEnd ? 0.66 : tightBatch ? 0.72 : 0.78,
          byteLimit: lowEnd ? 280 * 1024 : tightBatch ? 420 * 1024 : 700 * 1024,
          cropExtreme: true,
          ocrBoost: false,
        }
      : target === 'local-ocr'
        ? {
            maxDim: lowEnd ? 960 : tightBatch ? 1280 : 1400,
            quality: lowEnd ? 0.74 : tightBatch ? 0.82 : 0.88,
            byteLimit: lowEnd ? 640 * 1024 : tightBatch ? 950 * 1024 : 1.5 * 1024 * 1024,
            cropExtreme: false,
            ocrBoost: true,
          }
        : {
            maxDim: lowEnd ? 768 : tightBatch ? 960 : 1024,
            quality: lowEnd ? 0.7 : tightBatch ? 0.76 : 0.82,
            byteLimit: lowEnd ? 520 * 1024 : tightBatch ? 750 * 1024 : 1.2 * 1024 * 1024,
            cropExtreme: false,
            ocrBoost: false,
          };

  const shouldProcess =
    target === 'local-vision' || target === 'local-ocr' || attachment.sizeBytes > profile.byteLimit;
  if (!shouldProcess) {
    return { attachment, optimized: false };
  }

  try {
    const processed = await resizeAttachment(attachment, profile.maxDim, profile.quality, {
      cropExtremeAspect: profile.cropExtreme,
      grayscaleContrast: profile.ocrBoost,
    });
    return { attachment: processed, optimized: true };
  } catch {
    return { attachment, optimized: false };
  }
}

/**
 * Sequentially downscales/compresses a batch of images (capped at maxLimit, default MAX_BATCH_IMAGES)
 * so 8 GB RAM laptops and low-end Android devices never spike memory decoding all canvases at once.
 */
export async function prepareBatchImages(
  attachments: OrbitAttachment[],
  target: ImagePrepTarget,
  options?: { maxLimit?: number; lowEndMode?: boolean }
): Promise<{ attachments: OrbitAttachment[]; optimizedCount: number }> {
  const safeLimit = Math.min(
    MAX_BATCH_IMAGES,
    Math.max(1, Math.round(options?.maxLimit ?? MAX_BATCH_IMAGES))
  );
  const capped = attachments.slice(0, safeLimit);
  const out: OrbitAttachment[] = [];
  let optimizedCount = 0;

  for (const item of capped) {
    const prep = await prepareImageForInference(item, target, capped.length, {
      lowEndMode: options?.lowEndMode,
    });
    out.push(prep.attachment);
    if (prep.optimized) optimizedCount += 1;
  }

  return { attachments: out, optimizedCount };
}

