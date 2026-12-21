import * as tf from '@tensorflow/tfjs';
import * as tmImage from '@teachablemachine/image';
import { APP_CONFIG, type AiLabelKey } from '../config';
import type { AiClassScores } from '../types';

export type ModelLoadStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface AiPredictionResult {
  topLabel: AiLabelKey;
  confidence: number; // 0..1
  margin: number; // binh_ca_nhan - khong_hop_le (-1..1)
  scores: AiClassScores;
  frontScores: AiClassScores;
  rotateScores: AiClassScores;
  isValid: boolean;
  rejectReason?: 'invalid_label' | 'low_confidence' | 'low_margin';
  modelSource: 'remote' | 'local';
}

let cachedModel: tmImage.CustomMobileNet | null = null;
let cachedSource: 'remote' | 'local' = 'remote';
let loadPromise: Promise<tmImage.CustomMobileNet> | null = null;
let currentStatus: ModelLoadStatus = 'idle';
let lastErrorMessage: string | null = null;

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function normalizeLabelName(raw: string): AiLabelKey | null {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (
    cleaned === APP_CONFIG.AI_VALID_LABEL ||
    cleaned.includes('binh_ca_nhan') ||
    cleaned.includes('bình_cá_nhân') ||
    cleaned.includes('hop_le') && !cleaned.includes('khong') && !cleaned.includes('không')
  ) {
    return APP_CONFIG.AI_VALID_LABEL;
  }
  if (
    cleaned === APP_CONFIG.AI_INVALID_LABEL ||
    cleaned.includes('khong_hop_le') ||
    cleaned.includes('không_hợp_lệ')
  ) {
    return APP_CONFIG.AI_INVALID_LABEL;
  }
  return null;
}

export function getAiModelState(): {
  status: ModelLoadStatus;
  error: string | null;
  source: 'remote' | 'local';
} {
  return {
    status: currentStatus,
    error: lastErrorMessage,
    source: cachedSource,
  };
}

/**
 * Tải mô hình AI Teachable Machine 1 lần duy nhất cho phiên trình duyệt.
 * Ưu tiên URL từ config (tận dụng HTTP cache trình duyệt), sau đó tự fallback về `./model/` nếu có.
 */
export async function loadAiModel(
  onStatusChange?: (status: ModelLoadStatus, error?: string | null) => void
): Promise<tmImage.CustomMobileNet> {
  if (cachedModel) {
    currentStatus = 'ready';
    onStatusChange?.('ready', null);
    return cachedModel;
  }

  if (loadPromise) {
    currentStatus = 'loading';
    onStatusChange?.('loading', null);
    return loadPromise;
  }

  currentStatus = 'loading';
  lastErrorMessage = null;
  onStatusChange?.('loading', null);

  loadPromise = (async () => {
    try {
      await tf.ready();
    } catch {
      // Ignore backend warning; tmImage will initialize default backend
    }

    const remoteBase = ensureTrailingSlash(APP_CONFIG.AI_MODEL_URL);
    const cacheMarkerKey = `eco-bottle-tm-ver:${remoteBase}`;
    try {
      // Check live metadata.json (tiny ~200B) so re-trained models at the same URL auto-refresh
      let liveVersion: string = APP_CONFIG.AI_MODEL_VERSION;
      try {
        const metaRes = await fetch(`${remoteBase}metadata.json?t=${Date.now()}`, {
          cache: 'no-store',
        });
        if (metaRes.ok) {
          const metaJson = (await metaRes.json()) as { timeStamp?: string };
          if (metaJson?.timeStamp) {
            liveVersion = metaJson.timeStamp;
          }
        }
      } catch {
        // Ignore and fall back to configured version
      }

      let cachedVersion: string | null = null;
      try {
        cachedVersion = localStorage.getItem(cacheMarkerKey);
      } catch {
        cachedVersion = null;
      }

      if (cachedVersion !== liveVersion) {
        await Promise.allSettled([
          fetch(`${remoteBase}model.json`, { cache: 'reload' }),
          fetch(`${remoteBase}metadata.json`, { cache: 'reload' }),
          fetch(`${remoteBase}model.weights.bin`, { cache: 'reload' }),
        ]);
      }

      const versionKey = encodeURIComponent(liveVersion);
      const model = await tmImage.load(
        `${remoteBase}model.json?v=${versionKey}`,
        `${remoteBase}metadata.json?v=${versionKey}`
      );
      try {
        localStorage.setItem(cacheMarkerKey, liveVersion);
      } catch {
        // Ignore storage errors
      }
      cachedModel = model;
      cachedSource = 'remote';
      currentStatus = 'ready';
      onStatusChange?.('ready', null);
      return model;
    } catch (remoteErr) {
      // Fallback sang thư mục local /model/ nếu có
      const localBase = ensureTrailingSlash(APP_CONFIG.AI_LOCAL_FALLBACK_URL);
      try {
        const localModel = await tmImage.load(
          `${localBase}model.json`,
          `${localBase}metadata.json`
        );
        cachedModel = localModel;
        cachedSource = 'local';
        currentStatus = 'ready';
        onStatusChange?.('ready', null);
        return localModel;
      } catch {
        currentStatus = 'error';
        const msg =
          remoteErr instanceof Error && remoteErr.message
            ? `Không thể tải mô hình AI (${remoteErr.message}). Kiểm tra kết nối mạng và thử lại.`
            : 'Không thể tải mô hình AI. Vui lòng kiểm tra kết nối mạng và thử lại.';
        lastErrorMessage = msg;
        loadPromise = null;
        onStatusChange?.('error', msg);
        throw new Error(msg);
      }
    }
  })();

  return loadPromise;
}

function mapPredictionsToScores(
  predictions: Array<{ className: string; probability: number }>
): AiClassScores {
  let validScore = 0;
  let invalidScore = 0;

  for (const pred of predictions) {
    const mapped = normalizeLabelName(pred.className);
    if (mapped === APP_CONFIG.AI_VALID_LABEL) {
      validScore += pred.probability;
    } else if (mapped === APP_CONFIG.AI_INVALID_LABEL) {
      invalidScore += pred.probability;
    }
  }

  // Fallback by class index order if user renamed labels in a future model export
  if (validScore === 0 && invalidScore === 0 && predictions.length >= 2) {
    validScore = predictions[0].probability;
    invalidScore = predictions[1].probability;
  }

  const total = validScore + invalidScore;
  if (total > 0) {
    return {
      binh_ca_nhan: Number((validScore / total).toFixed(4)),
      khong_hop_le: Number((invalidScore / total).toFixed(4)),
    };
  }

  return { binh_ca_nhan: 0, khong_hop_le: 1 };
}

/**
 * Dự đoán trên cả 2 khung hình (mặt trước + góc xoay), lấy điểm trung bình từng nhãn.
 */
export async function predictTwoFrames(
  frontCanvas: HTMLCanvasElement,
  rotateCanvas: HTMLCanvasElement
): Promise<AiPredictionResult> {
  const model = await loadAiModel();

  const [frontRaw, rotateRaw] = await Promise.all([
    model.predict(frontCanvas, false),
    model.predict(rotateCanvas, false),
  ]);

  const frontScores = mapPredictionsToScores(frontRaw);
  const rotateScores = mapPredictionsToScores(rotateRaw);

  const avgValid = Number(
    ((frontScores.binh_ca_nhan + rotateScores.binh_ca_nhan) / 2).toFixed(4)
  );
  const avgInvalid = Number(
    ((frontScores.khong_hop_le + rotateScores.khong_hop_le) / 2).toFixed(4)
  );

  const scores: AiClassScores = {
    binh_ca_nhan: avgValid,
    khong_hop_le: avgInvalid,
  };

  const topLabel: AiLabelKey =
    avgValid >= avgInvalid ? APP_CONFIG.AI_VALID_LABEL : APP_CONFIG.AI_INVALID_LABEL;
  const confidence = Math.max(avgValid, avgInvalid);
  const margin = Number((avgValid - avgInvalid).toFixed(4));

  let rejectReason: AiPredictionResult['rejectReason'];
  if (topLabel !== APP_CONFIG.AI_VALID_LABEL) {
    rejectReason = 'invalid_label';
  } else if (avgValid < APP_CONFIG.AI_MIN_CONFIDENCE) {
    rejectReason = 'low_confidence';
  } else if (margin < APP_CONFIG.AI_MIN_MARGIN) {
    rejectReason = 'low_margin';
  }

  const isValid = !rejectReason;

  return {
    topLabel,
    confidence,
    margin,
    scores,
    frontScores,
    rotateScores,
    isValid,
    rejectReason,
    modelSource: cachedSource,
  };
}

/**
 * Chuyển 1 File ảnh (chỉ dùng trong chế độ Bản thử nghiệm) sang canvas vuông 224x224
 * để đưa qua cùng luồng dự đoán AI mà không lưu ảnh lên server.
 */
export async function fileToModelCanvas(file: File): Promise<HTMLCanvasElement> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Tệp đã chọn không phải hình ảnh hợp lệ.');
  }
  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Không thể đọc tệp ảnh.'));
      img.src = objectUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    if (!natW || !natH) {
      throw new Error('Kích thước ảnh không hợp lệ.');
    }
    const size = APP_CONFIG.AI_INPUT_SIZE;
    // Exact center crop matching configured ratio (no background removal, no letterbox bars)
    const cropW = natW * APP_CONFIG.CENTER_CROP.widthRatio;
    const cropH = natH * APP_CONFIG.CENTER_CROP.heightRatio;
    const sx = (natW - cropW) / 2;
    const sy = (natH - cropH) / 2;

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Trình duyệt không hỗ trợ xử lý hình ảnh.');

    // Fill 224x224 cleanly from the center crop preserving natural aspect (object-cover)
    const scale = Math.max(size / cropW, size / cropH);
    const dw = cropW * scale;
    const dh = cropH * scale;
    ctx.drawImage(img, sx, sy, cropW, cropH, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return canvas;
  } finally {
    img.src = '';
    URL.revokeObjectURL(objectUrl);
  }
}

export function disposeCanvas(canvas: HTMLCanvasElement | null): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  ctx?.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
}
