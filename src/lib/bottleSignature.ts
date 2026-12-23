import { APP_CONFIG } from '../config';
import type {
  HsvColor,
  LabColor,
  ThreeZoneColorSignature,
  ZoneColorVector,
} from '../types';

export interface DominantColorInfo {
  name: string;
  confidence: number; // 0..1
  lab: LabColor;
  hsv: HsvColor;
  rgb: { r: number; g: number; b: number };
  isDarkShadow: boolean;
}

export interface SecondaryFeatureResult {
  passed: boolean;
  reason?: string;
  signature: ThreeZoneColorSignature;
  dominantColor: DominantColorInfo;
  whiteBalanceGains: { r: number; g: number; b: number };
  bodyToBaseRatio: number;
  bodyWidthRatio: number;
  baseWidthRatio: number;
  totalCoverage: number;
  colorSpread: number;
}

export interface DuplicateMatchResult {
  isDuplicate: boolean;
  maxSimilarity: number; // 0..1
  matchedId?: string;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function rgbToHsl(r: number, g: number, b: number): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  let h = 0;
  let s = 0;
  if (delta > 0.0001) {
    s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
    switch (max) {
      case rn:
        h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
        break;
      case gn:
        h = ((bn - rn) / delta + 2) * 60;
        break;
      default:
        h = ((rn - gn) / delta + 4) * 60;
        break;
    }
  }

  return {
    h: Math.round(h),
    s: Number(s.toFixed(3)),
    l: Number(l.toFixed(3)),
  };
}

export function rgbToHsv(r: number, g: number, b: number): HsvColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 0.0001) {
    switch (max) {
      case rn:
        h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) * 60;
        break;
      case gn:
        h = ((bn - rn) / delta + 2) * 60;
        break;
      default:
        h = ((rn - gn) / delta + 4) * 60;
        break;
    }
  }

  const s = max > 0.0001 ? delta / max : 0;
  return {
    h: Math.round((h + 360) % 360),
    s: Number(s.toFixed(3)),
    v: Number(max.toFixed(3)),
  };
}

function srgbChannelToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

/**
 * Chuyển sRGB -> CIE XYZ (D65) -> CIELAB (L*, a*, b*).
 */
export function rgbToLab(r: number, g: number, b: number): LabColor {
  const rl = srgbChannelToLinear(r);
  const gl = srgbChannelToLinear(g);
  const bl = srgbChannelToLinear(b);

  // D65 reference white: Xn=0.95047, Yn=1.00000, Zn=1.08883
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.072175 * bl;
  const z = (0.0193339 * rl + 0.119192 * gl + 0.9503041 * bl) / 1.08883;

  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);

  const L = Math.max(0, Math.min(100, 116 * fy - 16));
  const a = 500 * (fx - fy);
  const bVal = 200 * (fy - fz);

  return {
    L: Number(L.toFixed(1)),
    a: Number(a.toFixed(1)),
    b: Number(bVal.toFixed(1)),
  };
}

/**
 * Cân bằng trắng nhẹ theo thuật toán Gray World có giảm chấn (damping 0.45, kẹp gain 0.80–1.25)
 * trên các điểm ảnh trung tính sáng (bỏ qua vùng quá tối < 18 và cháy sáng > 245).
 */
function computeGrayWorldGains(data: Uint8ClampedArray): { r: number; g: number; b: number } {
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  let count = 0;

  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (lum < 18 || lum > 245) continue;
    sumR += r;
    sumG += g;
    sumB += b;
    count += 1;
  }

  if (count < 40) {
    return { r: 1, g: 1, b: 1 };
  }

  const avgR = sumR / count;
  const avgG = sumG / count;
  const avgB = sumB / count;
  const gray = (avgR + avgG + avgB) / 3;
  const damp = 0.45;
  const clampGain = (g: number) => Math.max(0.8, Math.min(1.25, g));

  return {
    r: Number(clampGain(1 + (gray / Math.max(1, avgR) - 1) * damp).toFixed(3)),
    g: Number(clampGain(1 + (gray / Math.max(1, avgG) - 1) * damp).toFixed(3)),
    b: Number(clampGain(1 + (gray / Math.max(1, avgB) - 1) * damp).toFixed(3)),
  };
}

function median(values: number[]): number {
  if (values.length === 0) return 128;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Phân loại màu sắc dựa trên CIELAB + HSV và tách riêng vùng tối/bóng đổ,
 * giúp xanh dương đậm trong bóng râm KHÔNG bị nhận nhầm thành đen / xám / nâu.
 */
export function classifyPerceptualColor(
  lab: LabColor,
  hsv: HsvColor
): { name: string; confidence: number; isDarkShadow: boolean } {
  const chroma = Math.hypot(lab.a, lab.b);
  const isDarkShadow = lab.L < 30 || hsv.v < 0.28;

  // Priority 1: Check chromatic blue/cyan FIRST even in deep shadow (prevents navy/royal blue -> black/gray/brown)
  const isBlueSignal =
    (lab.b <= -5.5 && hsv.h >= 180 && hsv.h <= 262 && hsv.s >= 0.14 && hsv.v >= 0.08) ||
    (hsv.h >= 190 && hsv.h <= 255 && hsv.s >= 0.22 && hsv.v >= 0.1 && lab.b <= -2);

  if (isBlueSignal) {
    const conf = Math.max(0.55, Math.min(0.99, 0.52 + Math.min(1, Math.abs(lab.b) / 38) * 0.35 + Math.min(1, hsv.s) * 0.12));
    if (isDarkShadow) {
      return {
        name: 'Xanh dương đậm (bóng râm)',
        confidence: Number(conf.toFixed(2)),
        isDarkShadow: true,
      };
    }
    if (lab.L >= 72 && hsv.s < 0.48) {
      return {
        name: 'Xanh dương nhạt',
        confidence: Number(conf.toFixed(2)),
        isDarkShadow: false,
      };
    }
    return {
      name: 'Xanh dương',
      confidence: Number(conf.toFixed(2)),
      isDarkShadow: false,
    };
  }

  // Priority 2: Truly achromatic pixels (only when chroma AND saturation are both genuinely low)
  if (chroma < 7.5 && hsv.s < 0.15) {
    if (lab.L < 22) {
      return { name: 'Đen', confidence: 0.72, isDarkShadow: true };
    }
    if (lab.L > 84) {
      return { name: 'Trắng', confidence: 0.78, isDarkShadow: false };
    }
    return {
      name: isDarkShadow ? 'Xám đậm (bóng râm)' : 'Xám',
      confidence: 0.68,
      isDarkShadow,
    };
  }

  const baseConf = Math.max(
    0.5,
    Math.min(0.98, 0.48 + Math.min(1, chroma / 45) * 0.36 + Math.min(1, hsv.s) * 0.14)
  );
  const shadowTag = isDarkShadow ? ' đậm (bóng râm)' : '';

  if (hsv.h >= 165 && hsv.h < 195) {
    return {
      name: `Xanh ngọc${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if (hsv.h >= 85 && hsv.h < 165) {
    return {
      name: `Xanh lá${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if (hsv.h >= 255 && hsv.h < 305) {
    return {
      name: `Tím${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if (hsv.h >= 305 && hsv.h < 345) {
    return {
      name: `Hồng${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  // Brown requires genuine warm red-yellow chromaticity (a* > 3 AND b* > 6)
  if (hsv.h >= 10 && hsv.h <= 46 && lab.a > 3 && lab.b > 6 && lab.L < 58 && hsv.s >= 0.22) {
    return {
      name: isDarkShadow ? 'Nâu đậm' : 'Nâu',
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if (hsv.h >= 44 && hsv.h < 85 && lab.b > 10) {
    return {
      name: `Vàng${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if (hsv.h >= 16 && hsv.h < 44 && lab.b > 10) {
    return {
      name: `Cam${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }
  if ((hsv.h >= 345 || hsv.h < 18) && lab.a > 8) {
    return {
      name: `Đỏ${shadowTag}`,
      confidence: Number(baseConf.toFixed(2)),
      isDarkShadow,
    };
  }

  return {
    name: isDarkShadow ? 'Tối / bóng râm' : 'Trung tính',
    confidence: 0.52,
    isDarkShadow,
  };
}

/**
 * Phân tích đặc trưng phụ trên ảnh 224x224 đã chụp (chạy hoàn toàn local):
 * - Crop gọn phần trong của vùng bình (bỏ 8% viền ngoài tối/nền)
 * - Cân bằng trắng nhẹ (Gray World có giảm chấn)
 * - Chuyển sang CIELAB & HSV, tách riêng phân loại vùng tối/bóng đổ
 * - Trích xuất chữ ký màu 3 vùng (nắp / thân / đáy) + màu chủ đạo + tỷ lệ thân/đáy
 */
export function extractBottleSecondaryFeatures(canvas: HTMLCanvasElement): SecondaryFeatureResult {
  const sampleW = 84;
  const sampleH = 112;
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });

  const fallbackLab: LabColor = { L: 50, a: 0, b: 0 };
  const fallbackHsv: HsvColor = { h: 0, s: 0, v: 0.5 };
  const fallbackZone: ZoneColorVector = {
    r: 128,
    g: 128,
    b: 128,
    h: 0,
    s: 0,
    l: 0.5,
    lab: fallbackLab,
    hsv: fallbackHsv,
    colorName: 'Xám',
    colorConfidence: 0.5,
    isDarkShadow: false,
    coverage: 0,
  };

  if (!ctx) {
    return {
      passed: true,
      signature: { top: fallbackZone, middle: fallbackZone, bottom: fallbackZone },
      dominantColor: {
        name: 'Xám',
        confidence: 0.5,
        lab: fallbackLab,
        hsv: fallbackHsv,
        rgb: { r: 128, g: 128, b: 128 },
        isDarkShadow: false,
      },
      whiteBalanceGains: { r: 1, g: 1, b: 1 },
      bodyToBaseRatio: 1,
      bodyWidthRatio: 0,
      baseWidthRatio: 0,
      totalCoverage: 0,
      colorSpread: 0,
    };
  }

  let data: Uint8ClampedArray;
  try {
    // Trim outer 8% border on all sides to exclude dark rim / background edges before color sampling
    const trim = 0.08;
    const sw = canvas.width;
    const sh = canvas.height;
    const sx = sw * trim;
    const sy = sh * trim;
    ctx.drawImage(canvas, sx, sy, sw * (1 - trim * 2), sh * (1 - trim * 2), 0, 0, sampleW, sampleH);
    data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  } finally {
    ctx.clearRect(0, 0, sampleW, sampleH);
    tmp.width = 0;
    tmp.height = 0;
  }

  // Apply gentle Gray World white balance across a balanced pixel copy
  const wbGains = computeGrayWorldGains(data);
  const balanced = new Uint8ClampedArray(data.length);
  for (let i = 0; i < data.length; i += 4) {
    balanced[i] = clampByte(data[i] * wbGains.r);
    balanced[i + 1] = clampByte(data[i + 1] * wbGains.g);
    balanced[i + 2] = clampByte(data[i + 2] * wbGains.b);
    balanced[i + 3] = data[i + 3];
  }

  const fgThr = APP_CONFIG.SECONDARY_CHECK.fgColorDistance;
  const bandDefs = {
    top: { y0: Math.floor(sampleH * 0.06), y1: Math.floor(sampleH * 0.34) },
    middle: { y0: Math.floor(sampleH * 0.34), y1: Math.floor(sampleH * 0.72) },
    bottom: { y0: Math.floor(sampleH * 0.72), y1: Math.floor(sampleH * 0.94) },
  };

  const analyzeBand = (
    y0: number,
    y1: number
  ): { zone: ZoneColorVector; avgSpanRatio: number; usedCount: number } => {
    const bgRs: number[] = [];
    const bgGs: number[] = [];
    const bgBs: number[] = [];
    const margin = 8;

    // Sample local left & right border pixels inside THIS vertical band
    for (let y = y0; y < y1; y++) {
      for (let x = 0; x < sampleW; x++) {
        if (x >= margin && x < sampleW - margin) continue;
        const i = (y * sampleW + x) * 4;
        bgRs.push(balanced[i]);
        bgGs.push(balanced[i + 1]);
        bgBs.push(balanced[i + 2]);
      }
    }
    const bgR = median(bgRs);
    const bgG = median(bgGs);
    const bgB = median(bgBs);

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let fgCount = 0;
    let allCount = 0;
    let rowSpanSum = 0;
    let activeRows = 0;

    // Track non-shadow lit foreground pixels separately so deep shadow doesn't darken bottle hue
    let litR = 0;
    let litG = 0;
    let litB = 0;
    let litCount = 0;

    // Fallback unweighted center mean in case background matches bottle closely
    let fbR = 0;
    let fbG = 0;
    let fbB = 0;
    let fbCount = 0;
    const xStart = Math.floor(sampleW * 0.14);
    const xEnd = Math.ceil(sampleW * 0.86);

    for (let y = y0; y < y1; y++) {
      let rowMinX = sampleW;
      let rowMaxX = -1;
      for (let x = xStart; x < xEnd; x++) {
        const i = (y * sampleW + x) * 4;
        const r = balanced[i];
        const g = balanced[i + 1];
        const b = balanced[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        allCount += 1;
        fbR += r;
        fbG += g;
        fbB += b;
        fbCount += 1;

        const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
        if (dist >= fgThr) {
          sumR += r;
          sumG += g;
          sumB += b;
          fgCount += 1;
          if (lum >= 38 && lum <= 238) {
            litR += r;
            litG += g;
            litB += b;
            litCount += 1;
          }
          if (x < rowMinX) rowMinX = x;
          if (x > rowMaxX) rowMaxX = x;
        }
      }
      if (rowMaxX >= rowMinX) {
        rowSpanSum += (rowMaxX - rowMinX + 1) / Math.max(1, xEnd - xStart);
        activeRows += 1;
      }
    }

    const useFg = fgCount >= Math.max(12, allCount * 0.04);
    // Prefer lit foreground sample when enough lit pixels exist so shadow doesn't crush blue -> dark gray
    const useLit = useFg && litCount >= Math.max(10, fgCount * 0.35);

    const r = Math.round(
      useLit ? litR / litCount : useFg ? sumR / fgCount : fbR / Math.max(1, fbCount)
    );
    const g = Math.round(
      useLit ? litG / litCount : useFg ? sumG / fgCount : fbG / Math.max(1, fbCount)
    );
    const b = Math.round(
      useLit ? litB / litCount : useFg ? sumB / fgCount : fbB / Math.max(1, fbCount)
    );

    const hsl = rgbToHsl(r, g, b);
    const hsv = rgbToHsv(r, g, b);
    const lab = rgbToLab(r, g, b);
    const classified = classifyPerceptualColor(lab, hsv);

    return {
      zone: {
        r,
        g,
        b,
        h: hsl.h,
        s: hsl.s,
        l: hsl.l,
        lab,
        hsv,
        colorName: classified.name,
        colorConfidence: classified.confidence,
        isDarkShadow: classified.isDarkShadow,
        coverage: Number((fgCount / Math.max(1, allCount)).toFixed(3)),
      },
      avgSpanRatio: activeRows > 0 ? rowSpanSum / activeRows : 0,
      usedCount: fgCount,
    };
  };

  const topRes = analyzeBand(bandDefs.top.y0, bandDefs.top.y1);
  const midRes = analyzeBand(bandDefs.middle.y0, bandDefs.middle.y1);
  const botRes = analyzeBand(bandDefs.bottom.y0, bandDefs.bottom.y1);

  const signature: ThreeZoneColorSignature = {
    top: topRes.zone,
    middle: midRes.zone,
    bottom: botRes.zone,
  };

  // Dominant color derived primarily from the bottle body (`middle`)
  const midZone = midRes.zone;
  const dominantColor: DominantColorInfo = {
    name: midZone.colorName ?? 'Không rõ',
    confidence: midZone.colorConfidence ?? 0.5,
    lab: midZone.lab ?? fallbackLab,
    hsv: midZone.hsv ?? fallbackHsv,
    rgb: { r: midZone.r, g: midZone.g, b: midZone.b },
    isDarkShadow: Boolean(midZone.isDarkShadow),
  };

  const totalCoverage = Number(
    ((topRes.zone.coverage + midRes.zone.coverage + botRes.zone.coverage) / 3).toFixed(3)
  );

  // Measure color difference spread between the 3 vertical zones using CIELAB ΔE
  const labDist = (z1: ZoneColorVector, z2: ZoneColorVector) => {
    const l1 = z1.lab ?? rgbToLab(z1.r, z1.g, z1.b);
    const l2 = z2.lab ?? rgbToLab(z2.r, z2.g, z2.b);
    return Math.hypot(l1.L - l2.L, l1.a - l2.a, l1.b - l2.b);
  };
  const dTM = labDist(topRes.zone, midRes.zone);
  const dMB = labDist(midRes.zone, botRes.zone);
  const dTB = labDist(topRes.zone, botRes.zone);
  const colorSpread = Number(Math.max(dTM, dMB, dTB).toFixed(1));

  const bodyWidthRatio = Number(midRes.avgSpanRatio.toFixed(3));
  const baseWidthRatio = Number(botRes.avgSpanRatio.toFixed(3));
  const bodyToBaseRatio =
    baseWidthRatio > 0.04 ? Number((bodyWidthRatio / baseWidthRatio).toFixed(3)) : 0;

  if (!APP_CONFIG.SECONDARY_CHECK.enabled) {
    return {
      passed: true,
      signature,
      dominantColor,
      whiteBalanceGains: wbGains,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  // Optional geometry sanity checks (disabled by default to avoid false positives)
  if (
    totalCoverage >= APP_CONFIG.SECONDARY_CHECK.maxCloseupCoverage &&
    colorSpread < APP_CONFIG.SECONDARY_CHECK.minColorSpreadCloseup
  ) {
    return {
      passed: false,
      reason:
        'Khung hình nghi ngờ bị dí quá sát hoặc chỉ có một mảng màu phẳng. Hãy giữ bình trọn vẹn trong khung rồi chụp lại.',
      signature,
      dominantColor,
      whiteBalanceGains: wbGains,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  const minCov = APP_CONFIG.SECONDARY_CHECK.minBandCoverage;
  const bandsWithObject =
    (topRes.zone.coverage >= minCov ? 1 : 0) +
    (midRes.zone.coverage >= minCov ? 1 : 0) +
    (botRes.zone.coverage >= minCov ? 1 : 0);

  if (bandsWithObject < 2) {
    return {
      passed: false,
      reason:
        'Chưa tách rõ đủ phần nắp, thân và đáy bình so với nền. Hãy đặt bình ngay giữa khung ở nơi đủ sáng rồi chụp lại.',
      signature,
      dominantColor,
      whiteBalanceGains: wbGains,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  if (
    midRes.zone.coverage >= minCov &&
    botRes.zone.coverage >= minCov &&
    baseWidthRatio >= 0.08 &&
    (bodyToBaseRatio < APP_CONFIG.SECONDARY_CHECK.minBodyToBaseRatio ||
      bodyToBaseRatio > APP_CONFIG.SECONDARY_CHECK.maxBodyToBaseRatio)
  ) {
    return {
      passed: false,
      reason: `Tỷ lệ phần thân/đáy bất thường (${bodyToBaseRatio.toFixed(2)}), nghi ngờ vật thể bị cắt góc hoặc chụp quá sát. Hãy chụp thẳng và thấy rõ cả nắp lẫn đáy bình.`,
      signature,
      dominantColor,
      whiteBalanceGains: wbGains,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  return {
    passed: true,
    signature,
    dominantColor,
    whiteBalanceGains: wbGains,
    bodyToBaseRatio,
    bodyWidthRatio,
    baseWidthRatio,
    totalCoverage,
    colorSpread,
  };
}

/**
 * So sánh 2 vùng màu bằng khoảng cách nhận thức CIELAB (giảm trọng số L* trong bóng râm)
 * kết hợp độ tương đồng góc sắc độ HSV.
 */
function zoneSimilarity(a: ZoneColorVector, b: ZoneColorVector): number {
  const labA = a.lab ?? rgbToLab(a.r, a.g, a.b);
  const labB = b.lab ?? rgbToLab(b.r, b.g, b.b);
  const hsvA = a.hsv ?? rgbToHsv(a.r, a.g, a.b);
  const hsvB = b.hsv ?? rgbToHsv(b.r, b.g, b.b);

  // De-emphasize luminance difference when one sample is in shadow so blue under lamp vs shade stays consistent
  const anyShadow = Boolean(a.isDarkShadow || b.isDarkShadow || labA.L < 30 || labB.L < 30);
  const lWeight = anyShadow ? 0.45 : 0.72;
  const deltaE = Math.hypot((labA.L - labB.L) * lWeight, labA.a - labB.a, labA.b - labB.b);
  const labSim = Math.max(0, 1 - deltaE / 85);

  const rawHueDiff = Math.abs(hsvA.h - hsvB.h);
  const hueDiff = Math.min(rawHueDiff, 360 - rawHueDiff) / 180;
  const avgSat = (hsvA.s + hsvB.s) / 2;
  const hueSim = 1 - hueDiff * Math.min(1, avgSat * 1.8);
  const satSim = 1 - Math.abs(hsvA.s - hsvB.s);

  return Math.max(0, Math.min(1, labSim * 0.65 + hueSim * 0.23 + satSim * 0.12));
}

export function compareThreeZoneSignatures(
  a: ThreeZoneColorSignature,
  b: ThreeZoneColorSignature
): number {
  const w = APP_CONFIG.DUPLICATE_CHECK.weights;
  const topSim = zoneSimilarity(a.top, b.top);
  const midSim = zoneSimilarity(a.middle, b.middle);
  const botSim = zoneSimilarity(a.bottom, b.bottom);
  return Number((topSim * w.top + midSim * w.middle + botSim * w.bottom).toFixed(4));
}

export function findDuplicateByThreeZoneSignature(
  candidate: ThreeZoneColorSignature,
  existingRecords: Array<{ id: string; signature?: ThreeZoneColorSignature }>
): DuplicateMatchResult {
  const thr = APP_CONFIG.DUPLICATE_CHECK.similarityThreshold;
  let maxSimilarity = 0;
  let matchedId: string | undefined;

  for (const rec of existingRecords) {
    if (!rec.signature) continue;
    const sim = compareThreeZoneSignatures(candidate, rec.signature);
    if (sim > maxSimilarity) {
      maxSimilarity = sim;
      matchedId = rec.id;
    }
  }

  return {
    isDuplicate: APP_CONFIG.DUPLICATE_CHECK.enabled && maxSimilarity >= thr,
    maxSimilarity,
    matchedId,
  };
}
