import type {
  BottleColorZones,
  BottleFeatures,
  ColorGroupKey,
  ColorZoneInfo,
  DuplicateCheckResult,
  ObjectVerdict,
  Submission,
} from '../types';

interface ColorBucket {
  key: ColorGroupKey;
  label: string;
  hex: string;
}

export const COLOR_BUCKETS: Record<ColorGroupKey, ColorBucket> = {
  green: { key: 'green', label: 'Xanh lá', hex: '#22c55e' },
  teal: { key: 'teal', label: 'Xanh ngọc', hex: '#14b8a6' },
  blue: { key: 'blue', label: 'Xanh dương', hex: '#3b82f6' },
  purple: { key: 'purple', label: 'Tím', hex: '#8b5cf6' },
  pink: { key: 'pink', label: 'Hồng', hex: '#ec4899' },
  red: { key: 'red', label: 'Đỏ', hex: '#ef4444' },
  orange: { key: 'orange', label: 'Cam', hex: '#f97316' },
  yellow: { key: 'yellow', label: 'Vàng', hex: '#eab308' },
  brown: { key: 'brown', label: 'Nâu', hex: '#92400e' },
  white: { key: 'white', label: 'Trắng', hex: '#f1f5f9' },
  gray: { key: 'gray', label: 'Xám / Bạc', hex: '#64748b' },
  black: { key: 'black', label: 'Đen', hex: '#18181b' },
};

function createEmptyColorCounts(): Record<ColorGroupKey, number> {
  return {
    green: 0,
    teal: 0,
    blue: 0,
    purple: 0,
    pink: 0,
    red: 0,
    orange: 0,
    yellow: 0,
    brown: 0,
    white: 0,
    gray: 0,
    black: 0,
  };
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) return [0, 0, l];

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;

  if (max === rn) {
    h = ((gn - bn) / delta + (gn < bn ? 6 : 0)) / 6;
  } else if (max === gn) {
    h = ((bn - rn) / delta + 2) / 6;
  } else {
    h = ((rn - gn) / delta + 4) / 6;
  }

  return [h * 360, s, l];
}

export function classifyColorGroup(r: number, g: number, b: number): ColorGroupKey {
  const [h, s, l] = rgbToHsl(r, g, b);

  // Neutral tones first so dark/black bottles never drift into random hue buckets
  if (l <= 0.19) return 'black';
  if (l >= 0.86 && s < 0.22) return 'white';
  if (s < 0.16) {
    if (l >= 0.74) return 'white';
    if (l <= 0.27) return 'black';
    return 'gray';
  }

  // Chromatic tones
  if (h >= 18 && h < 45 && l < 0.36) return 'brown';
  if (h < 15 || h >= 345) return 'red';
  if (h >= 15 && h < 42) return 'orange';
  if (h >= 42 && h < 68) return 'yellow';
  if (h >= 68 && h < 160) return 'green';
  if (h >= 160 && h < 195) return 'teal';
  if (h >= 195 && h < 258) return 'blue';
  if (h >= 258 && h < 305) return 'purple';
  return 'pink';
}

function medianNumber(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function colorDistRgb(
  r1: number,
  g1: number,
  b1: number,
  r2: number,
  g2: number,
  b2: number
): number {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

function computeDHashFromCrop(
  pixels: Uint8ClampedArray,
  imgW: number,
  imgH: number,
  crop: CropRect
): string {
  const outW = 9;
  const outH = 8;
  const cx = Math.max(0, Math.min(imgW - 1, crop.x));
  const cy = Math.max(0, Math.min(imgH - 1, crop.y));
  const cw = Math.max(1, Math.min(imgW - cx, crop.w));
  const ch = Math.max(1, Math.min(imgH - cy, crop.h));

  // Sample average luminance per 9x8 cell strictly inside the bottle crop
  const grid = new Float32Array(outW * outH);
  for (let gy = 0; gy < outH; gy++) {
    const sy0 = Math.floor(cy + (gy * ch) / outH);
    const sy1 = Math.max(sy0 + 1, Math.min(imgH, Math.floor(cy + ((gy + 1) * ch) / outH)));
    for (let gx = 0; gx < outW; gx++) {
      const sx0 = Math.floor(cx + (gx * cw) / outW);
      const sx1 = Math.max(sx0 + 1, Math.min(imgW, Math.floor(cx + ((gx + 1) * cw) / outW)));
      let sum = 0;
      let count = 0;
      for (let y = sy0; y < sy1; y++) {
        for (let x = sx0; x < sx1; x++) {
          const idx = (y * imgW + x) * 4;
          sum += 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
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

function summarizeZone(
  counts: Record<ColorGroupKey, number>,
  total: number,
  fallbackKey: ColorGroupKey
): ColorZoneInfo {
  if (total <= 0) {
    const b = COLOR_BUCKETS[fallbackKey];
    return { key: b.key, label: b.label, hex: b.hex, coverage: 0 };
  }
  const sorted = (Object.entries(counts) as [ColorGroupKey, number][]).sort(
    (a, b) => b[1] - a[1]
  );
  const key = sorted[0][0];
  const b = COLOR_BUCKETS[key];
  return {
    key: b.key,
    label: b.label,
    hex: b.hex,
    coverage: Number((sorted[0][1] / total).toFixed(3)),
  };
}

/**
 * Pure pixel-array analyzer exported for both browser Canvas extraction and automated unit tests.
 */
export function analyzeBottlePixels(
  pixels: Uint8ClampedArray,
  sw: number,
  sh: number
): BottleFeatures {
  const totalPixels = sw * sh;
  const lum = new Float32Array(totalPixels);
  for (let i = 0; i < totalPixels; i++) {
    const idx = i * 4;
    lum[i] = 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
  }

  // Compute Sobel gradient magnitude
  const grad = new Float32Array(totalPixels);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      const gx =
        -lum[(y - 1) * sw + (x - 1)] +
        lum[(y - 1) * sw + (x + 1)] -
        2 * lum[y * sw + (x - 1)] +
        2 * lum[y * sw + (x + 1)] -
        lum[(y + 1) * sw + (x - 1)] +
        lum[(y + 1) * sw + (x + 1)];
      const gy =
        -lum[(y - 1) * sw + (x - 1)] -
        2 * lum[(y - 1) * sw + x] -
        lum[(y - 1) * sw + (x + 1)] +
        lum[(y + 1) * sw + (x - 1)] +
        2 * lum[(y + 1) * sw + x] +
        lum[(y + 1) * sw + (x + 1)];
      grad[y * sw + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }

  // Global luminance dispersion & edge density (used to reject blank walls / empty frames)
  let lumSum = 0;
  let globalStrongEdges = 0;
  for (let i = 0; i < totalPixels; i++) {
    lumSum += lum[i];
    if (grad[i] > 42) globalStrongEdges += 1;
  }
  const lumMean = lumSum / Math.max(1, totalPixels);
  let lumVarSum = 0;
  for (let i = 0; i < totalPixels; i++) {
    const dl = lum[i] - lumMean;
    lumVarSum += dl * dl;
  }
  const globalLumStd = Math.sqrt(lumVarSum / Math.max(1, totalPixels));
  const globalEdgeRatio = globalStrongEdges / Math.max(1, totalPixels);

  // ------------------------------------------------------------------
  // Step 1: Sample background color from outer 7% border & 4 corners
  // ------------------------------------------------------------------
  const borderR: number[] = [];
  const borderG: number[] = [];
  const borderB: number[] = [];
  const marginX = Math.max(2, Math.floor(sw * 0.07));
  const marginY = Math.max(2, Math.floor(sh * 0.07));
  const cornerX = Math.max(4, Math.floor(sw * 0.12));
  const cornerY = Math.max(4, Math.floor(sh * 0.12));

  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const inBorder =
        x < marginX || x >= sw - marginX || y < marginY || y >= sh - marginY;
      const inCorner =
        (x < cornerX || x >= sw - cornerX) && (y < cornerY || y >= sh - cornerY);
      if (!inBorder && !inCorner) continue;

      const idx = (y * sw + x) * 4;
      if (pixels[idx + 3] < 128) continue;
      borderR.push(pixels[idx]);
      borderG.push(pixels[idx + 1]);
      borderB.push(pixels[idx + 2]);
    }
  }

  const bgR = medianNumber(borderR);
  const bgG = medianNumber(borderG);
  const bgB = medianNumber(borderB);

  let bgSpreadSum = 0;
  for (let i = 0; i < borderR.length; i++) {
    bgSpreadSum += colorDistRgb(borderR[i], borderG[i], borderB[i], bgR, bgG, bgB);
  }
  const bgNoise = borderR.length > 0 ? bgSpreadSum / borderR.length : 0;
  const backgroundIsCluttered = bgNoise > 34;

  // ------------------------------------------------------------------
  // Step 2: Foreground mask using color distance + Sobel edge boost
  // ------------------------------------------------------------------
  const colorThresh = Math.max(28, Math.min(72, bgNoise * 2.2 + 26));
  const edgeThresh = Math.max(38, Math.min(78, bgNoise * 1.4 + 38));

  const rawMask = new Uint8Array(totalPixels);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const p = y * sw + x;
      const idx = p * 4;
      if (pixels[idx + 3] < 128) continue;
      const d = colorDistRgb(pixels[idx], pixels[idx + 1], pixels[idx + 2], bgR, bgG, bgB);
      if (d > colorThresh || grad[p] > edgeThresh) {
        rawMask[p] = 1;
      }
    }
  }

  // Morphological cleanup: remove isolated 1px speckles, then fill tiny interior gaps
  const cleaned = new Uint8Array(totalPixels);
  for (let y = 1; y < sh - 1; y++) {
    for (let x = 1; x < sw - 1; x++) {
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          neighbors += rawMask[(y + dy) * sw + (x + dx)];
        }
      }
      const p = y * sw + x;
      cleaned[p] = rawMask[p] ? (neighbors >= 3 ? 1 : 0) : neighbors >= 6 ? 1 : 0;
    }
  }

  // Keep largest foreground connected component biased toward center
  const visited = new Uint8Array(totalPixels);
  let bestScore = -1;
  let bestPixels: number[] = [];
  const queue = new Int32Array(totalPixels);
  const centerX = sw / 2;
  const centerY = sh / 2;

  for (let i = 0; i < totalPixels; i++) {
    if (!cleaned[i] || visited[i]) continue;
    let head = 0;
    let tail = 0;
    queue[tail++] = i;
    visited[i] = 1;
    const comp: number[] = [];
    let sumX = 0;
    let sumY = 0;

    while (head < tail) {
      const cur = queue[head++];
      comp.push(cur);
      const cy = Math.floor(cur / sw);
      const cx = cur - cy * sw;
      sumX += cx;
      sumY += cy;

      if (cx > 0 && cleaned[cur - 1] && !visited[cur - 1]) {
        visited[cur - 1] = 1;
        queue[tail++] = cur - 1;
      }
      if (cx < sw - 1 && cleaned[cur + 1] && !visited[cur + 1]) {
        visited[cur + 1] = 1;
        queue[tail++] = cur + 1;
      }
      if (cy > 0 && cleaned[cur - sw] && !visited[cur - sw]) {
        visited[cur - sw] = 1;
        queue[tail++] = cur - sw;
      }
      if (cy < sh - 1 && cleaned[cur + sw] && !visited[cur + sw]) {
        visited[cur + sw] = 1;
        queue[tail++] = cur + sw;
      }
    }

    if (comp.length < 18) continue;
    const meanX = sumX / comp.length;
    const meanY = sumY / comp.length;
    const distNorm = Math.hypot((meanX - centerX) / sw, (meanY - centerY) / sh);
    const score = comp.length * Math.max(0.25, 1.15 - distNorm);
    if (score > bestScore) {
      bestScore = score;
      bestPixels = comp;
    }
  }

  let mask = new Uint8Array(totalPixels);
  for (const p of bestPixels) mask[p] = 1;

  // Fill horizontal interior holes per row inside the object mask (helps glossy black/white bottles)
  for (let y = 1; y < sh - 1; y++) {
    let first = -1;
    let last = -1;
    for (let x = 0; x < sw; x++) {
      if (mask[y * sw + x]) {
        if (first === -1) first = x;
        last = x;
      }
    }
    if (first !== -1 && last - first > 2) {
      for (let x = first; x <= last; x++) {
        mask[y * sw + x] = 1;
      }
    }
  }

  let maskCount = 0;
  for (let i = 0; i < totalPixels; i++) maskCount += mask[i];
  const rawMaskCoverage = maskCount / Math.max(1, totalPixels);

  const reviewReasons: string[] = [];
  let needsManualReview = false;
  let usedFallbackMask = false;

  if (rawMaskCoverage < 0.035 || rawMaskCoverage > 0.94) {
    // Fallback to center box if background is too messy or bottle fills whole lens
    usedFallbackMask = true;
    needsManualReview = true;
    reviewReasons.push(
      rawMaskCoverage < 0.035
        ? 'Vật thể mờ hoặc trong suốt, khó tách nền'
        : 'Chụp quá sát hoặc nền trùng màu bình'
    );
    mask = new Uint8Array(totalPixels);
    const fx0 = Math.floor(sw * 0.16);
    const fx1 = Math.ceil(sw * 0.84);
    const fy0 = Math.floor(sh * 0.12);
    const fy1 = Math.ceil(sh * 0.88);
    maskCount = 0;
    for (let y = fy0; y < fy1; y++) {
      for (let x = fx0; x < fx1; x++) {
        mask[y * sw + x] = 1;
        maskCount += 1;
      }
    }
  }

  if (backgroundIsCluttered) {
    needsManualReview = true;
    reviewReasons.push('Nền chụp nhiều chi tiết');
  }

  // ------------------------------------------------------------------
  // Step 3: Tight bounding box (ignore ultra-thin stray hanging pixels)
  // ------------------------------------------------------------------
  const rowCounts = new Int32Array(sh);
  const colCounts = new Int32Array(sw);
  let maxRowCount = 0;
  let maxColCount = 0;

  for (let y = 0; y < sh; y++) {
    let rc = 0;
    for (let x = 0; x < sw; x++) rc += mask[y * sw + x];
    rowCounts[y] = rc;
    if (rc > maxRowCount) maxRowCount = rc;
  }
  for (let x = 0; x < sw; x++) {
    let cc = 0;
    for (let y = 0; y < sh; y++) cc += mask[y * sw + x];
    colCounts[x] = cc;
    if (cc > maxColCount) maxColCount = cc;
  }

  const rowMinKeep = Math.max(2, Math.floor(maxRowCount * 0.1));
  const colMinKeep = Math.max(2, Math.floor(maxColCount * 0.08));

  let minY = 0;
  let maxY = sh - 1;
  while (minY < sh - 1 && rowCounts[minY] < rowMinKeep) minY++;
  while (maxY > minY && rowCounts[maxY] < rowMinKeep) maxY--;

  let minX = 0;
  let maxX = sw - 1;
  while (minX < sw - 1 && colCounts[minX] < colMinKeep) minX++;
  while (maxX > minX && colCounts[maxX] < colMinKeep) maxX--;

  const bboxW = Math.max(1, maxX - minX + 1);
  const bboxH = Math.max(1, maxY - minY + 1);
  const bboxRatio = Number((bboxW / bboxH).toFixed(3)); // width / height (~0.35 for tall slim bottle)
  const heightToWidth = Number((bboxH / bboxW).toFixed(2));

  // Neck/cap taper & side handle protrusion hints
  // Use the lower body band (66%-94%) as the stable cylinder baseline so a side handle won't skew reference width
  const topBandEnd = minY + Math.max(1, Math.floor(bboxH * 0.18));
  const baseBandStart = minY + Math.floor(bboxH * 0.66);
  const baseBandEnd = minY + Math.max(Math.floor(bboxH * 0.66) + 1, Math.floor(bboxH * 0.94));

  let topWidthSum = 0;
  let topRows = 0;
  for (let y = minY; y <= Math.min(maxY, topBandEnd); y++) {
    topWidthSum += rowCounts[y];
    topRows++;
  }

  let baseWidthSum = 0;
  let baseRows = 0;
  let baseLeftSum = 0;
  let baseRightSum = 0;
  for (let y = baseBandStart; y <= Math.min(maxY, baseBandEnd); y++) {
    baseWidthSum += rowCounts[y];
    baseRows++;
    let l = -1;
    let r = -1;
    for (let x = minX; x <= maxX; x++) {
      if (mask[y * sw + x]) {
        if (l === -1) l = x;
        r = x;
      }
    }
    if (l !== -1) {
      baseLeftSum += l;
      baseRightSum += r;
    }
  }

  const avgTopWidth = topRows > 0 ? topWidthSum / topRows : bboxW;
  const avgBaseWidth = baseRows > 0 ? baseWidthSum / baseRows : bboxW;
  const topWidthRatio = Number((avgTopWidth / Math.max(1, avgBaseWidth)).toFixed(3));

  // Check left/right asymmetric protrusion relative to lower body cylinder (hint for mug handle or cap loop)
  const bodyLeft = baseRows > 0 ? baseLeftSum / baseRows : minX;
  const bodyRight = baseRows > 0 ? baseRightSum / baseRows : maxX;
  const handleEnd = minY + Math.floor(bboxH * 0.72);
  let maxAsymProtrusion = 0;
  for (let y = minY + Math.floor(bboxH * 0.08); y <= Math.min(maxY, handleEnd); y++) {
    let l = -1;
    let r = -1;
    for (let x = minX; x <= maxX; x++) {
      if (mask[y * sw + x]) {
        if (l === -1) l = x;
        r = x;
      }
    }
    if (l === -1) continue;
    const leftStick = Math.max(0, bodyLeft - l);
    const rightStick = Math.max(0, r - bodyRight);
    const asym = Math.abs(leftStick - rightStick) / Math.max(1, avgBaseWidth);
    if (asym > maxAsymProtrusion) maxAsymProtrusion = asym;
  }

  const sideProtrusionScore = Number(maxAsymProtrusion.toFixed(3));
  // Generous handle detection: prioritize mugs/ca có quai as valid containers
  const hasHandleHint = !usedFallbackMask && sideProtrusionScore >= 0.16;
  const isCupHint =
    !usedFallbackMask &&
    !hasHandleHint &&
    bboxRatio >= 0.68 &&
    topWidthRatio >= 0.9;

  const shapeTags: string[] = [];
  if (bboxRatio <= 0.44) {
    shapeTags.push('Cao', 'Thon');
  } else if (bboxRatio <= 0.6) {
    shapeTags.push('Dáng vừa');
  } else if (bboxRatio <= 0.78) {
    shapeTags.push('Tròn/Bầu');
  } else {
    shapeTags.push('Bè/Ngắn');
  }
  if (!usedFallbackMask && topWidthRatio < 0.82) shapeTags.push('Cổ thon');
  if (hasHandleHint) shapeTags.push('Có quai cầm');

  // ------------------------------------------------------------------
  // Step 4: Measure color, 3 vertical zones & texture STRICTLY inside mask
  // ------------------------------------------------------------------
  const totalColors = createEmptyColorCounts();
  const topColors = createEmptyColorCounts();
  const midColors = createEmptyColorCounts();
  const botColors = createEmptyColorCounts();

  let insideCount = 0;
  let topCount = 0;
  let midCount = 0;
  let botCount = 0;
  let satSum = 0;
  let lightSum = 0;
  let insideLumSum = 0;
  let insideLumSqSum = 0;
  let specularCount = 0;
  let internalEdgeCount = 0;
  let internalSampleCount = 0;
  let bgSimilaritySum = 0;

  const zoneSplit1 = minY + bboxH / 3;
  const zoneSplit2 = minY + (bboxH * 2) / 3;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const p = y * sw + x;
      if (!mask[p]) continue;

      const idx = p * 4;
      const r = pixels[idx];
      const g = pixels[idx + 1];
      const b = pixels[idx + 2];

      const bucket = classifyColorGroup(r, g, b);
      const [, sat, light] = rgbToHsl(r, g, b);
      totalColors[bucket] += 1;
      insideCount += 1;
      satSum += sat;
      lightSum += light;
      insideLumSum += lum[p];
      insideLumSqSum += lum[p] * lum[p];
      bgSimilaritySum += colorDistRgb(r, g, b, bgR, bgG, bgB);

      if (y < zoneSplit1) {
        topColors[bucket] += 1;
        topCount += 1;
      } else if (y < zoneSplit2) {
        midColors[bucket] += 1;
        midCount += 1;
      } else {
        botColors[bucket] += 1;
        botCount += 1;
      }

      // Check internal pixels (1px away from silhouette edge) for stickers & glossy sheen
      if (
        x > 1 &&
        x < sw - 2 &&
        y > 1 &&
        y < sh - 2 &&
        mask[p - 1] &&
        mask[p + 1] &&
        mask[p - sw] &&
        mask[p + sw]
      ) {
        internalSampleCount += 1;
        if (grad[p] > 58) internalEdgeCount += 1;
        if (light > 0.88 && grad[p] > 28) specularCount += 1;
      }
    }
  }

  const denom = Math.max(1, insideCount);
  const sortedColors = (Object.entries(totalColors) as [ColorGroupKey, number][]).sort(
    (a, b) => b[1] - a[1]
  );
  const primaryKey = sortedColors[0][0];
  const primaryBucket = COLOR_BUCKETS[primaryKey];
  const primaryCoverage = Number((sortedColors[0][1] / denom).toFixed(3));
  const secondaryEntry = sortedColors[1] && sortedColors[1][1] > 0 ? sortedColors[1] : null;
  const secondaryBucket = secondaryEntry ? COLOR_BUCKETS[secondaryEntry[0]] : null;

  const avgSaturation = Number((satSum / denom).toFixed(3));
  const avgLightness = lightSum / denom;
  const insideLumMean = insideLumSum / denom;
  const insideLumStd = Math.sqrt(Math.max(0, insideLumSqSum / denom - insideLumMean * insideLumMean));
  const detailDensity = Number(
    (internalEdgeCount / Math.max(1, internalSampleCount)).toFixed(3)
  );
  const specularRatio = specularCount / Math.max(1, internalSampleCount);
  const avgBgDistInside = bgSimilaritySum / denom;

  if (!usedFallbackMask && avgBgDistInside < 42 && primaryKey === classifyColorGroup(bgR, bgG, bgB)) {
    needsManualReview = true;
    reviewReasons.push('Màu bình gần giống nền hoặc bán trong suốt');
  }

  const detailTags: string[] = [];
  if (detailDensity >= 0.14) {
    detailTags.push('Có logo/sticker');
  } else if (detailDensity >= 0.06) {
    detailTags.push('Họa tiết nhẹ');
  } else {
    detailTags.push('Ít họa tiết');
  }
  if (specularRatio >= 0.025) {
    detailTags.push('Bề mặt bóng/phản sáng');
  }

  const colorZones: BottleColorZones = {
    top: summarizeZone(topColors, topCount, primaryKey),
    middle: summarizeZone(midColors, midCount, primaryKey),
    bottom: summarizeZone(botColors, botCount, primaryKey),
  };

  // ------------------------------------------------------------------
  // Step 4b: Object acceptance filter (empty frame vs plain cup vs valid)
  // ------------------------------------------------------------------
  const isNeutralPale = (k: ColorGroupKey) => k === 'white' || k === 'gray';
  const allZonesNeutralPale =
    isNeutralPale(colorZones.top.key) &&
    isNeutralPale(colorZones.middle.key) &&
    isNeutralPale(colorZones.bottom.key);

  const isEmptyFrame =
    (globalLumStd < 11 && globalEdgeRatio < 0.015) ||
    rawMaskCoverage < 0.045 ||
    (rawMaskCoverage < 0.08 && globalEdgeRatio < 0.02) ||
    (usedFallbackMask && rawMaskCoverage > 0.94 && globalLumStd < 14 && globalEdgeRatio < 0.02) ||
    (!usedFallbackMask && avgBgDistInside < 26 && detailDensity < 0.015 && insideLumStd < 12);

  // Plain disposable plastic cup heuristic:
  // pale white/clear + low saturation + no handle + no colored cap/sleeve + no tapered bottle neck + plain surface
  const isPlainPlasticCup =
    !isEmptyFrame &&
    !hasHandleHint &&
    (primaryKey === 'white' || (primaryKey === 'gray' && avgLightness >= 0.66)) &&
    avgLightness >= 0.66 &&
    avgSaturation <= 0.22 &&
    allZonesNeutralPale &&
    topWidthRatio >= 0.9 &&
    detailDensity < 0.11 &&
    bboxRatio >= 0.44 &&
    bboxRatio <= 1.25;

  let objectVerdict: ObjectVerdict = 'valid_container';
  let rejectReason: string | null = null;
  let confidenceNote: string | null = null;

  if (isEmptyFrame) {
    objectVerdict = 'empty_frame';
    rejectReason =
      'Không phát hiện bình hoặc ca nước trong khung hình, vui lòng chụp lại gần hơn';
    confidenceNote = `Vùng vật thể nhỏ/mờ (độ phủ ${Math.round(rawMaskCoverage * 100)}%, độ tương phản ${Math.round(globalLumStd)}).`;
    needsManualReview = true;
    if (!reviewReasons.includes('Khung hình trống hoặc quá mờ')) {
      reviewReasons.push('Khung hình trống hoặc quá mờ');
    }
  } else if (isPlainPlasticCup) {
    objectVerdict = 'plain_plastic_cup';
    rejectReason =
      'Không chấp nhận ly nhựa trơn/không quai, vui lòng dùng bình nước hoặc ca có quai';
    confidenceNote =
      'Màu trắng/nhạt độ bão hòa thấp, không quai cầm, thiếu cổ/nắp bình và ít họa tiết.';
    needsManualReview = true;
    if (!reviewReasons.includes('Nghi ly nhựa trơn/không quai')) {
      reviewReasons.push('Nghi ly nhựa trơn/không quai');
    }
  } else if (hasHandleHint) {
    objectVerdict = 'valid_container';
    confidenceNote = 'Phát hiện ca/bình có quai cầm hợp lệ.';
    // Handled mugs/cups are explicitly valid — avoid flagging them as needing manual review purely for shape
  } else {
    objectVerdict = 'valid_container';
    confidenceNote =
      topWidthRatio < 0.82
        ? 'Phát hiện bình nước có cấu trúc cổ/nắp rõ.'
        : 'Phát hiện vật dụng đựng nước hợp lệ.';
  }

  // ------------------------------------------------------------------
  // Step 5: Compute cropped 64-bit dHash (full bottle bbox + middle torso)
  // ------------------------------------------------------------------
  const padX = Math.max(1, Math.round(bboxW * 0.04));
  const padY = Math.max(1, Math.round(bboxH * 0.03));
  const fullCrop: CropRect = {
    x: minX - padX,
    y: minY - padY,
    w: bboxW + padX * 2,
    h: bboxH + padY * 2,
  };
  const bodyCrop: CropRect = {
    x: minX + Math.round(bboxW * 0.08),
    y: minY + Math.round(bboxH * 0.25),
    w: Math.max(4, Math.round(bboxW * 0.84)),
    h: Math.max(4, Math.round(bboxH * 0.55)),
  };

  const dhash64 = computeDHashFromCrop(pixels, sw, sh, fullCrop);
  const dhashBody = computeDHashFromCrop(pixels, sw, sh, bodyCrop);

  const maskAreaRatio = Number(rawMaskCoverage.toFixed(3));

  return {
    object_verdict: objectVerdict,
    reject_reason: rejectReason,
    confidence_note: confidenceNote,
    mask_area_ratio: maskAreaRatio,

    bbox_ratio: bboxRatio,
    height_to_width: heightToWidth,
    top_width_ratio: topWidthRatio,
    side_protrusion_score: sideProtrusionScore,
    shape_tags: shapeTags,
    color_primary: primaryKey,
    color_primary_label: primaryBucket.label,
    color_primary_hex: primaryBucket.hex,
    color_coverage: primaryCoverage,
    color_saturation: avgSaturation,
    color_zones: colorZones,
    has_handle_hint: hasHandleHint,
    is_cup_hint: isCupHint,
    needs_manual_review: needsManualReview,
    review_reasons: reviewReasons,
    detail_tags: detailTags,
    dhash_64: dhash64,
    dhash_body: dhashBody,
    mask_coverage: maskAreaRatio,

    // Backwards-compatible fields
    dhash: dhash64,
    dominant_color: primaryKey,
    dominant_color_label: primaryBucket.label,
    dominant_color_hex: primaryBucket.hex,
    dominant_color_ratio: primaryCoverage,
    secondary_color: secondaryBucket ? secondaryBucket.key : null,
    secondary_color_label: secondaryBucket ? secondaryBucket.label : null,
    secondary_color_hex: secondaryBucket ? secondaryBucket.hex : null,
    secondary_color_ratio: secondaryEntry ? Number((secondaryEntry[1] / denom).toFixed(3)) : 0,
    aspect_ratio: bboxRatio,
    detail_density: detailDensity,
    sample_width: sw,
    sample_height: sh,
    extracted_at: new Date().toISOString(),
    algorithm: 'canvas-masked-v2',
  };
}

/**
 * Capture and analyze the current frame of a live camera <video> element,
 * immediately wiping the temporary Canvas buffer afterward.
 */
export function extractBottleFeaturesFromVideo(video: HTMLVideoElement): BottleFeatures {
  const natW = video.videoWidth;
  const natH = video.videoHeight;
  if (!natW || !natH) {
    throw new Error('Camera chưa sẵn sàng, vui lòng thử lại.');
  }

  const maxDim = 192;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const sw = Math.max(24, Math.round(natW * scale));
  const sh = Math.max(24, Math.round(natH * scale));

  const analysisCanvas = document.createElement('canvas');
  analysisCanvas.width = sw;
  analysisCanvas.height = sh;
  try {
    const ctx = analysisCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý hình ảnh.');
    }
    ctx.drawImage(video, 0, 0, sw, sh);
    const imageData = ctx.getImageData(0, 0, sw, sh);
    return analyzeBottlePixels(imageData.data, sw, sh);
  } finally {
    const ctx = analysisCanvas.getContext('2d');
    ctx?.clearRect(0, 0, analysisCanvas.width, analysisCanvas.height);
    analysisCanvas.width = 0;
    analysisCanvas.height = 0;
  }
}

export async function extractBottleFeaturesFromFile(file: File): Promise<BottleFeatures> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Tệp đã chọn không phải là hình ảnh hợp lệ.');
  }

  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  let analysisCanvas: HTMLCanvasElement | null = null;

  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Không thể đọc ảnh từ thiết bị.'));
      img.src = objectUrl;
    });

    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (natW === 0 || natH === 0) {
      throw new Error('Kích thước ảnh không hợp lệ.');
    }

    const maxDim = 192;
    const scale = Math.min(1, maxDim / Math.max(natW, natH));
    const sw = Math.max(24, Math.round(natW * scale));
    const sh = Math.max(24, Math.round(natH * scale));

    analysisCanvas = document.createElement('canvas');
    analysisCanvas.width = sw;
    analysisCanvas.height = sh;
    const ctx = analysisCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý ảnh.');
    }

    ctx.drawImage(img, 0, 0, sw, sh);
    const imageData = ctx.getImageData(0, 0, sw, sh);

    return analyzeBottlePixels(imageData.data, sw, sh);
  } finally {
    // STRICT PRIVACY: Wipe canvas buffers and discard original image immediately
    if (analysisCanvas) {
      const ctx = analysisCanvas.getContext('2d');
      ctx?.clearRect(0, 0, analysisCanvas.width, analysisCanvas.height);
      analysisCanvas.width = 0;
      analysisCanvas.height = 0;
    }
    img.src = '';
    URL.revokeObjectURL(objectUrl);
  }
}

export function hammingDistanceHex(hexA: string, hexB: string): number {
  const a = (hexA ?? '').trim().toLowerCase();
  const b = (hexB ?? '').trim().toLowerCase();
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 64;

  const padA = a.padStart(maxLen, '0');
  const padB = b.padStart(maxLen, '0');

  let distance = 0;
  for (let i = 0; i < maxLen; i++) {
    const valA = parseInt(padA[i], 16);
    const valB = parseInt(padB[i], 16);
    if (Number.isNaN(valA) || Number.isNaN(valB)) {
      distance += 4;
      continue;
    }
    let x = valA ^ valB;
    while (x > 0) {
      distance += x & 1;
      x >>= 1;
    }
  }
  return distance;
}

export function evaluateDuplicateAgainstSession(
  current: BottleFeatures,
  existingRows: Pick<Submission, 'id' | 'features' | 'status'>[],
  dupThreshold: number
): DuplicateCheckResult {
  let minDistance: number | null = null;
  let minBodyDistance: number | null = null;
  let matchedId: string | null = null;
  let colorMatched = false;
  let isDuplicate = false;

  const safeThreshold = Math.max(0, Math.min(64, Math.round(dupThreshold)));
  const strictThreshold = Math.max(0, safeThreshold - 4);
  const curFull = current.dhash_64 ?? current.dhash;
  const curBody = current.dhash_body ?? curFull;
  const curColor = current.color_primary ?? current.dominant_color;

  for (const row of existingRows) {
    const f = row.features;
    if (!f) continue;

    const rowFull = f.dhash_64 ?? f.dhash;
    if (typeof rowFull !== 'string' || !rowFull) continue;
    const rowBody = f.dhash_body ?? rowFull;
    const rowColor = f.color_primary ?? f.dominant_color;

    const distFull = hammingDistanceHex(curFull, rowFull);
    const distBody = hammingDistanceHex(curBody, rowBody);
    const bestDist = Math.min(distFull, distBody);
    const samePrimaryColor = rowColor === curColor;

    if (minDistance === null || distFull < minDistance) {
      minDistance = distFull;
      minBodyDistance = distBody;
      matchedId = row.id;
      colorMatched = samePrimaryColor;
    }

    if ((bestDist <= safeThreshold && samePrimaryColor) || distFull <= strictThreshold || distBody <= strictThreshold) {
      isDuplicate = true;
      matchedId = row.id;
      minDistance = distFull;
      minBodyDistance = distBody;
      colorMatched = samePrimaryColor;
      break;
    }
  }

  return {
    isDuplicate,
    minHammingDistance: minDistance,
    minBodyDistance,
    colorMatched,
    matchedSubmissionId: matchedId,
  };
}

/** Format a human-friendly 3-zone color label such as "Đen" or "Trắng - Xanh lá" */
export function formatColorSummary(features: BottleFeatures): string {
  const z = features.color_zones;
  if (!z) return features.color_primary_label ?? features.dominant_color_label ?? '—';
  const unique: string[] = [];
  for (const label of [z.top.label, z.middle.label, z.bottom.label]) {
    if (label && !unique.includes(label)) unique.push(label);
  }
  return unique.join(' - ');
}

export type LiveScanState =
  | 'ready'
  | 'empty'
  | 'too_close'
  | 'too_far'
  | 'cluttered'
  | 'angle'
  | 'cup_warning'
  | 'rotate';

export interface LiveScanHint {
  state: LiveScanState;
  message: string;
  canAutoCapture: boolean;
}

/**
 * Translate extracted frame metrics into a single short Vietnamese instruction
 * for the live FaceID-style camera scan guide.
 */
export function evaluateLiveScanFrame(features: BottleFeatures): LiveScanHint {
  const maskRatio = features.mask_area_ratio ?? features.mask_coverage ?? 0;
  const bboxRatio = features.bbox_ratio ?? features.aspect_ratio ?? 0;
  const topWidthRatio = features.top_width_ratio ?? 1;
  const detailDensity = features.detail_density ?? 0;
  const reasons = features.review_reasons ?? [];

  if (features.object_verdict === 'empty_frame') {
    return {
      state: 'empty',
      message: 'Vùng này là khoảng trống, chưa thấy bình hoặc ca nước',
      canAutoCapture: false,
    };
  }

  if (maskRatio >= 0.72 || reasons.includes('Chụp quá sát hoặc nền trùng màu bình')) {
    return {
      state: 'too_close',
      message: 'Bình/ca đang quá gần, hãy đưa ra xa hơn một chút',
      canAutoCapture: false,
    };
  }

  if (maskRatio > 0 && maskRatio < 0.09) {
    return {
      state: 'too_far',
      message: 'Đưa bình/ca lại gần hơn để lọt vào khung',
      canAutoCapture: false,
    };
  }

  if (features.object_verdict === 'plain_plastic_cup') {
    return {
      state: 'cup_warning',
      message:
        'Có thể là ly nhựa hoặc ly mũ, thử chụp góc khác hoặc đổi sang bình/ca hợp lệ',
      canAutoCapture: false,
    };
  }

  if (reasons.includes('Nền chụp nhiều chi tiết')) {
    return {
      state: 'cluttered',
      message: 'Đưa bình/ca vào vùng nền trống hơn',
      canAutoCapture: false,
    };
  }

  if (bboxRatio > 1.15) {
    return {
      state: 'angle',
      message: 'Hãy chụp song song với hướng ca/bình',
      canAutoCapture: false,
    };
  }

  if (
    reasons.includes('Màu bình gần giống nền hoặc bán trong suốt') ||
    reasons.includes('Vật thể mờ hoặc trong suốt, khó tách nền') ||
    (!features.has_handle_hint &&
      topWidthRatio >= 0.96 &&
      bboxRatio >= 0.65 &&
      detailDensity < 0.05)
  ) {
    return {
      state: 'rotate',
      message: 'Xoay nhẹ để thấy rõ quai hoặc thân bình',
      canAutoCapture: false,
    };
  }

  return {
    state: 'ready',
    message: 'Đã nhận diện bình/ca hợp lệ — giữ yên để ghi nhận',
    canAutoCapture: true,
  };
}

