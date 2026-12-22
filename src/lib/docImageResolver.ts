/**
 * Lumina Translate — Web Studio Image Display & Offline Export Resolver
 * - Routes remote HTTP(S) article images through the local safe anti-hotlink proxy (`/api/doc/image-proxy`)
 * - Resolves all document images into verified raster data URLs for standalone offline HTML export
 */

import { bytesToDataUrl, type ParsedDocument } from './docParser';

const SAFE_RASTER_DATA_URI_RE =
  /^data:image\/(?:png|jpe?g|webp|gif|avif|bmp);base64,[a-zA-Z0-9+/=\s]+$/i;

export function buildWebImageDisplayUrl(
  imageSrc?: string,
  imageDataUrl?: string,
  sourceUrl?: string,
): string {
  if (imageDataUrl && SAFE_RASTER_DATA_URI_RE.test(imageDataUrl.trim())) {
    return imageDataUrl.trim();
  }
  const src = String(imageSrc || '').trim();
  if (!src) return '';
  if (SAFE_RASTER_DATA_URI_RE.test(src)) return src;
  if (/^https?:\/\//i.test(src)) {
    const params = new URLSearchParams({ url: src });
    if (sourceUrl && /^https?:\/\//i.test(sourceUrl)) {
      params.set('referer', sourceUrl);
    }
    return `/api/doc/image-proxy?${params.toString()}`;
  }
  return '';
}

/**
 * Resolves all image blocks in a ParsedDocument into standalone offline raster data URLs
 * (using already-embedded DOCX data URLs directly, and fetching remote images via local proxy
 * with bounded concurrency so single-file HTML export works 100% offline).
 */
export async function resolveDocumentImagesForOfflineExport(
  doc: ParsedDocument,
  maxImages = 60,
): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  const remoteTasks: Array<{ paraId: string; proxyUrl: string }> = [];

  const enqueueOrStore = (key: string, dataUrl?: string, src?: string) => {
    if (dataUrl && SAFE_RASTER_DATA_URI_RE.test(dataUrl)) {
      result[key] = dataUrl;
      return;
    }
    const cleanSrc = (src || '').trim();
    if (SAFE_RASTER_DATA_URI_RE.test(cleanSrc)) {
      result[key] = cleanSrc;
      return;
    }
    if (/^https?:\/\//i.test(cleanSrc) && remoteTasks.length < maxImages) {
      const proxyUrl = buildWebImageDisplayUrl(cleanSrc, undefined, doc.sourceUrl);
      if (proxyUrl) {
        remoteTasks.push({ paraId: key, proxyUrl });
      }
    }
  };

  for (const para of doc.paragraphs) {
    if (para.kind !== 'image') continue;
    enqueueOrStore(para.id, para.imageDataUrl, para.imageSrc);
    if (para.galleryImages && para.galleryImages.length > 0) {
      para.galleryImages.forEach((item, idx) => {
        enqueueOrStore(`${para.id}:g${idx}`, item.dataUrl, item.src);
      });
    }
  }

  if (remoteTasks.length === 0) return result;

  const CONCURRENCY = 6;
  let cursor = 0;

  const worker = async () => {
    while (cursor < remoteTasks.length) {
      const idx = cursor++;
      const task = remoteTasks[idx];
      if (!task) break;
      try {
        const resp = await fetch(task.proxyUrl);
        if (!resp.ok) continue;
        const mime = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        if (!/^image\/(?:png|jpe?g|webp|gif|avif|bmp)$/i.test(mime)) continue;
        const buf = await resp.arrayBuffer();
        if (buf.byteLength === 0 || buf.byteLength > 10 * 1024 * 1024) continue;
        result[task.paraId] = bytesToDataUrl(buf, mime);
      } catch {
        // Keep fallback URL if a remote image fails
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, remoteTasks.length) }, () => worker()));
  return result;
}
