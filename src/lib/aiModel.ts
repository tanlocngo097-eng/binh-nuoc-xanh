import * as tf from '@tensorflow/tfjs';
import * as tmImage from '@teachablemachine/image';
import { APP_CONFIG, type AiLabelKey } from '../config';
import { inspectPickedMediaFile } from './browserEnv';
import type { AiClassScores } from '../types';

export type ModelLoadStatus = 'idle' | 'loading' | 'warming' | 'ready' | 'error';

export interface AiPredictionResult {
  topLabel: AiLabelKey;
  confidence: number; // 0..1 (trung bình 2 bước)
  frontValidConfidence: number; // 0..1 điểm binh_ca_nhan ảnh 1
  rotateValidConfidence: number; // 0..1 điểm binh_ca_nhan ảnh 2
  margin: number; // binh_ca_nhan - khong_hop_le (-1..1)
  scores: AiClassScores;
  frontScores: AiClassScores;
  rotateScores: AiClassScores;
  isValid: boolean;
  rejectReason?:
    | 'invalid_label'
    | 'low_confidence'
    | 'low_confidence_shot1'
    | 'low_confidence_shot2'
    | 'low_margin';
  durationMs: number;
  modelSource: 'remote' | 'local';
}

export interface PredictOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
}

type StatusListener = (status: ModelLoadStatus, error?: string | null) => void;

let cachedModel: tmImage.CustomMobileNet | null = null;
let cachedSource: 'remote' | 'local' = 'remote';
let loadPromise: Promise<tmImage.CustomMobileNet> | null = null;
let isWarmedUp = false;
let isPredicting = false;
let activePredictRunId = 0;
let tfProdEnabled = false;
let currentStatus: ModelLoadStatus = 'idle';
let lastErrorMessage: string | null = null;
const statusListeners = new Set<StatusListener>();

function emitStatus(status: ModelLoadStatus, error: string | null = null): void {
  currentStatus = status;
  lastErrorMessage = error;
  for (const listener of statusListeners) {
    try {
      listener(status, error);
    } catch {
      // Ignore subscriber errors
    }
  }
}

/**
 * Nhường 1 khung hình cho trình duyệt kịp vẽ trạng thái loading / phản hồi nút bấm trước khi chạy AI.
 */
export function yieldToUi(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(() => {
        window.setTimeout(resolve, 0);
      });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export function isAiPredicting(): boolean {
  return isPredicting;
}

/**
 * Mở khóa an toàn khi người dùng bấm "Reset camera / Chụp lại từ đầu"
 * (tránh kẹt khóa vĩnh viễn nếu trình duyệt di động treo Promise WebGL).
 */
export function resetAiPredictLock(): void {
  activePredictRunId += 1;
  isPredicting = false;
}

function createAbortError(message = 'Đã hủy lượt xử lý AI.'): Error {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

function raceWithTimeoutAndAbort<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.clearTimeout(timerId);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createAbortError());
    };
    const timerId = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error('Xử lý AI mất quá nhiều thời gian — hãy bấm Reset camera / Chụp lại từ đầu.')
      );
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(value);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      }
    );
  });
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

function normalizeLabelName(raw: string): AiLabelKey | null {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, '_');
  if (
    cleaned === APP_CONFIG.AI_VALID_LABEL ||
    cleaned.includes('binh_ca_nhan') ||
    cleaned.includes('bình_cá_nhân') ||
    (cleaned.includes('hop_le') && !cleaned.includes('khong') && !cleaned.includes('không'))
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
  warmedUp: boolean;
} {
  return {
    status: currentStatus,
    error: lastErrorMessage,
    source: cachedSource,
    warmedUp: isWarmedUp,
  };
}

/**
 * Làm nóng (warm-up) WebGL shader bằng 1 canvas trống 224x224 ngay sau khi tải model.
 * Tensor trung gian do tmImage.predict tự giải phóng qua tf.tidy() + logits.dispose(),
 * canvas tạm được thu hồi ngay trong finally.
 */
async function warmUpModel(model: tmImage.CustomMobileNet): Promise<void> {
  if (isWarmedUp) return;

  const size = APP_CONFIG.AI_INPUT_SIZE;
  const dummyCanvas = document.createElement('canvas');
  dummyCanvas.width = size;
  dummyCanvas.height = size;

  try {
    const ctx = dummyCanvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
    }

    await yieldToUi();
    // Pre-compile WebGL shaders along the exact fromPixels -> normalize -> MobileNetV2 -> softmax path
    await model.predict(dummyCanvas, false);
    isWarmedUp = true;
  } catch {
    // Non-fatal fallback: keep model usable even if warm-up hits a transient WebGL quirk
    isWarmedUp = true;
  } finally {
    disposeCanvas(dummyCanvas);
  }
}

/**
 * Tải + làm nóng mô hình AI Teachable Machine đúng 1 lần duy nhất cho phiên trình duyệt (singleton).
 * Ưu tiên URL từ config (tận dụng HTTP cache theo version metadata.json), sau đó tự fallback về `./model/` nếu có.
 */
export async function loadAiModel(
  onStatusChange?: StatusListener
): Promise<tmImage.CustomMobileNet> {
  if (onStatusChange) {
    statusListeners.add(onStatusChange);
  }

  if (cachedModel && isWarmedUp) {
    emitStatus('ready', null);
    if (onStatusChange) {
      // Remove one-shot caller only after initial sync handled by consumer if needed
      statusListeners.delete(onStatusChange);
    }
    return cachedModel;
  }

  if (loadPromise) {
    onStatusChange?.(currentStatus, lastErrorMessage);
    try {
      return await loadPromise;
    } finally {
      if (onStatusChange) statusListeners.delete(onStatusChange);
    }
  }

  emitStatus('loading', null);

  loadPromise = (async () => {
    try {
      if (!tfProdEnabled) {
        tf.enableProdMode();
        tfProdEnabled = true;
      }
      await tf.ready();
    } catch {
      // Ignore backend warning; tmImage will initialize default backend
    }

    await yieldToUi();

    const remoteBase = ensureTrailingSlash(APP_CONFIG.AI_MODEL_URL);
    try {
      // Check live metadata.json (tiny ~200B) so re-trained models at the same URL auto-refresh
      // WITHOUT double-downloading model.weights.bin.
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

      const versionKey = encodeURIComponent(liveVersion);
      const model = await tmImage.load(
        `${remoteBase}model.json?v=${versionKey}`,
        `${remoteBase}metadata.json?v=${versionKey}`
      );

      cachedModel = model;
      cachedSource = 'remote';

      emitStatus('warming', null);
      await warmUpModel(model);
      emitStatus('ready', null);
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

        emitStatus('warming', null);
        await warmUpModel(localModel);
        emitStatus('ready', null);
        return localModel;
      } catch {
        const msg =
          remoteErr instanceof Error && remoteErr.message
            ? `Không thể tải mô hình AI (${remoteErr.message}). Kiểm tra kết nối mạng và thử lại.`
            : 'Không thể tải mô hình AI. Vui lòng kiểm tra kết nối mạng và thử lại.';
        cachedModel = null;
        isWarmedUp = false;
        loadPromise = null;
        emitStatus('error', msg);
        throw new Error(msg);
      }
    }
  })();

  try {
    return await loadPromise;
  } finally {
    if (onStatusChange) {
      statusListeners.delete(onStatusChange);
    }
  }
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
 * Dự đoán tuần tự trên cả 2 khung hình (mặt trước -> nhường 1 frame -> góc xoay),
 * chặn gọi predict() chồng chéo, có timeout + AbortSignal an toàn và yêu cầu
 * CẢ 2 góc đều đạt ngưỡng AI_CONFIDENCE_THRESHOLD (>= 90%).
 */
export async function predictTwoFrames(
  frontCanvas: HTMLCanvasElement,
  rotateCanvas: HTMLCanvasElement,
  options?: PredictOptions
): Promise<AiPredictionResult> {
  if (isPredicting) {
    throw new Error('AI đang xử lý lượt chụp trước, vui lòng chờ giây lát.');
  }

  const timeoutMs = options?.timeoutMs ?? APP_CONFIG.AI_PREDICT_TIMEOUT_MS;
  const signal = options?.signal;
  const runId = ++activePredictRunId;
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  isPredicting = true;

  try {
    const model = await raceWithTimeoutAndAbort(loadAiModel(), timeoutMs, signal);

    if (signal?.aborted || activePredictRunId !== runId) {
      throw createAbortError();
    }

    // Yield 1 frame before inference so loading UI updates smoothly
    await yieldToUi();
    const frontRaw = await raceWithTimeoutAndAbort(
      model.predict(frontCanvas, false),
      timeoutMs,
      signal
    );

    if (signal?.aborted || activePredictRunId !== runId) {
      throw createAbortError();
    }

    // Yield 1 frame between shots so UI stays responsive on mobile GPUs
    await yieldToUi();
    const rotateRaw = await raceWithTimeoutAndAbort(
      model.predict(rotateCanvas, false),
      timeoutMs,
      signal
    );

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
    const threshold = APP_CONFIG.AI_CONFIDENCE_THRESHOLD;

    const frontTopInvalid = frontScores.binh_ca_nhan < frontScores.khong_hop_le;
    const rotateTopInvalid = rotateScores.binh_ca_nhan < rotateScores.khong_hop_le;
    const frontPassed = frontScores.binh_ca_nhan >= threshold;
    const rotatePassed = rotateScores.binh_ca_nhan >= threshold;

    let rejectReason: AiPredictionResult['rejectReason'];
    if (topLabel !== APP_CONFIG.AI_VALID_LABEL || frontTopInvalid || rotateTopInvalid) {
      rejectReason = 'invalid_label';
    } else if (!frontPassed && !rotatePassed) {
      rejectReason = 'low_confidence';
    } else if (!frontPassed) {
      rejectReason = 'low_confidence_shot1';
    } else if (!rotatePassed) {
      rejectReason = 'low_confidence_shot2';
    } else if (margin < APP_CONFIG.AI_MIN_MARGIN) {
      rejectReason = 'low_margin';
    }

    const isValid = !rejectReason;
    const endedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();

    return {
      topLabel,
      confidence,
      frontValidConfidence: frontScores.binh_ca_nhan,
      rotateValidConfidence: rotateScores.binh_ca_nhan,
      margin,
      scores,
      frontScores,
      rotateScores,
      isValid,
      rejectReason,
      durationMs: Math.max(0, Math.round(endedAt - startedAt)),
      modelSource: cachedSource,
    };
  } finally {
    if (activePredictRunId === runId) {
      isPredicting = false;
    }
  }
}

/**
 * Chuyển 1 File ảnh sang canvas vuông 224x224 (center crop, không lưu lên server).
 * Tương thích tốt với ảnh JPEG/PNG/WebP/HEIC từ Zalo WebView:
 * - Chấp nhận ảnh thiếu file.type nhưng đúng phần mở rộng.
 * - Từ chối rõ ràng tệp video nếu WebView mở nhầm chế độ quay phim.
 * - Ưu tiên createImageBitmap (tôn trọng hướng xoay EXIF) với fallback thẻ Image.
 */
export async function fileToModelCanvas(file: File): Promise<HTMLCanvasElement> {
  const media = inspectPickedMediaFile(file);
  if (media.isVideo) {
    throw new Error(
      'Tệp vừa chọn là video, không phải ảnh tĩnh. Vui lòng chuyển sang tab Chụp ảnh (Photo) rồi chụp lại.'
    );
  }
  if (!media.ok) {
    throw new Error(
      'Định dạng tệp không phải hình ảnh hợp lệ (chỉ hỗ trợ JPG, PNG, WebP, HEIC).'
    );
  }

  const size = APP_CONFIG.AI_INPUT_SIZE;
  const drawCroppedToCanvas = (
    source: CanvasImageSource,
    natW: number,
    natH: number
  ): HTMLCanvasElement => {
    if (!natW || !natH) {
      throw new Error('Kích thước ảnh không hợp lệ.');
    }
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
    ctx.drawImage(source, sx, sy, cropW, cropH, (size - dw) / 2, (size - dh) / 2, dw, dh);
    return canvas;
  };

  // Attempt 1: createImageBitmap (handles EXIF orientation & avoids large DOM Image overhead)
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return drawCroppedToCanvas(bitmap, bitmap.width, bitmap.height);
    } catch {
      // Some WebViews don't support options object or fail on HEIC -> try fallback without options / Image
      if (bitmap) {
        bitmap.close();
        bitmap = null;
      }
      try {
        bitmap = await createImageBitmap(file);
        return drawCroppedToCanvas(bitmap, bitmap.width, bitmap.height);
      } catch {
        // Fall through to HTMLImageElement decoding
      } finally {
        bitmap?.close();
      }
    } finally {
      bitmap?.close();
    }
  }

  // Attempt 2: Classic Image + Object URL decoding
  const objectUrl = URL.createObjectURL(file);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => {
        reject(new Error('Quá thời gian giải mã ảnh. Hãy thử chụp lại hoặc mở bằng Chrome/Safari.'));
      }, 10000);
      img.onload = () => {
        window.clearTimeout(timer);
        resolve();
      };
      img.onerror = () => {
        window.clearTimeout(timer);
        reject(
          new Error(
            media.isHeic
              ? 'Trình duyệt này chưa giải mã được ảnh HEIC/HEIF. Vui lòng chụp bằng camera trực tiếp hoặc mở bằng Safari/Chrome.'
              : 'Không thể giải mã tệp ảnh. Hãy thử chụp lại ở định dạng JPG/PNG.'
          )
        );
      };
      img.src = objectUrl;
    });
    const natW = img.naturalWidth || img.width;
    const natH = img.naturalHeight || img.height;
    return drawCroppedToCanvas(img, natW, natH);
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
