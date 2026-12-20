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

  // Chromatic tones in HSL space
  if (h >= 18 && h < 45 && l < 0.36) return 'brown';
  if (h < 15 || h >= 345) return 'red';
  if (h >= 15 && h < 42) return 'orange';
  if (h >= 42 && h < 75) return 'yellow';
  // Explicit green vs teal vs blue separation (75-165 green, 165-185 teal, 185-255 blue)
  if ((h >= 75 && h < 165) || (g - b >= 22 && g > r + 8 && h >= 60 && h < 172)) return 'green';
  if (h >= 165 && h < 185) return 'teal';
  if (h >= 185 && h < 255) return 'blue';
  if (h >= 255 && h < 305) return 'purple';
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
export interface ContourPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface CylinderGuide {
  x: number; // normalized left edge of upright cylinder body (0..1)
  y: number; // normalized top edge (0..1)
  w: number; // normalized width of cylinder body (0..1)
  h: number; // normalized height (0..1)
  topCapRatio: number; // < 0.85 hints a tapered bottle cap/neck
  handleSide: 'left' | 'right' | 'both' | null;
  handleTop: number; // normalized Y start of handle (0..1)
  handleHeight: number; // normalized handle height (0..1)
}

export interface LiveFrameAnalysis {
  features: BottleFeatures;
  contour: ContourPoint[];
  cylinder: CylinderGuide | null;
}

function traceSmoothContour(
  mask: Uint8Array,
  sw: number,
  sh: number,
  minY: number,
  maxY: number
): ContourPoint[] {
  const height = maxY - minY + 1;
  if (height < 6) return [];

  const slices = Math.min(26, Math.max(10, Math.round(height / 4)));
  const rawLeft: Array<{ x: number; y: number }> = [];
  const rawRight: Array<{ x: number; y: number }> = [];

  for (let i = 0; i <= slices; i++) {
    const y = Math.min(sh - 1, Math.max(0, Math.round(minY + (i / slices) * (maxY - minY))));
    let l = -1;
    let r = -1;
    for (let x = 0; x < sw; x++) {
      if (mask[y * sw + x]) {
        if (l === -1) l = x;
        r = x;
      }
    }
    if (l === -1 || r - l < 3) continue;
    rawLeft.push({ x: l / sw, y: y / sh });
    rawRight.push({ x: r / sw, y: y / sh });
  }

  if (rawLeft.length < 4) return [];

  // Gentle 3-tap smoothing so the contour hugs the real bottle/mug curve cleanly
  const smoothSide = (pts: Array<{ x: number; y: number }>) =>
    pts.map((p, i) => {
      if (i === 0 || i === pts.length - 1) return p;
      const prev = pts[i - 1];
      const next = pts[i + 1];
      return {
        x: prev.x * 0.25 + p.x * 0.5 + next.x * 0.25,
        y: p.y,
      };
    });

  const leftSmooth = smoothSide(rawLeft);
  const rightSmooth = smoothSide(rawRight);
  const polygon: ContourPoint[] = [...leftSmooth];
  for (let i = rightSmooth.length - 1; i >= 0; i--) {
    polygon.push(rightSmooth[i]);
  }
  return polygon;
}

function analyzeBottlePixelsInternal(
  pixels: Uint8ClampedArray,
  sw: number,
  sh: number
): LiveFrameAnalysis {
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
  const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
  // Relaxed initial clutter threshold — finalized below using foreground-vs-background contrast
  const rawBackgroundNoiseHigh = bgNoise > 52;

  // Lightweight Moiré striping check (LCD/OLED pixel grid photographed by camera)
  let moireHits = 0;
  let moireChecks = 0;
  for (let y = 4; y < sh - 4; y += 2) {
    for (let x = 4; x < sw - 4; x += 2) {
      const p = y * sw + x;
      const d1h = lum[p] - lum[p - 1];
      const d2h = lum[p + 1] - lum[p];
      const d1v = lum[p] - lum[p - sw];
      const d2v = lum[p + sw] - lum[p];
      moireChecks += 1;
      const hOsc = d1h * d2h < 0 && Math.abs(d1h) > 14 && Math.abs(d2h) > 14;
      const vOsc = d1v * d2v < 0 && Math.abs(d1v) > 14 && Math.abs(d2v) > 14;
      if (hOsc || vOsc) moireHits += 1;
    }
  }
  const moireScore = moireHits / Math.max(1, moireChecks);
  const screenSuspected =
    (bgLum >= 195 && bgNoise <= 18 && moireScore >= 0.08) || moireScore >= 0.16;

  // Detect long parallel straight edge runs ONLY inside the central scan area
  // (avoids table front edges at the bottom of real desk photos falsely triggering ceiling rejection).
  let longHorizLines = 0;
  let lastHorizLineY = -999;
  const hStart = Math.max(2, Math.floor(sh * 0.16));
  const hEnd = Math.min(sh - 2, Math.floor(sh * 0.76));
  for (let y = hStart; y < hEnd; y++) {
    let run = 0;
    let bestRun = 0;
    for (let x = 2; x < sw - 2; x++) {
      if (grad[y * sw + x] > 38) {
        run += 1;
        if (run > bestRun) bestRun = run;
      } else {
        run = 0;
      }
    }
    if (bestRun >= sw * 0.62 && y - lastHorizLineY >= 6) {
      longHorizLines += 1;
      lastHorizLineY = y;
    }
  }
  let longVertLines = 0;
  let lastVertLineX = -999;
  const vStart = Math.max(2, Math.floor(sw * 0.16));
  const vEnd = Math.min(sw - 2, Math.floor(sw * 0.84));
  for (let x = vStart; x < vEnd; x++) {
    let run = 0;
    let bestRun = 0;
    for (let y = 2; y < sh - 2; y++) {
      if (grad[y * sw + x] > 38) {
        run += 1;
        if (run > bestRun) bestRun = run;
      } else {
        run = 0;
      }
    }
    if (bestRun >= sh * 0.62 && x - lastVertLineX >= 6) {
      longVertLines += 1;
      lastVertLineX = x;
    }
  }
  const hasLongParallelLines = longHorizLines >= 3 || longVertLines >= 3;

  // Side-ring luminance/color (mid-height left & right margins outside core object)
  // Avoids dark desk undersides at the bottom edge of mobile camera frames.
  const sideR: number[] = [];
  const sideG: number[] = [];
  const sideB: number[] = [];
  const coreR: number[] = [];
  const coreG: number[] = [];
  const coreB: number[] = [];
  const ovalCenterX = sw / 2;
  const ovalCenterY = sh / 2;
  const ovalRxSample = sw * 0.40;
  const ovalRySample = sh * 0.44;
  for (let y = Math.floor(sh * 0.12); y < Math.floor(sh * 0.86); y++) {
    for (let x = 0; x < sw; x++) {
      const idx = (y * sw + x) * 4;
      if (pixels[idx + 3] < 128) continue;
      const dx = (x - ovalCenterX) / ovalRxSample;
      const dy = (y - ovalCenterY) / ovalRySample;
      const d2 = dx * dx + dy * dy;
      if (Math.abs(dx) <= 0.48 && Math.abs(dy) <= 0.50) {
        coreR.push(pixels[idx]);
        coreG.push(pixels[idx + 1]);
        coreB.push(pixels[idx + 2]);
      } else if (d2 >= 0.72 && d2 <= 1.60 && Math.abs(dx) >= 0.62) {
        sideR.push(pixels[idx]);
        sideG.push(pixels[idx + 1]);
        sideB.push(pixels[idx + 2]);
      }
    }
  }
  const coreMedR = medianNumber(coreR);
  const coreMedG = medianNumber(coreG);
  const coreMedB = medianNumber(coreB);
  const sideMedR = sideR.length > 0 ? medianNumber(sideR) : bgR;
  const sideMedG = sideG.length > 0 ? medianNumber(sideG) : bgG;
  const sideMedB = sideB.length > 0 ? medianNumber(sideB) : bgB;
  const centerVsSideDist = colorDistRgb(
    coreMedR,
    coreMedG,
    coreMedB,
    sideMedR,
    sideMedG,
    sideMedB
  );

  // Measure color consistency of the core center vs the left/right edges on the same horizontal band
  let coreConsistencyHits = 0;
  for (let i = 0; i < coreR.length; i++) {
    if (colorDistRgb(coreR[i], coreG[i], coreB[i], coreMedR, coreMedG, coreMedB) <= 44) {
      coreConsistencyHits += 1;
    }
  }
  const coreConsistency = coreConsistencyHits / Math.max(1, coreR.length);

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

  // Measure how tightly the connected component is isolated inside the central oval
  let ovalTotal = 0;
  let ovalInside = 0;
  const ovalRx = sw * 0.38;
  const ovalRy = sh * 0.44;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const dx = (x - centerX) / ovalRx;
      const dy = (y - centerY) / ovalRy;
      if (dx * dx + dy * dy <= 1) {
        ovalTotal += 1;
        if (mask[y * sw + x]) ovalInside += 1;
      }
    }
  }
  const ovalAreaRatio = Number((ovalInside / Math.max(1, ovalTotal)).toFixed(3));

  // Border-bleed check: walls, ceilings, desks, wood grain bleed across 3-4 edges
  let topTouch = 0;
  let botTouch = 0;
  let leftTouch = 0;
  let rightTouch = 0;
  for (let x = 0; x < sw; x++) {
    if (mask[x] || mask[sw + x] || mask[2 * sw + x]) topTouch += 1;
    if (mask[(sh - 1) * sw + x] || mask[(sh - 2) * sw + x] || mask[(sh - 3) * sw + x]) botTouch += 1;
  }
  for (let y = 0; y < sh; y++) {
    if (mask[y * sw] || mask[y * sw + 1] || mask[y * sw + 2]) leftTouch += 1;
    if (mask[y * sw + (sw - 1)] || mask[y * sw + (sw - 2)] || mask[y * sw + (sw - 3)]) rightTouch += 1;
  }
  const topTouchRatio = topTouch / Math.max(1, sw);
  const botTouchRatio = botTouch / Math.max(1, sw);
  const leftTouchRatio = leftTouch / Math.max(1, sh);
  const rightTouchRatio = rightTouch / Math.max(1, sh);
  const borderTouchCount =
    (topTouchRatio >= 0.16 ? 1 : 0) +
    (botTouchRatio >= 0.16 ? 1 : 0) +
    (leftTouchRatio >= 0.16 ? 1 : 0) +
    (rightTouchRatio >= 0.16 ? 1 : 0);
  const edgeSpanRatio =
    (topTouch + botTouch + leftTouch + rightTouch) / Math.max(1, 2 * sw + 2 * sh);

  if (rawMaskCoverage < 0.035 || rawMaskCoverage > 0.94) {
    // Fallback to center box only for metrics; marked unisolated so ceiling/empty frames are rejected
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

  // Slightly relaxed isolation so a handle or bottle rim touching the dashed oval still passes,
  // while ceilings/walls/wood planks bleeding across 3-4 edges or long parallel lines remain blocked.
  const touchesOppositeEdges =
    (leftTouchRatio >= 0.05 && rightTouchRatio >= 0.05) ||
    (topTouchRatio >= 0.05 && botTouchRatio >= 0.05);
  const looksLikeUniformStripes =
    hasLongParallelLines &&
    (touchesOppositeEdges || borderTouchCount >= 2 || edgeSpanRatio >= 0.28);

  let isClosedCenterObject =
    !usedFallbackMask &&
    borderTouchCount <= 2 &&
    edgeSpanRatio < 0.48 &&
    ovalAreaRatio >= 0.10 &&
    !looksLikeUniformStripes;

  // Cluttered-desk fallback (laptop/keyboard/books/yellow desk behind a real bottle or mug):
  // If the outer background was too mixed so border-subtraction bled to 3-4 edges,
  // perform a gentle center-seeded region mask matching the bottle/mug core inside the oval.
  let usedCenterSeedFallback = false;
  if (
    !isClosedCenterObject &&
    !looksLikeUniformStripes &&
    globalLumStd >= 14 &&
    centerVsSideDist >= 26 &&
    coreConsistency >= 0.28
  ) {
    const seedMask = new Uint8Array(totalPixels);
    const seedRx = sw * 0.42;
    const seedRy = sh * 0.45;
    let seedRawCount = 0;
    for (let y = 0; y < sh; y++) {
      for (let x = 0; x < sw; x++) {
        const dx = (x - centerX) / seedRx;
        const dy = (y - centerY) / seedRy;
        if (dx * dx + dy * dy > 1.05) continue;
        const p = y * sw + x;
        const idx = p * 4;
        if (pixels[idx + 3] < 128) continue;
        const dCore = colorDistRgb(
          pixels[idx],
          pixels[idx + 1],
          pixels[idx + 2],
          coreMedR,
          coreMedG,
          coreMedB
        );
        if (dCore <= 54) {
          seedMask[p] = 1;
          seedRawCount += 1;
        }
      }
    }

    // Keep largest connected component near the center inside the oval
    const sVisited = new Uint8Array(totalPixels);
    const sQueue = new Int32Array(totalPixels);
    let sBestScore = -1;
    let sBestPixels: number[] = [];
    for (let i = 0; i < totalPixels; i++) {
      if (!seedMask[i] || sVisited[i]) continue;
      let head = 0;
      let tail = 0;
      sQueue[tail++] = i;
      sVisited[i] = 1;
      const comp: number[] = [];
      let sumX = 0;
      let sumY = 0;
      while (head < tail) {
        const cur = sQueue[head++];
        comp.push(cur);
        const cy = Math.floor(cur / sw);
        const cx = cur - cy * sw;
        sumX += cx;
        sumY += cy;
        if (cx > 0 && seedMask[cur - 1] && !sVisited[cur - 1]) {
          sVisited[cur - 1] = 1;
          sQueue[tail++] = cur - 1;
        }
        if (cx < sw - 1 && seedMask[cur + 1] && !sVisited[cur + 1]) {
          sVisited[cur + 1] = 1;
          sQueue[tail++] = cur + 1;
        }
        if (cy > 0 && seedMask[cur - sw] && !sVisited[cur - sw]) {
          sVisited[cur - sw] = 1;
          sQueue[tail++] = cur - sw;
        }
        if (cy < sh - 1 && seedMask[cur + sw] && !sVisited[cur + sw]) {
          sVisited[cur + sw] = 1;
          sQueue[tail++] = cur + sw;
        }
      }
      if (comp.length < 24) continue;
      const meanX = sumX / comp.length;
      const meanY = sumY / comp.length;
      const distNorm = Math.hypot((meanX - centerX) / sw, (meanY - centerY) / sh);
      const sc = comp.length * Math.max(0.15, 1.15 - distNorm * 1.4);
      if (sc > sBestScore) {
        sBestScore = sc;
        sBestPixels = comp;
      }
    }

    if (seedRawCount > 0 && sBestPixels.length / Math.max(1, ovalTotal) >= 0.12) {
      const rebuilt = new Uint8Array(totalPixels);
      for (const p of sBestPixels) rebuilt[p] = 1;
      // Fill horizontal interior gaps (logos, text like "Ly Lớn", reflections)
      for (let y = 1; y < sh - 1; y++) {
        let first = -1;
        let last = -1;
        for (let x = 0; x < sw; x++) {
          if (rebuilt[y * sw + x]) {
            if (first === -1) first = x;
            last = x;
          }
        }
        if (first !== -1 && last - first > 2) {
          for (let x = first; x <= last; x++) rebuilt[y * sw + x] = 1;
        }
      }

      // CRITICAL ANTI-CEILING / ANTI-WALL CHECK:
      // Count how many of the 4 outer image border strips STILL match the candidate object's color.
      // A wooden ceiling next to a bright tube light bleeds continuously off TOP, BOTTOM, and LEFT (3 sides!).
      // A real bottle or mug on a desk/laptop is closed/different from all 4 (or at least 3) outer strips.
      const bandX = Math.max(3, Math.floor(sw * 0.08));
      const bandY = Math.max(3, Math.floor(sh * 0.08));
      const measureEdgeBleed = (x0: number, x1: number, y0: number, y1: number) => {
        let hit = 0;
        let tot = 0;
        for (let y = y0; y < y1; y++) {
          for (let x = x0; x < x1; x++) {
            const idx = (y * sw + x) * 4;
            if (pixels[idx + 3] < 128) continue;
            tot += 1;
            if (
              colorDistRgb(pixels[idx], pixels[idx + 1], pixels[idx + 2], coreMedR, coreMedG, coreMedB) <=
              58
            ) {
              hit += 1;
            }
          }
        }
        return hit / Math.max(1, tot);
      };
      const topBleed = measureEdgeBleed(Math.floor(sw * 0.18), Math.floor(sw * 0.82), 0, bandY);
      const botBleed = measureEdgeBleed(Math.floor(sw * 0.18), Math.floor(sw * 0.82), sh - bandY, sh);
      const leftBleed = measureEdgeBleed(0, bandX, Math.floor(sh * 0.16), Math.floor(sh * 0.84));
      const rightBleed = measureEdgeBleed(sw - bandX, sw, Math.floor(sh * 0.16), Math.floor(sh * 0.84));
      const bleedSides =
        (topBleed >= 0.30 ? 1 : 0) +
        (botBleed >= 0.30 ? 1 : 0) +
        (leftBleed >= 0.30 ? 1 : 0) +
        (rightBleed >= 0.30 ? 1 : 0);
      const oppositeBleed =
        (topBleed >= 0.25 && botBleed >= 0.25) ||
        (leftBleed >= 0.25 && rightBleed >= 0.25);

      // Confirm the center-seeded mass actually differs from left/right outer edges AND is bounded
      let sSideTouch = 0;
      let sSideTotal = 0;
      for (let y = Math.floor(sh * 0.18); y < Math.floor(sh * 0.78); y++) {
        sSideTotal += 2;
        if (rebuilt[y * sw + 2] || rebuilt[y * sw + 3]) sSideTouch += 1;
        if (rebuilt[y * sw + sw - 3] || rebuilt[y * sw + sw - 4]) sSideTouch += 1;
      }
      if (
        !oppositeBleed &&
        bleedSides <= 1 &&
        sSideTouch / Math.max(1, sSideTotal) < 0.30
      ) {
        // Re-attach a disconnected lid/cap directly above the seeded body
        // (e.g. black cap on a teal bottle, or blue cap separated by a white collar ring)
        let sMinY = sh;
        let sMaxY = -1;
        const sRowW: number[] = [];
        const sRowC: number[] = [];
        const sRowL: number[] = [];
        const sRowR: number[] = [];
        for (let y = 0; y < sh; y++) {
          let l = -1;
          let r = -1;
          for (let x = 0; x < sw; x++) {
            if (rebuilt[y * sw + x]) {
              if (l === -1) l = x;
              r = x;
            }
          }
          if (l !== -1) {
            if (y < sMinY) sMinY = y;
            if (y > sMaxY) sMaxY = y;
            sRowW.push(r - l + 1);
            sRowC.push((l + r) / 2);
            sRowL.push(l);
            sRowR.push(r);
          }
        }
        const sBodyH = Math.max(1, sMaxY - sMinY + 1);
        if (sRowW.length >= 6 && sMinY > 4) {
          const topSlice = Math.max(3, Math.floor(sRowW.length * 0.28));
          const sTopRefW = medianNumber(sRowW.slice(0, topSlice));
          const sTopRefC = medianNumber(sRowC.slice(0, topSlice));
          const sTopRefL = medianNumber(sRowL.slice(0, topSlice));
          const sTopRefR = medianNumber(sRowR.slice(0, topSlice));
          const capX0 = Math.max(2, Math.floor(sTopRefL - sTopRefW * 0.08));
          const capX1 = Math.min(sw - 3, Math.ceil(sTopRefR + sTopRefW * 0.08));
          const maxCapRise = Math.max(6, Math.round(sBodyH * 0.52));
          const maxCollarGap = Math.max(4, Math.round(sBodyH * 0.24));

          // Helper: sample local left/right side background for a row band above the body
          const sampleSideBg = (y: number) => {
            const sr: number[] = [];
            const sg: number[] = [];
            const sb: number[] = [];
            const padOut = Math.max(12, Math.round(sTopRefW * 0.35));
            const leftStart = Math.max(0, capX0 - padOut);
            const leftEnd = Math.max(0, capX0 - 4);
            const rightStart = Math.min(sw - 1, capX1 + 4);
            const rightEnd = Math.min(sw - 1, capX1 + padOut);
            for (let x = leftStart; x < leftEnd; x++) {
              const i = (y * sw + x) * 4;
              sr.push(pixels[i]); sg.push(pixels[i + 1]); sb.push(pixels[i + 2]);
            }
            for (let x = rightStart; x < rightEnd; x++) {
              const i = (y * sw + x) * 4;
              sr.push(pixels[i]); sg.push(pixels[i + 1]); sb.push(pixels[i + 2]);
            }
            return sr.length >= 4
              ? [medianNumber(sr), medianNumber(sg), medianNumber(sb)]
              : [bgR, bgG, bgB];
          };

          // First: check if a same-color cap sits directly above a collar ring gap
          let matchedCapTop = -1;
          let matchedCapRows: Array<{ y: number; l: number; r: number }> = [];
          let gapRun = 0;
          for (let y = sMinY - 1; y >= Math.max(2, sMinY - maxCapRise); y--) {
            let l = -1;
            let r = -1;
            for (let x = capX0; x <= capX1; x++) {
              const i = (y * sw + x) * 4;
              if (
                colorDistRgb(pixels[i], pixels[i + 1], pixels[i + 2], coreMedR, coreMedG, coreMedB) <= 64
              ) {
                if (l === -1) l = x;
                r = x;
              }
            }
            const spanW = l !== -1 ? r - l + 1 : 0;
            const spanC = l !== -1 ? (l + r) / 2 : sTopRefC;
            if (
              l !== -1 &&
              spanW >= sTopRefW * 0.34 &&
              spanW <= sTopRefW * 1.12 &&
              Math.abs(spanC - sTopRefC) <= sTopRefW * 0.22
            ) {
              matchedCapRows.push({ y, l, r });
              matchedCapTop = y;
              gapRun = 0;
            } else {
              gapRun += 1;
              if (matchedCapTop !== -1 ? gapRun >= 2 : gapRun > maxCollarGap) break;
            }
          }
          if (matchedCapRows.length >= 4) {
            for (const row of matchedCapRows) {
              for (let x = row.l; x <= row.r; x++) rebuilt[row.y * sw + x] = 1;
            }
            // Bridge the collar ring gap cleanly between body top and cap bottom
            const capBottom = matchedCapRows[0].y;
            const fillL = Math.max(capX0, Math.round((sTopRefL + matchedCapRows[0].l) / 2));
            const fillR = Math.min(capX1, Math.round((sTopRefR + matchedCapRows[0].r) / 2));
            for (let y = capBottom + 1; y < sMinY; y++) {
              for (let x = fillL; x <= fillR; x++) rebuilt[y * sw + x] = 1;
            }
          } else {
            // Second: walk upward for a distinct-color lid/cap (e.g. black cap on a teal bottle)
            let emptyRun = 0;
            let added = 0;
            const distinctCapRows: Array<{ y: number; l: number; r: number }> = [];
            for (let y = sMinY - 1; y >= Math.max(2, sMinY - Math.round(sBodyH * 0.38)); y--) {
              const [lr, lg, lb] = sampleSideBg(y);
              let l = -1;
              let r = -1;
              for (let x = capX0; x <= capX1; x++) {
                const i = (y * sw + x) * 4;
                if (colorDistRgb(pixels[i], pixels[i + 1], pixels[i + 2], lr, lg, lb) >= 42) {
                  if (l === -1) l = x;
                  r = x;
                }
              }
              const spanW = l !== -1 ? r - l + 1 : 0;
              const spanC = l !== -1 ? (l + r) / 2 : sTopRefC;
              if (
                l !== -1 &&
                spanW >= sTopRefW * 0.28 &&
                spanW <= sTopRefW * 1.06 &&
                Math.abs(spanC - sTopRefC) <= sTopRefW * 0.18
              ) {
                distinctCapRows.push({ y, l, r });
                emptyRun = 0;
                added += 1;
              } else {
                emptyRun += 1;
                if (emptyRun >= 2) break;
              }
            }
            if (added >= 4) {
              for (const row of distinctCapRows) {
                for (let x = row.l; x <= row.r; x++) rebuilt[row.y * sw + x] = 1;
              }
            }
          }
        }

        mask = rebuilt;
        maskCount = 0;
        let sOvalIn = 0;
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const p = y * sw + x;
            if (!mask[p]) continue;
            maskCount += 1;
            const dx = (x - centerX) / ovalRx;
            const dy = (y - centerY) / ovalRy;
            if (dx * dx + dy * dy <= 1) sOvalIn += 1;
          }
        }
        const sOvalRatio = sOvalIn / Math.max(1, ovalTotal);
        if (sOvalRatio >= 0.12 && sOvalRatio <= 0.92) {
          usedFallbackMask = false;
          usedCenterSeedFallback = true;
          isClosedCenterObject = true;
          // Clear false border-clutter review warning from the earlier global background pass
          for (let i = reviewReasons.length - 1; i >= 0; i--) {
            if (
              reviewReasons[i] === 'Chụp quá sát hoặc nền trùng màu bình' ||
              reviewReasons[i] === 'Vật thể mờ hoặc trong suốt, khó tách nền'
            ) {
              reviewReasons.splice(i, 1);
            }
          }
          needsManualReview = reviewReasons.length > 0;
        }
      }
    }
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

  // Check left/right outer-wall bump protrusion relative to BOTH upper body (12%-24%)
  // and lower body (78%-94%) so a straight tapered plastic cup NEVER triggers fake handles,
  // while both 1-handle mugs AND symmetrical 2-handle cups are cleanly detected.
  const bodyLeft = baseRows > 0 ? baseLeftSum / baseRows : minX;
  const bodyRight = baseRows > 0 ? baseRightSum / baseRows : maxX;
  const upperBandLs: number[] = [];
  const upperBandRs: number[] = [];
  const lowerBandLs: number[] = [];
  const lowerBandRs: number[] = [];
  for (let y = minY + Math.floor(bboxH * 0.06); y <= Math.min(maxY, minY + Math.floor(bboxH * 0.15)); y++) {
    let l = -1; let r = -1;
    for (let x = minX; x <= maxX; x++) if (mask[y * sw + x]) { if (l === -1) l = x; r = x; }
    if (l !== -1) { upperBandLs.push(l); upperBandRs.push(r); }
  }
  for (let y = minY + Math.floor(bboxH * 0.78); y <= Math.min(maxY, minY + Math.floor(bboxH * 0.94)); y++) {
    let l = -1; let r = -1;
    for (let x = minX; x <= maxX; x++) if (mask[y * sw + x]) { if (l === -1) l = x; r = x; }
    if (l !== -1) { lowerBandLs.push(l); lowerBandRs.push(r); }
  }
  const upperLeft = upperBandLs.length > 0 ? medianNumber(upperBandLs) : bodyLeft;
  const upperRight = upperBandRs.length > 0 ? medianNumber(upperBandRs) : bodyRight;
  const lowerLeft = lowerBandLs.length > 0 ? medianNumber(lowerBandLs) : bodyLeft;
  const lowerRight = lowerBandRs.length > 0 ? medianNumber(lowerBandRs) : bodyRight;
  const leftOuterWallRef = Math.min(upperLeft, lowerLeft);
  const rightOuterWallRef = Math.max(upperRight, lowerRight);

  const handleStart = minY + Math.floor(bboxH * 0.18);
  const handleEnd = minY + Math.floor(bboxH * 0.74);
  let maxAsymProtrusion = 0;
  let maxLeftStick = 0;
  let maxRightStick = 0;
  let handleHitMinY = sh;
  let handleHitMaxY = -1;
  const bumpVisThresh = Math.max(2, avgBaseWidth * 0.08);
  for (let y = handleStart; y <= Math.min(maxY, handleEnd); y++) {
    let l = -1;
    let r = -1;
    for (let x = minX; x <= maxX; x++) {
      if (mask[y * sw + x]) {
        if (l === -1) l = x;
        r = x;
      }
    }
    if (l === -1) continue;
    const leftStick = Math.max(0, leftOuterWallRef - l);
    const rightStick = Math.max(0, r - rightOuterWallRef);
    if (leftStick > maxLeftStick) maxLeftStick = leftStick;
    if (rightStick > maxRightStick) maxRightStick = rightStick;
    if (leftStick >= bumpVisThresh || rightStick >= bumpVisThresh) {
      if (y < handleHitMinY) handleHitMinY = y;
      if (y > handleHitMaxY) handleHitMaxY = y;
    }
    const asym = Math.abs(leftStick - rightStick) / Math.max(1, avgBaseWidth);
    if (asym > maxAsymProtrusion) maxAsymProtrusion = asym;
  }

  const sideProtrusionScore = Number(maxAsymProtrusion.toFixed(3));
  const leftStickRatio = maxLeftStick / Math.max(1, avgBaseWidth);
  const rightStickRatio = maxRightStick / Math.max(1, avgBaseWidth);
  // Support BOTH 1-handle mugs/ca AND 2-handle cups (symmetrical outer bumps in the middle band)
  const hasTwoHandles =
    !usedFallbackMask &&
    leftStickRatio >= 0.14 &&
    rightStickRatio >= 0.14 &&
    Math.abs(leftStickRatio - rightStickRatio) <= 0.16 &&
    Math.max(leftStickRatio, rightStickRatio) <= Math.min(leftStickRatio, rightStickRatio) * 1.6;
  const hasOneHandle =
    !usedFallbackMask &&
    !hasTwoHandles &&
    sideProtrusionScore >= 0.14 &&
    Math.min(leftStickRatio, rightStickRatio) <= 0.16;
  const hasHandleHint = hasOneHandle || hasTwoHandles;
  const handleSide: 'left' | 'right' | 'both' | null = hasTwoHandles
    ? 'both'
    : hasOneHandle
    ? maxRightStick >= maxLeftStick
      ? 'right'
      : 'left'
    : null;
  const isCupHint =
    !usedFallbackMask &&
    !hasHandleHint &&
    bboxRatio >= 0.68 &&
    topWidthRatio >= 0.9;

  // Measure body-top width (below narrow screw cap) vs bottom base width to detect tapered disposable plastic cups
  const bodyTopStart = minY + Math.floor(bboxH * 0.18);
  const bodyTopEnd = minY + Math.max(Math.floor(bboxH * 0.18) + 1, Math.floor(bboxH * 0.36));
  const baseCheckStart = minY + Math.floor(bboxH * 0.80);
  const baseCheckEnd = minY + Math.max(Math.floor(bboxH * 0.80) + 1, Math.floor(bboxH * 0.95));
  let bodyTopWSum = 0;
  let bodyTopCnt = 0;
  let baseCheckWSum = 0;
  let baseCheckCnt = 0;
  for (let y = bodyTopStart; y <= Math.min(maxY, bodyTopEnd); y++) {
    if (rowCounts[y] > 0) {
      bodyTopWSum += rowCounts[y];
      bodyTopCnt += 1;
    }
  }
  for (let y = baseCheckStart; y <= Math.min(maxY, baseCheckEnd); y++) {
    if (rowCounts[y] > 0) {
      baseCheckWSum += rowCounts[y];
      baseCheckCnt += 1;
    }
  }
  const avgBodyTopW = bodyTopCnt > 0 ? bodyTopWSum / bodyTopCnt : avgTopWidth;
  const avgBaseCheckW = baseCheckCnt > 0 ? baseCheckWSum / baseCheckCnt : avgBaseWidth;
  const baseToTopBodyRatio = Number((avgBaseCheckW / Math.max(1, avgBodyTopW)).toFixed(3));

  // Check for a clear horizontal lid/collar seam line inside 10%-30% of container height
  // (uses vertical luminance jump so rounded rim silhouettes don't falsely trigger a lid seam).
  let hasLidSeamLine = false;
  const seamY0 = Math.max(1, minY + Math.floor(bboxH * 0.10));
  const seamY1 = Math.min(sh - 2, minY + Math.floor(bboxH * 0.30));
  for (let y = seamY0; y <= Math.min(maxY - 1, seamY1); y++) {
    let strongCount = 0;
    let totalInRow = 0;
    for (let x = minX; x <= maxX; x++) {
      const p = y * sw + x;
      if (!mask[p]) continue;
      totalInRow += 1;
      if (Math.abs(lum[p + sw] - lum[p - sw]) > 22) strongCount += 1;
    }
    if (totalInRow >= 8 && strongCount / totalInRow >= 0.42) {
      hasLidSeamLine = true;
      break;
    }
  }

  // ------------------------------------------------------------------
  // Step 3b: Dual-shape validation:
  //   (1) Upright cylinder bottle/tumbler
  //   (2) Upright mug/ca with 1 or 2 handles (allowing gentle downward phone perspective)
  // Rejects slanted/lumpy backpacks & bags.
  // ------------------------------------------------------------------
  const cylY0 = minY + Math.floor(bboxH * 0.20);
  const cylY1 = minY + Math.floor(bboxH * 0.92);
  const sampleYs: number[] = [];
  const sampleLs: number[] = [];
  const sampleRs: number[] = [];
  const sampleWs: number[] = [];
  const sampleMids: number[] = [];
  for (let y = cylY0; y <= cylY1; y++) {
    let l = -1;
    let r = -1;
    for (let x = minX; x <= maxX; x++) {
      if (mask[y * sw + x]) {
        if (l === -1) l = x;
        r = x;
      }
    }
    if (l === -1 || r - l < 4) continue;
    sampleYs.push(y);
    sampleLs.push(l);
    sampleRs.push(r);
    sampleWs.push(r - l + 1);
    sampleMids.push((l + r) / 2);
  }

  const computeSlope = (xs: number[], ys: number[]) => {
    const n = xs.length;
    if (n < 4) return 0;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < n; i++) {
      sx += xs[i];
      sy += ys[i];
    }
    const mx = sx / n;
    const my = sy / n;
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      num += (xs[i] - mx) * (ys[i] - my);
      den += (xs[i] - mx) * (xs[i] - mx);
    }
    return den > 0 ? num / den : 0;
  };
  const computeStd = (arr: number[]) => {
    if (arr.length < 3) return 0;
    let sum = 0;
    for (const v of arr) sum += v;
    const m = sum / arr.length;
    let vSum = 0;
    for (const v of arr) vSum += (v - m) * (v - m);
    return Math.sqrt(vSum / arr.length);
  };

  const medianBodyW = sampleWs.length > 0 ? medianNumber(sampleWs) : Math.max(1, avgBaseWidth);
  const leftSlope = computeSlope(sampleYs, sampleLs);
  const rightSlope = computeSlope(sampleYs, sampleRs);
  const midSlope = computeSlope(sampleYs, sampleMids);
  const bestWallSlope = Math.min(Math.abs(leftSlope), Math.abs(rightSlope));
  const bestWallStdNorm =
    Math.min(computeStd(sampleLs), computeStd(sampleRs)) / Math.max(1, medianBodyW);
  const bodyWidthStdNorm = computeStd(sampleWs) / Math.max(1, medianBodyW);
  const solidityRatio = maskCount / Math.max(1, bboxW * bboxH);
  const isAspectOk = bboxRatio >= 0.24 && bboxRatio <= 1.25;
  const isTopBottomOk = topWidthRatio >= 0.40 && topWidthRatio <= 1.48;

  // Compare horizontal center of the top rim vs bottom base (ignores mug handle protrusion in the middle!)
  const rimRows = sampleMids.slice(0, Math.max(2, Math.floor(sampleMids.length * 0.2)));
  const baseRowsM = sampleMids.slice(Math.floor(sampleMids.length * 0.8));
  const meanOf = (arr: number[]) =>
    arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
  const upperMidX = meanOf(rimRows);
  const lowerMidX = meanOf(baseRowsM);
  const rimToBaseShift = Math.abs(upperMidX - lowerMidX) / Math.max(1, bboxH);

  // Measure the handle-free side wall separately so mugs with a side handle stay valid even viewed slightly from above
  const twoHandleWallSpan = Math.max(1, bboxH * 0.76);
  const twoHandleWallSlope = Math.min(
    Math.abs(lowerLeft - upperLeft) / twoHandleWallSpan,
    Math.abs(lowerRight - upperRight) / twoHandleWallSpan
  );
  const oppositeWallSlope = hasTwoHandles
    ? twoHandleWallSlope
    : hasOneHandle
    ? handleSide === 'right'
      ? Math.abs(leftSlope)
      : Math.abs(rightSlope)
    : bestWallSlope;
  const oppositeWallStdNorm = hasOneHandle
    ? (handleSide === 'right' ? computeStd(sampleLs) : computeStd(sampleRs)) /
      Math.max(1, medianBodyW)
    : bestWallStdNorm;

  // Shape 1: Upright cylinder bottle / tumbler (no handle)
  const isUprightBottleShape =
    !hasHandleHint &&
    !usedFallbackMask &&
    sampleYs.length >= 6 &&
    isAspectOk &&
    isTopBottomOk &&
    rimToBaseShift <= 0.14 &&
    oppositeWallSlope <= 0.16 &&
    oppositeWallStdNorm <= 0.085 &&
    Math.abs(midSlope) <= 0.14 &&
    Math.abs(leftSlope) <= 0.26 &&
    Math.abs(rightSlope) <= 0.26 &&
    bodyWidthStdNorm <= 0.20 &&
    solidityRatio >= 0.68;

  // Shape 2: Upright mug / cup with 1 side handle OR 2 symmetrical side handles
  // Allows slight downward perspective (e.g. mug photographed on floor/desk from ~20° above),
  // while still rejecting leaning/diagonal backpacks (huge midSlope/rimToBaseShift or non-returning base flare).
  const isHandledMugShape =
    hasHandleHint &&
    !usedFallbackMask &&
    sampleYs.length >= 6 &&
    isAspectOk &&
    isTopBottomOk &&
    rimToBaseShift <= (hasTwoHandles ? 0.14 : 0.16) &&
    oppositeWallSlope <= 0.16 &&
    oppositeWallStdNorm <= (hasTwoHandles ? 0.16 : 0.095) &&
    Math.abs(midSlope) <= (hasTwoHandles ? 0.16 : 0.24) &&
    bodyWidthStdNorm <= (hasTwoHandles ? 0.44 : 0.26) &&
    solidityRatio >= (hasTwoHandles ? 0.56 : 0.58);

  const isUprightCylinder = isUprightBottleShape || isHandledMugShape;

  // Tight cylinder body horizontal bounds (excluding handle protrusion(s) for crisp drawing)
  const cylLeftPx =
    handleSide === 'left' || handleSide === 'both'
      ? Math.max(minX, Math.round(hasTwoHandles ? (upperLeft + lowerLeft) / 2 : bodyLeft))
      : sampleLs.length > 0
      ? Math.round(medianNumber(sampleLs))
      : minX;
  const cylRightPx =
    handleSide === 'right' || handleSide === 'both'
      ? Math.min(maxX, Math.round(hasTwoHandles ? (upperRight + lowerRight) / 2 : bodyRight))
      : sampleRs.length > 0
      ? Math.round(medianNumber(sampleRs))
      : maxX;
  const cylW = Math.max(4, cylRightPx - cylLeftPx + 1);
  const resolvedHandleTop =
    handleHitMaxY > handleHitMinY ? handleHitMinY / sh : (minY + bboxH * 0.24) / sh;
  const resolvedHandleHeight =
    handleHitMaxY > handleHitMinY
      ? Math.max(0.08, (handleHitMaxY - handleHitMinY + 1) / sh)
      : (bboxH * 0.44) / sh;
  const cylinderGuide: CylinderGuide | null = isUprightCylinder
    ? {
        x: cylLeftPx / sw,
        y: minY / sh,
        w: cylW / sw,
        h: bboxH / sh,
        topCapRatio: topWidthRatio,
        handleSide,
        handleTop: resolvedHandleTop,
        handleHeight: resolvedHandleHeight,
      }
    : null;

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
  if (hasTwoHandles) shapeTags.push('Có 2 quai cầm');
  else if (hasOneHandle) shapeTags.push('Có quai cầm');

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

  // Only flag background clutter gently; never block normal desk/laptop backgrounds
  const backgroundIsCluttered =
    !usedCenterSeedFallback && rawBackgroundNoiseHigh && avgBgDistInside < 42;
  if (backgroundIsCluttered) {
    needsManualReview = true;
    reviewReasons.push('Nền chụp nhiều chi tiết');
  }

  if (
    !usedFallbackMask &&
    !usedCenterSeedFallback &&
    avgBgDistInside < 36 &&
    primaryKey === classifyColorGroup(bgR, bgG, bgB)
  ) {
    needsManualReview = true;
    reviewReasons.push('Màu bình gần giống nền hoặc bán trong suốt');
  }

  // Soft warning only (never hard-block real users) for possible phone/laptop screen recapture
  if (screenSuspected) {
    needsManualReview = true;
    if (!reviewReasons.includes('Nghi chụp màn hình')) {
      reviewReasons.push('Nghi chụp màn hình');
    }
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
  // Step 4b: Object isolation + acceptance filter + confidence score (0-100)
  // ------------------------------------------------------------------
  const isNeutralPale = (k: ColorGroupKey) => k === 'white' || k === 'gray';
  const allZonesNeutralPale =
    isNeutralPale(colorZones.top.key) &&
    isNeutralPale(colorZones.middle.key) &&
    isNeutralPale(colorZones.bottom.key);

  const isBlankOrFaint =
    (globalLumStd < 11 && globalEdgeRatio < 0.015) ||
    rawMaskCoverage < 0.045 ||
    (rawMaskCoverage < 0.08 && globalEdgeRatio < 0.02) ||
    (usedFallbackMask && rawMaskCoverage > 0.94 && globalLumStd < 14 && globalEdgeRatio < 0.02) ||
    (!usedFallbackMask && avgBgDistInside < 26 && detailDensity < 0.015 && insideLumStd < 12);

  // Reject ceilings, walls, desks, tiled floors or any unisolated mass touching all edges
  const isUnisolatedPlane = !isBlankOrFaint && !isClosedCenterObject;

  // Lid & bottom-vs-top taper checks to prevent disposable/open plastic cups from passing as bottles
  const hasLidHint =
    topWidthRatio < 0.86 ||
    hasLidSeamLine ||
    colorZones.top.key !== colorZones.middle.key;

  const isTaperedCupShape =
    !isBlankOrFaint &&
    !isUnisolatedPlane &&
    isUprightCylinder &&
    !hasHandleHint &&
    baseToTopBodyRatio < 0.78;

  const isOpenNoLidCup =
    !isBlankOrFaint &&
    !isUnisolatedPlane &&
    isUprightCylinder &&
    !hasHandleHint &&
    !isTaperedCupShape &&
    !hasLidHint &&
    bboxRatio >= 0.36;

  // Plain disposable plastic cup heuristic (white/pale low-detail cup OR tapered bottom-narrower cup OR lidless cup)
  const isPlainPlasticCup =
    !isBlankOrFaint &&
    !isUnisolatedPlane &&
    !hasHandleHint &&
    (isTaperedCupShape ||
      ((primaryKey === 'white' || (primaryKey === 'gray' && avgLightness >= 0.66)) &&
        avgLightness >= 0.66 &&
        avgSaturation <= 0.22 &&
        allZonesNeutralPale &&
        topWidthRatio >= 0.9 &&
        detailDensity < 0.11 &&
        bboxRatio >= 0.44 &&
        bboxRatio <= 1.25));

  let objectVerdict: ObjectVerdict = 'valid_container';
  let rejectReason: string | null = null;
  let confidenceNote: string | null = null;
  let effectiveHasHandle = hasHandleHint;
  let effectiveShapeTags = shapeTags;

  if (isBlankOrFaint) {
    objectVerdict = 'empty_frame';
    rejectReason =
      'Không phát hiện bình hoặc ca nước trong khung hình, vui lòng chụp lại gần hơn';
    confidenceNote = `Vùng vật thể nhỏ/mờ (độ phủ ${Math.round(rawMaskCoverage * 100)}%, độ tương phản ${Math.round(globalLumStd)}).`;
    needsManualReview = true;
    effectiveHasHandle = false;
    effectiveShapeTags = ['Không rõ vật thể'];
    if (!reviewReasons.includes('Khung hình trống hoặc quá mờ')) {
      reviewReasons.push('Khung hình trống hoặc quá mờ');
    }
  } else if (isUnisolatedPlane) {
    objectVerdict = 'empty_frame';
    rejectReason =
      'Chưa thấy vật thể rõ ràng — hãy đưa bình hoặc ca nước vào giữa khung';
    confidenceNote = hasLongParallelLines
      ? 'Phát hiện đường thẳng kéo dài (như trần nhà/vân gỗ/khe gạch), không phải khối bình/ca.'
      : 'Vật thể không tách biệt khỏi viền khung (có thể là tường, trần nhà hoặc mặt bàn).';
    needsManualReview = true;
    effectiveHasHandle = false;
    effectiveShapeTags = ['Không tách biệt khỏi nền'];
    if (!reviewReasons.includes('Chưa thấy vật thể khép kín ở giữa khung')) {
      reviewReasons.push('Chưa thấy vật thể khép kín ở giữa khung');
    }
  } else if (!isUprightCylinder) {
    objectVerdict = 'empty_frame';
    rejectReason =
      'Vật thể chưa đúng dáng trụ đứng của bình hoặc ca có quai — hãy đặt thẳng đứng';
    confidenceNote = `Dáng vật thể chưa thẳng/cân đối (độ nghiêng ${Math.abs(midSlope).toFixed(2)}, độ đầy ${Math.round(solidityRatio * 100)}%).`;
    needsManualReview = true;
    effectiveHasHandle = false;
    effectiveShapeTags = ['Không đúng dáng bình/ca'];
    if (!reviewReasons.includes('Chưa đúng dáng trụ đứng của bình/ca')) {
      reviewReasons.push('Chưa đúng dáng trụ đứng của bình/ca');
    }
  } else if (isTaperedCupShape) {
    objectVerdict = 'plain_plastic_cup';
    rejectReason =
      'Đáy nhỏ hơn miệng (nghi ly nhựa dùng 1 lần) — vui lòng dùng bình có nắp hoặc ca có quai';
    confidenceNote = `Tỷ lệ đáy/miệng ${Math.round(baseToTopBodyRatio * 100)}% (đáy hẹp hơn miệng như ly nhựa).`;
    needsManualReview = true;
    if (!reviewReasons.includes('Đáy nhỏ hơn miệng (nghi ly nhựa)')) {
      reviewReasons.push('Đáy nhỏ hơn miệng (nghi ly nhựa)');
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
  } else if (isOpenNoLidCup) {
    objectVerdict = 'plain_plastic_cup';
    rejectReason =
      'Chưa thấy nắp bình — vui lòng đậy nắp vào rồi chụp lại để tránh nhầm với ly nhựa';
    confidenceNote = 'Vật thể hình trụ không có quai và chưa phát hiện nắp/cổ bình rõ ràng.';
    needsManualReview = true;
    if (!reviewReasons.includes('Chưa đậy nắp bình')) {
      reviewReasons.push('Chưa đậy nắp bình');
    }
  } else if (effectiveHasHandle) {
    objectVerdict = 'valid_container';
    confidenceNote = hasTwoHandles
      ? 'Phát hiện ca/bình có 2 quai cầm hai bên hợp lệ.'
      : 'Phát hiện ca/bình có quai cầm hợp lệ.';
  } else {
    objectVerdict = 'valid_container';
    confidenceNote =
      topWidthRatio < 0.82
        ? 'Phát hiện bình nước có cấu trúc cổ/nắp rõ.'
        : 'Phát hiện vật dụng đựng nước hợp lệ.';
  }

  // Compute confidence score (0-100) for auto-approval gating (>= 70 and no warnings -> approved)
  let confidenceScore = 0;
  const effectiveOvalScore = usedCenterSeedFallback ? 0.5 : ovalAreaRatio;
  if (isClosedCenterObject) confidenceScore += 35;
  if (effectiveOvalScore >= 0.14 && effectiveOvalScore <= 0.90) confidenceScore += 20;
  else if (effectiveOvalScore >= 0.10 && effectiveOvalScore <= 0.96) confidenceScore += 10;

  if (avgBgDistInside >= 60 || (usedCenterSeedFallback && centerVsSideDist >= 42)) confidenceScore += 15;
  else if (avgBgDistInside >= 42 || (usedCenterSeedFallback && centerVsSideDist >= 26)) confidenceScore += 10;

  const hasDistinctZones =
    colorZones.top.key !== colorZones.middle.key ||
    colorZones.middle.key !== colorZones.bottom.key;

  if (effectiveHasHandle) confidenceScore += 20;
  else if (!usedFallbackMask && topWidthRatio < 0.84) confidenceScore += 20;
  else if (detailDensity >= 0.08 || hasDistinctZones) confidenceScore += 15;
  else confidenceScore += 10;

  if (!backgroundIsCluttered) confidenceScore += 10;
  else confidenceScore -= 15;

  if (objectVerdict === 'empty_frame') confidenceScore = Math.min(confidenceScore, 25);
  else if (objectVerdict === 'plain_plastic_cup') confidenceScore = Math.min(confidenceScore, 35);

  confidenceScore = Math.max(0, Math.min(100, Math.round(confidenceScore)));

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

  const rawMaskCoverageFinal = usedCenterSeedFallback
    ? maskCount / Math.max(1, totalPixels)
    : rawMaskCoverage;
  const ovalAreaRatioFinal = usedCenterSeedFallback
    ? Number((() => {
        let count = 0;
        for (let y = 0; y < sh; y++) {
          for (let x = 0; x < sw; x++) {
            const dx = (x - centerX) / ovalRx;
            const dy = (y - centerY) / ovalRy;
            if (dx * dx + dy * dy <= 1 && mask[y * sw + x]) count += 1;
          }
        }
        return count / Math.max(1, ovalTotal);
      })().toFixed(3))
    : ovalAreaRatio;
  const maskAreaRatio = Number(rawMaskCoverageFinal.toFixed(3));

  const features: BottleFeatures = {
    object_verdict: objectVerdict,
    reject_reason: rejectReason,
    confidence_note: confidenceNote,
    confidence_score: confidenceScore,
    screen_suspected: screenSuspected,
    mask_area_ratio: maskAreaRatio,
    oval_area_ratio: ovalAreaRatioFinal,

    bbox_ratio: bboxRatio,
    height_to_width: heightToWidth,
    top_width_ratio: topWidthRatio,
    side_protrusion_score: effectiveHasHandle ? sideProtrusionScore : 0,
    shape_tags: effectiveShapeTags,
    color_primary: primaryKey,
    color_primary_label: primaryBucket.label,
    color_primary_hex: primaryBucket.hex,
    color_coverage: primaryCoverage,
    color_saturation: avgSaturation,
    color_zones: colorZones,
    has_handle_hint: effectiveHasHandle,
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

  // Only emit a real live cylinder & contour when an actual upright bottle/mug is detected
  const isValidLiveShape =
    objectVerdict === 'valid_container' && isClosedCenterObject && isUprightCylinder;
  const contour = isValidLiveShape
    ? traceSmoothContour(mask, sw, sh, minY, maxY)
    : [];

  return {
    features,
    contour,
    cylinder: isValidLiveShape ? cylinderGuide : null,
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
  return analyzeBottlePixelsInternal(pixels, sw, sh).features;
}

/**
 * Compute the exact source crop rectangle matching CSS `object-cover` so the live contour
 * drawn over the <video> aligns 1:1 with the pixels shown on the user's screen.
 */
function computeCoverCrop(
  natW: number,
  natH: number,
  displayW: number,
  displayH: number
): { sx: number; sy: number; sWidth: number; sHeight: number } {
  if (displayW <= 0 || displayH <= 0) {
    return { sx: 0, sy: 0, sWidth: natW, sHeight: natH };
  }
  const srcRatio = natW / natH;
  const dstRatio = displayW / displayH;
  if (srcRatio > dstRatio) {
    const sWidth = natH * dstRatio;
    return {
      sx: (natW - sWidth) / 2,
      sy: 0,
      sWidth,
      sHeight: natH,
    };
  }
  const sHeight = natW / dstRatio;
  return {
    sx: 0,
    sy: (natH - sHeight) / 2,
    sWidth: natW,
    sHeight,
  };
}

/**
 * Capture and analyze the visible region of a live camera <video> element, returning
 * both BottleFeatures and the real traced silhouette contour aligned to the preview box.
 * Immediately wipes the temporary Canvas buffer afterward.
 */
export function extractLiveFrameWithContour(
  video: HTMLVideoElement,
  displayW = 0,
  displayH = 0
): LiveFrameAnalysis {
  const natW = video.videoWidth;
  const natH = video.videoHeight;
  if (!natW || !natH) {
    throw new Error('Camera chưa sẵn sàng, vui lòng thử lại.');
  }

  const crop = computeCoverCrop(natW, natH, displayW, displayH);
  const maxDim = 192;
  const scale = Math.min(1, maxDim / Math.max(crop.sWidth, crop.sHeight));
  const sw = Math.max(24, Math.round(crop.sWidth * scale));
  const sh = Math.max(24, Math.round(crop.sHeight * scale));

  const analysisCanvas = document.createElement('canvas');
  analysisCanvas.width = sw;
  analysisCanvas.height = sh;
  try {
    const ctx = analysisCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Trình duyệt không hỗ trợ xử lý hình ảnh.');
    }
    ctx.drawImage(video, crop.sx, crop.sy, crop.sWidth, crop.sHeight, 0, 0, sw, sh);
    const imageData = ctx.getImageData(0, 0, sw, sh);
    return analyzeBottlePixelsInternal(imageData.data, sw, sh);
  } finally {
    const ctx = analysisCanvas.getContext('2d');
    ctx?.clearRect(0, 0, analysisCanvas.width, analysisCanvas.height);
    analysisCanvas.width = 0;
    analysisCanvas.height = 0;
  }
}

/**
 * Capture and analyze the current frame of a live camera <video> element,
 * immediately wiping the temporary Canvas buffer afterward.
 */
export function extractBottleFeaturesFromVideo(
  video: HTMLVideoElement,
  displayW = 0,
  displayH = 0
): BottleFeatures {
  return extractLiveFrameWithContour(video, displayW, displayH).features;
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
  const ovalRatio = features.oval_area_ratio ?? maskRatio;
  const bboxRatio = features.bbox_ratio ?? features.aspect_ratio ?? 0;
  const reasons = features.review_reasons ?? [];

  if (features.object_verdict === 'empty_frame') {
    const isNotCylinder = reasons.includes('Chưa đúng dáng trụ đứng của bình/ca');
    const isUnisolated = reasons.includes('Chưa thấy vật thể khép kín ở giữa khung');
    return {
      state: 'empty',
      message: isNotCylinder
        ? 'Chưa đúng dáng trụ đứng của bình/ca — hãy đặt bình hoặc ca thẳng đứng'
        : isUnisolated
        ? 'Chưa thấy viền bình/ca rõ ràng — hướng camera vào bình hoặc ca nước'
        : 'Chưa thấy bình/ca nước, vui lòng đưa lại gần hơn',
      canAutoCapture: false,
    };
  }

  if (ovalRatio > 0.96) {
    return {
      state: 'too_close',
      message: 'Đưa bình/ca ra xa nhẹ để thấy rõ đường viền',
      canAutoCapture: false,
    };
  }

  if (ovalRatio > 0 && ovalRatio < 0.10) {
    return {
      state: 'too_far',
      message: 'Đưa bình/ca lại gần hơn một chút',
      canAutoCapture: false,
    };
  }

  if (features.object_verdict === 'plain_plastic_cup') {
    const isNoLid = reasons.includes('Chưa đậy nắp bình');
    const isTapered = reasons.includes('Đáy nhỏ hơn miệng (nghi ly nhựa)');
    return {
      state: 'cup_warning',
      message: isNoLid
        ? 'Hãy đậy nắp bình vào rồi chụp lại để tránh nhầm với ly nhựa'
        : isTapered
        ? 'Đáy nhỏ hơn miệng (nghi ly nhựa) — hãy dùng bình có nắp hoặc ca có quai'
        : 'Có thể là ly nhựa trơn, vui lòng dùng bình có nắp hoặc ca có quai',
      canAutoCapture: false,
    };
  }

  if (bboxRatio > 1.45) {
    return {
      state: 'angle',
      message: 'Đặt bình/ca thẳng đứng dọc theo khung bo tròn',
      canAutoCapture: false,
    };
  }

  // Cluttered desk/keyboard backgrounds no longer block auto-capture!
  return {
    state: 'ready',
    message: 'Đã khớp khung bình/ca — giữ yên một chút để khóa mặt trước',
    canAutoCapture: true,
  };
}

