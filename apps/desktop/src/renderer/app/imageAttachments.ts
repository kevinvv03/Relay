export interface ImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  size: number;
}

const ALLOWED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
]);
const MAX_RAW_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DIMENSION = 1280;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;

export function isValidImageDataUrl(url: unknown): url is string {
  return typeof url === "string" && SAFE_DATA_IMAGE_RE.test(url) && url.length <= 4 * 1024 * 1024;
}

export async function processImageFile(file: File): Promise<ImageAttachment> {
  const mime = file.type.toLowerCase();
  if (!ALLOWED_IMAGE_TYPES.has(mime)) {
    throw new Error(`「${file.name}」格式不支持，仅支持 PNG、JPG、WebP、GIF 图片`);
  }
  if (file.size <= 0 || file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error(`图片「${file.name}」超过 5 MB 限制`);
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error(`读取图片「${file.name}」失败`));
    reader.readAsDataURL(file);
  });

  // Preserve animated GIFs without re-encoding if compact.
  if (mime === "image/gif" && isValidImageDataUrl(rawDataUrl)) {
    return {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || "image.gif",
      mimeType: mime,
      dataUrl: rawDataUrl,
      size: file.size,
    };
  }

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error(`无法解析图片「${file.name}」`));
    el.src = rawDataUrl;
  });

  if (img.width <= 0 || img.height <= 0) {
    throw new Error(`图片「${file.name}」尺寸无效`);
  }

  const scale = Math.min(1, MAX_DIMENSION / Math.max(img.width, img.height));
  if (scale === 1 && rawDataUrl.length <= 1024 * 1024 && isValidImageDataUrl(rawDataUrl)) {
    return {
      id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: file.name || "image.png",
      mimeType: mime,
      dataUrl: rawDataUrl,
      size: file.size,
    };
  }

  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(img.width * scale));
  canvas.height = Math.max(1, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("当前环境无法处理图片缩放");
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

  let outMime = "image/webp";
  let encoded = canvas.toDataURL(outMime, 0.86);
  if (!isValidImageDataUrl(encoded)) {
    outMime = "image/png";
    encoded = canvas.toDataURL(outMime);
  }
  if (!isValidImageDataUrl(encoded)) {
    throw new Error(`图片「${file.name}」压缩后仍超出传输上限`);
  }

  return {
    id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: file.name || "image.webp",
    mimeType: outMime,
    dataUrl: encoded,
    size: file.size,
  };
}

export function extractImageFilesFromClipboard(
  data: DataTransfer | null | undefined,
): File[] {
  if (!data) return [];
  const out: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind === "file" && item.type.startsWith("image/")) {
      const f = item.getAsFile();
      if (f) out.push(f);
    }
  }
  if (out.length === 0) {
    for (const f of Array.from(data.files ?? [])) {
      if (f.type.startsWith("image/")) out.push(f);
    }
  }
  return out;
}
