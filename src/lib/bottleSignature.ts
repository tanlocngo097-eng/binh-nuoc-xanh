import { APP_CONFIG } from '../config';
import type { ThreeZoneColorSignature, ZoneColorVector } from '../types';

export interface SecondaryFeatureResult {
  passed: boolean;
  reason?: string;
  signature: ThreeZoneColorSignature;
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

function median(values: number[]): number {
  if (values.length === 0) return 128;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Phân tích đặc trưng phụ trên ảnh 224x224 đã chụp (chạy hoàn toàn local):
 * - Chia dọc thành 3 vùng: trên (nắp), giữa (thân), dưới (đáy)
 * - Dùng nền biên trái/phải của CHÍNH từng vùng để tránh nhiễu khi màu tường khác mặt bàn
 * - Trích xuất chữ ký màu 3 vùng + tính tỷ lệ bề ngang thân / đáy
 */
export function extractBottleSecondaryFeatures(canvas: HTMLCanvasElement): SecondaryFeatureResult {
  const sampleW = 84;
  const sampleH = 112;
  const tmp = document.createElement('canvas');
  tmp.width = sampleW;
  tmp.height = sampleH;
  const ctx = tmp.getContext('2d', { willReadFrequently: true });

  const fallbackZone: ZoneColorVector = {
    r: 128,
    g: 128,
    b: 128,
    h: 0,
    s: 0,
    l: 0.5,
    coverage: 0,
  };

  if (!ctx) {
    return {
      passed: true,
      signature: { top: fallbackZone, middle: fallbackZone, bottom: fallbackZone },
      bodyToBaseRatio: 1,
      bodyWidthRatio: 0,
      baseWidthRatio: 0,
      totalCoverage: 0,
      colorSpread: 0,
    };
  }

  let data: Uint8ClampedArray;
  try {
    ctx.drawImage(canvas, 0, 0, sampleW, sampleH);
    data = ctx.getImageData(0, 0, sampleW, sampleH).data;
  } finally {
    ctx.clearRect(0, 0, sampleW, sampleH);
    tmp.width = 0;
    tmp.height = 0;
  }

  const fgThr = APP_CONFIG.SECONDARY_CHECK.fgColorDistance;
  const bandDefs = {
    top: { y0: Math.floor(sampleH * 0.06), y1: Math.floor(sampleH * 0.34) },
    middle: { y0: Math.floor(sampleH * 0.34), y1: Math.floor(sampleH * 0.7) },
    bottom: { y0: Math.floor(sampleH * 0.7), y1: Math.floor(sampleH * 0.94) },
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
        bgRs.push(data[i]);
        bgGs.push(data[i + 1]);
        bgBs.push(data[i + 2]);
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

    // Fallback unweighted center mean in case background matches bottle closely
    let fbR = 0;
    let fbG = 0;
    let fbB = 0;
    let fbCount = 0;
    const xStart = Math.floor(sampleW * 0.12);
    const xEnd = Math.ceil(sampleW * 0.88);

    for (let y = y0; y < y1; y++) {
      let rowMinX = sampleW;
      let rowMaxX = -1;
      for (let x = xStart; x < xEnd; x++) {
        const i = (y * sampleW + x) * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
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
    const r = Math.round(useFg ? sumR / fgCount : fbR / Math.max(1, fbCount));
    const g = Math.round(useFg ? sumG / fgCount : fbG / Math.max(1, fbCount));
    const b = Math.round(useFg ? sumB / fgCount : fbB / Math.max(1, fbCount));
    const hsl = rgbToHsl(r, g, b);

    return {
      zone: {
        r,
        g,
        b,
        h: hsl.h,
        s: hsl.s,
        l: hsl.l,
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

  const totalCoverage = Number(
    ((topRes.zone.coverage + midRes.zone.coverage + botRes.zone.coverage) / 3).toFixed(3)
  );

  // Measure color difference spread between the 3 vertical zones
  const dTM = Math.hypot(
    topRes.zone.r - midRes.zone.r,
    topRes.zone.g - midRes.zone.g,
    topRes.zone.b - midRes.zone.b
  );
  const dMB = Math.hypot(
    midRes.zone.r - botRes.zone.r,
    midRes.zone.g - botRes.zone.g,
    midRes.zone.b - botRes.zone.b
  );
  const dTB = Math.hypot(
    topRes.zone.r - botRes.zone.r,
    topRes.zone.g - botRes.zone.g,
    topRes.zone.b - botRes.zone.b
  );
  const colorSpread = Number(Math.max(dTM, dMB, dTB).toFixed(1));

  const bodyWidthRatio = Number(midRes.avgSpanRatio.toFixed(3));
  const baseWidthRatio = Number(botRes.avgSpanRatio.toFixed(3));
  const bodyToBaseRatio =
    baseWidthRatio > 0.04 ? Number((bodyWidthRatio / baseWidthRatio).toFixed(3)) : 0;

  if (!APP_CONFIG.SECONDARY_CHECK.enabled) {
    return {
      passed: true,
      signature,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  // Rule 1: Extreme close-up solid surface (camera pressed right up against an object/wall)
  if (
    totalCoverage >= APP_CONFIG.SECONDARY_CHECK.maxCloseupCoverage &&
    colorSpread < APP_CONFIG.SECONDARY_CHECK.minColorSpreadCloseup
  ) {
    return {
      passed: false,
      reason:
        'Khung hình nghi ngờ bị dí quá sát hoặc chỉ có một mảng màu phẳng. Hãy giữ bình trọn vẹn trong khung rồi chụp lại.',
      signature,
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  // Rule 2: Must have recognizable foreground across at least middle + one vertical end (top or bottom)
  // Softened so bottles matching wall/table color don't get falsely rejected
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
      bodyToBaseRatio,
      bodyWidthRatio,
      baseWidthRatio,
      totalCoverage,
      colorSpread,
    };
  }

  // Rule 3: Generous body-to-base ratio sanity check when both middle and bottom are clearly detected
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
    bodyToBaseRatio,
    bodyWidthRatio,
    baseWidthRatio,
    totalCoverage,
    colorSpread,
  };
}

function zoneSimilarity(a: ZoneColorVector, b: ZoneColorVector): number {
  const maxRgbDist = Math.hypot(255, 255, 255); // ~441.67
  const rgbSim = 1 - Math.min(1, Math.hypot(a.r - b.r, a.g - b.g, a.b - b.b) / maxRgbDist);

  // Circular hue distance weighted by saturation so neutrals don't cause random hue mismatch
  const rawHueDiff = Math.abs(a.h - b.h);
  const hueDiff = Math.min(rawHueDiff, 360 - rawHueDiff) / 180;
  const avgSat = (a.s + b.s) / 2;
  const hueSim = 1 - hueDiff * Math.min(1, avgSat * 1.6);

  const satSim = 1 - Math.abs(a.s - b.s);
  const lumSim = 1 - Math.abs(a.l - b.l);

  return Math.max(0, Math.min(1, rgbSim * 0.55 + hueSim * 0.2 + satSim * 0.12 + lumSim * 0.13));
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
