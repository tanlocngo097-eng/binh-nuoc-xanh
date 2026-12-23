export interface BrowserEnvInfo {
  isZalo: boolean;
  isIOS: boolean;
  isAndroid: boolean;
  isMobile: boolean;
  isInAppBrowser: boolean;
  recommendedBrowser: 'Safari' | 'Chrome' | 'Chrome/Safari';
}

export interface FileMediaCheck {
  ok: boolean;
  isVideo: boolean;
  isHeic: boolean;
  isImage: boolean;
  ext: string;
}

const IMAGE_EXTENSIONS = new Set([
  'jpg',
  'jpeg',
  'png',
  'webp',
  'heic',
  'heif',
  'bmp',
  'gif',
  'avif',
]);

const HEIC_EXTENSIONS = new Set(['heic', 'heif']);

const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'mov',
  'm4v',
  'webm',
  '3gp',
  '3gpp',
  'mkv',
  'avi',
  'ogv',
  'flv',
  'wmv',
  'ts',
  'mts',
  'm2ts',
]);

function getExtension(fileName: string): string {
  const parts = fileName.toLowerCase().trim().split('.');
  return parts.length > 1 ? parts[parts.length - 1] : '';
}

/**
 * Nhận diện môi trường trình duyệt (đặc biệt là Zalo In-App Browser trên Android/iOS).
 */
export function detectBrowserEnv(userAgent?: string): BrowserEnvInfo {
  const ua =
    userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');

  const isZalo = /zalo|zalotheme|zalolanguage/i.test(ua);
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIOS || isAndroid || /Mobile/i.test(ua);
  const isInAppBrowser =
    isZalo || /FBAN|FBAV|FB_IAB|Instagram|Line\/|MicroMessenger|wv\)/i.test(ua);

  const recommendedBrowser: 'Safari' | 'Chrome' | 'Chrome/Safari' = isIOS
    ? 'Safari'
    : isAndroid
    ? 'Chrome'
    : 'Chrome/Safari';

  return {
    isZalo,
    isIOS,
    isAndroid,
    isMobile,
    isInAppBrowser,
    recommendedBrowser,
  };
}

/**
 * Kiểm tra tệp trả về từ <input type="file"> (chịu lỗi thiếu file.type trên Zalo WebView).
 * Phân biệt rõ video (khi WebView mở nhầm chế độ quay), ảnh HEIC/HEIF, và ảnh hợp lệ.
 */
export function inspectPickedMediaFile(file: File): FileMediaCheck {
  const mime = (file.type || '').toLowerCase().trim();
  const ext = getExtension(file.name || '');

  const isVideo = mime.startsWith('video/') || VIDEO_EXTENSIONS.has(ext);
  if (isVideo) {
    return { ok: false, isVideo: true, isHeic: false, isImage: false, ext };
  }

  const isHeic =
    mime === 'image/heic' ||
    mime === 'image/heif' ||
    mime === 'image/heic-sequence' ||
    mime === 'image/heif-sequence' ||
    HEIC_EXTENSIONS.has(ext);

  const isImage =
    mime.startsWith('image/') ||
    IMAGE_EXTENSIONS.has(ext) ||
    // Một số bản Zalo WebView Android trả mime rỗng và tên tệp không có đuôi chuẩn
    (mime === '' && ext === '' && file.size > 0);

  return {
    ok: isImage,
    isVideo: false,
    isHeic,
    isImage,
    ext,
  };
}

/**
 * Sao chép văn bản an toàn, có fallback execCommand cho Zalo WebView cũ.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy copy method for WebViews that restrict Clipboard API
    }
  }

  if (typeof document === 'undefined') return false;
  let textarea: HTMLTextAreaElement | null = null;
  try {
    textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.top = '-9999px';
    textarea.style.left = '-9999px';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (textarea && textarea.parentNode) {
      textarea.parentNode.removeChild(textarea);
    }
  }
}
