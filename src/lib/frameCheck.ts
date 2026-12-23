import { APP_CONFIG } from '../config';

export type FrameIssueCode =
  | 'ok'
  | 'too_dark'
  | 'too_bright'
  | 'blurry'
  | 'frozen'
  | 'empty';

export interface FrameCheckResult {
  ok: boolean;
  code: FrameIssueCode;
  message: string;
  brightness: number;
  contrastStd: number;
  sharpness: number;
  lightingWarning: string | null;
  dhash: string;
  frameDelta: number;
  signature: Float32Array;
}

export interface CoverGuideCrop {
  sx: number;
  sy: number;
  sWidth: number;
  sHeight: number;
}

/**
 * Tính vùng Center Crop (mặc định 65% chiều rộng/cao) khớp chính xác đường viền hiển thị
 * trên khung video CSS `object-cover`.
 */
export function computeGuideCropRect(
  natW: number,
  natH: number,
  displayW: number,
  displayH: number
): CoverGuideCrop {
  let coverX = 0;
  let coverY = 0;
  let coverW = natW;
  let coverH = natH;

  if (displayW > 0 && displayH > 0) {
    const srcRatio = natW / natH;
    const dstRatio = displayW / displayH;
    if (srcRatio > dstRatio) {
      coverW = natH * dstRatio;
      coverX = (natW - coverW) / 2;
    } else {
      coverH = natW / dstRatio;
      coverY = (natH - coverH) / 2;
    }
  }

  const guideW = coverW * APP_CONFIG.CENTER_CROP.widthRatio;
  const guideH = coverH * APP_CONFIG.CENTER_CROP.heightRatio;
  const sx = coverX + (coverW - guideW) / 2;
  const sy = coverY + (coverH - guideH) / 2;

  return { sx, sy, sWidth: guideW, sHeight: guideH };
}

/**
 * Tính 64-bit dHash (16 ký tự hex) phục vụ so sánh 2 góc chụp (mặt trước vs góc xoay).
 */
export function computeDHash(lum: Float32Array, w: number, h: number): string {
  const outW = 9;
  const outH = 8;
  const grid = new Float32Array(outW * outH);

  for (let gy = 0; gy < outH; gy++) {
    const y0 = Math.floor((gy * h) / outH);
    const y1 = Math.max(y0 + 1, Math.min(h, Math.floor(((gy + 1) * h) / outH)));
    for (let gx = 0; gx < outW; gx++) {
      const x0 = Math.floor((gx * w) / outW);
      const x1 = Math.max(x0 + 1, Math.min(w, Math.floor(((gx + 1) * w) / outW)));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          sum += lum[y * w + x];
          count += 1;
        }
      }
      grid[gy * outW + gx] = count > 0 ? sum / count : 0;
    }
  }

  let binary = '';
  for (let y = 0; y < outH; y++) {
    for (let x = 0; x < outH; x++) {
      binary += grid[y * outW + x] > grid[y * outW + x + 1] ? '1' : '0';
    }
  }

  let hex = '';
  for (let i = 0; i < 64; i += 4) {
    hex += parseInt(binary.slice(i, i + 4), 2).toString(16);
  }
  return hex;
}

/**
 * Tính 64-bit dHash trực tiếp từ canvas đã center-crop (dùng cho luồng fallback chọn/chụp ảnh rời).
 */
export function computeCanvasDHash(canvas: HTMLCanvasElement): string {
  const sampleW = 64;
  const sampleH = 64;
  const ctx = getScratchContext(sampleW, sampleH);
  if (!ctx || !canvas.width || !canvas.height) return '';
  ctx.clearRect(0, 0, sampleW, sampleH);
  ctx.drawImage(canvas, 0, 0, canvas.width, canvas.height, 0, 0, sampleW, sampleH);
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  const total = sampleW * sampleH;
  const lum = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    lum[i] = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
  }
  return computeDHash(lum, sampleW, sampleH);
}

export function hammingDistanceHex(hexA: string, hexB: string): number {
  const a = (hexA ?? '').trim().toLowerCase();
  const b = (hexB ?? '').trim().toLowerCase();
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 64;

  const padA = a.padStart(maxLen, '0');
  const padB = b.padStart(maxLen, '0');

  let dist = 0;
  for (let i = 0; i < maxLen; i++) {
    const va = parseInt(padA[i], 16);
    const vb = parseInt(padB[i], 16);
    if (Number.isNaN(va) || Number.isNaN(vb)) {
      dist += 4;
      continue;
    }
    let x = va ^ vb;
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

/**
 * Center Crop chính xác vùng khung trung tâm (mặc định 65% x 65%) thành canvas vuông 224x224
 * để đưa trực tiếp vào mô hình Teachable Machine.
 * - KHÔNG xóa nền tự động
 * - KHÔNG thêm viền giả letterbox (giữ đúng phân phối ảnh gốc khi train AI)
 */
export function captureGuideFrameCanvas(
  video: HTMLVideoElement,
  displayW: number,
  displayH: number
): HTMLCanvasElement {
  const natW = video.videoWidth;
  const natH = video.videoHeight;
  if (!natW || !natH) {
    throw new Error('Camera chưa sẵn sàng.');
  }

  const crop = computeGuideCropRect(natW, natH, displayW, displayH);
  const size = APP_CONFIG.AI_INPUT_SIZE;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Trình duyệt không hỗ trợ Canvas.');

  // Fill entire 224x224 canvas cleanly without artificial borders (object-cover inside cropped region)
  const scale = Math.max(size / crop.sWidth, size / crop.sHeight);
  const dw = crop.sWidth * scale;
  const dh = crop.sHeight * scale;
  ctx.drawImage(
    video,
    crop.sx,
    crop.sy,
    crop.sWidth,
    crop.sHeight,
    (size - dw) / 2,
    (size - dh) / 2,
    dw,
    dh
  );
  return canvas;
}

let scratchCanvas: HTMLCanvasElement | null = null;
let scratchCtx: CanvasRenderingContext2D | null = null;

function getScratchContext(w: number, h: number): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
  }
  if (scratchCanvas.width !== w) scratchCanvas.width = w;
  if (scratchCanvas.height !== h) scratchCanvas.height = h;
  if (!scratchCtx) {
    scratchCtx = scratchCanvas.getContext('2d', { willReadFrequently: true });
  }
  return scratchCtx;
}

/**
 * Kiểm tra cực nhẹ ở Pha 1 (không tách nền, không ép hình học cứng, không chạy AI):
 * Chỉ xác nhận camera sống, đủ sáng, có chi tiết và tạm nét để đổi màu nhẹ viền khung căn.
 */
export function runFramePreCheck(
  video: HTMLVideoElement,
  displayW: number,
  displayH: number,
  prevSignature: Float32Array | null,
  frozenCount: number
): FrameCheckResult {
  const natW = video.videoWidth;
  const natH = video.videoHeight;
  const sampleW = 64;
  const sampleH = 64;

  const ctx = getScratchContext(sampleW, sampleH);

  if (!ctx || !natW || !natH) {
    return {
      ok: false,
      code: 'frozen',
      message: 'Đang chờ tín hiệu từ camera...',
      brightness: 0,
      contrastStd: 0,
      sharpness: 0,
      lightingWarning: null,
      dhash: '',
      frameDelta: 0,
      signature: new Float32Array(0),
    };
  }

  let data: Uint8ClampedArray;
  const crop = computeGuideCropRect(natW, natH, displayW, displayH);
  ctx.clearRect(0, 0, sampleW, sampleH);
  ctx.drawImage(
    video,
    crop.sx,
    crop.sy,
    crop.sWidth,
    crop.sHeight,
    0,
    0,
    sampleW,
    sampleH
  );
  data = ctx.getImageData(0, 0, sampleW, sampleH).data;

  const total = sampleW * sampleH;
  const lum = new Float32Array(total);
  let lumSum = 0;
  for (let i = 0; i < total; i++) {
    const idx = i * 4;
    const l = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
    lum[i] = l;
    lumSum += l;
  }
  const brightness = lumSum / total;

  // Compact 16x16 signature to detect frozen camera feeds
  const sigW = 16;
  const sigH = 16;
  const signature = new Float32Array(sigW * sigH);
  for (let sy = 0; sy < sigH; sy++) {
    for (let sx = 0; sx < sigW; sx++) {
      signature[sy * sigW + sx] = lum[sy * 4 * sampleW + sx * 4];
    }
  }
  let frameDelta = 99;
  if (prevSignature && prevSignature.length === signature.length) {
    let diff = 0;
    for (let i = 0; i < signature.length; i++) {
      diff += Math.abs(signature[i] - prevSignature[i]);
    }
    frameDelta = diff / signature.length;
  }

  const dhash = computeDHash(lum, sampleW, sampleH);

  let gradSum = 0;
  let gradCount = 0;
  let varSum = 0;
  for (let y = 1; y < sampleH - 1; y++) {
    for (let x = 1; x < sampleW - 1; x++) {
      const p = y * sampleW + x;
      const gx = lum[p + 1] - lum[p - 1];
      const gy = lum[p + sampleW] - lum[p - sampleW];
      gradSum += Math.hypot(gx, gy);
      gradCount += 1;
      const d = lum[p] - brightness;
      varSum += d * d;
    }
  }
  const sharpness = gradSum / Math.max(1, gradCount);
  const contrastStd = Math.sqrt(varSum / Math.max(1, gradCount));

  // Detect uneven lighting / strong shadow split (top vs bottom, left vs right)
  let topSum = 0;
  let botSum = 0;
  let leftSum = 0;
  let rightSum = 0;
  const halfH = sampleH >> 1;
  const halfW = sampleW >> 1;
  for (let y = 0; y < sampleH; y++) {
    for (let x = 0; x < sampleW; x++) {
      const l = lum[y * sampleW + x];
      if (y < halfH) topSum += l;
      else botSum += l;
      if (x < halfW) leftSum += l;
      else rightSum += l;
    }
  }
  const halfCount = (sampleW * sampleH) / 2;
  const unevenV = Math.abs(topSum - botSum) / halfCount;
  const unevenH = Math.abs(leftSum - rightSum) / halfCount;
  const maxUneven = Math.max(unevenV, unevenH);

  let lightingWarning: string | null = null;
  if (brightness < APP_CONFIG.SCAN_GUIDE.warnLowBrightness) {
    lightingWarning =
      'Ánh sáng yếu — hãy đưa bình ra chỗ sáng hơn để AI dễ đạt ngưỡng 90%';
  } else if (brightness > APP_CONFIG.SCAN_GUIDE.warnHighBrightness) {
    lightingWarning =
      'Ánh sáng hơi gắt / ngược sáng — xoay nhẹ bình tránh chói đèn';
  } else if (
    contrastStd >= APP_CONFIG.SCAN_GUIDE.warnHighContrastStd ||
    maxUneven >= APP_CONFIG.SCAN_GUIDE.warnUnevenLumaDiff
  ) {
    lightingWarning =
      'Chênh sáng mạnh (nửa sáng nửa bóng râm) — chỉnh góc để ánh sáng đều hơn';
  }

  if (frozenCount >= APP_CONFIG.SCAN_GUIDE.frozenMaxTicks) {
    return {
      ok: false,
      code: 'frozen',
      message: 'Camera có vẻ đứng hình — hãy bấm Reset camera / Chụp lại từ đầu',
      brightness,
      contrastStd,
      sharpness,
      lightingWarning,
      dhash,
      frameDelta,
      signature,
    };
  }

  if (brightness < APP_CONFIG.SCAN_GUIDE.minBrightness) {
    return {
      ok: false,
      code: 'too_dark',
      message: 'Ánh sáng yếu — đưa bình ra chỗ sáng hơn',
      brightness,
      contrastStd,
      sharpness,
      lightingWarning: lightingWarning ?? 'Ánh sáng yếu — dễ trượt ngưỡng AI 90%',
      dhash,
      frameDelta,
      signature,
    };
  }

  if (brightness > APP_CONFIG.SCAN_GUIDE.maxBrightness) {
    return {
      ok: false,
      code: 'too_bright',
      message: 'Khung hình bị chói — tránh quay ngược sáng',
      brightness,
      contrastStd,
      sharpness,
      lightingWarning: lightingWarning ?? 'Ánh sáng quá chói — dễ trượt ngưỡng AI 90%',
      dhash,
      frameDelta,
      signature,
    };
  }

  if (contrastStd < APP_CONFIG.SCAN_GUIDE.minCenterContrast) {
    return {
      ok: false,
      code: 'empty',
      message: 'Đưa bình vào vùng trung tâm khung hình',
      brightness,
      contrastStd,
      sharpness,
      lightingWarning,
      dhash,
      frameDelta,
      signature,
    };
  }

  if (sharpness < APP_CONFIG.SCAN_GUIDE.minSharpness) {
    return {
      ok: false,
      code: 'blurry',
      message: 'Hình hơi mờ — giữ yên tay một chút',
      brightness,
      contrastStd,
      sharpness,
      lightingWarning,
      dhash,
      frameDelta,
      signature,
    };
  }

  return {
    ok: true,
    code: 'ok',
    message: lightingWarning
      ? 'Đã vào khung · Lưu ý ánh sáng yếu / chênh sáng'
      : 'Đã vào vùng trung tâm — Sẵn sàng chụp',
    brightness,
    contrastStd,
    sharpness,
    lightingWarning,
    dhash,
    frameDelta,
    signature,
  };
}
