import { APP_CONFIG, type AiLabelKey } from './config';

export type AppMode = 'live' | 'demo';

export type SessionType = 'morning' | 'afternoon';

export type SubmissionStatus = 'pending' | 'approved' | 'rejected';

export type CaptureSource = 'camera_stream' | 'file_upload';

export interface AppSettings {
  id: number;
  morning_start: string;
  morning_end: string;
  afternoon_start: string;
  afternoon_end: string;
  points_per_cup: number;
  dup_threshold: number;
  admin_pin: string;
}

export interface SchoolClass {
  id: string;
  name: string;
  max_students: number;
}

export interface AiClassScores {
  binh_ca_nhan: number;
  khong_hop_le: number;
}

export interface LabColor {
  L: number; // 0..100
  a: number; // -128..127
  b: number; // -128..127
}

export interface HsvColor {
  h: number; // 0..360
  s: number; // 0..1
  v: number; // 0..1
}

export interface ZoneColorVector {
  r: number; // 0..255 (đã cân bằng trắng nhẹ)
  g: number; // 0..255
  b: number; // 0..255
  h: number; // 0..360
  s: number; // 0..1
  l: number; // 0..1
  lab?: LabColor;
  hsv?: HsvColor;
  colorName?: string;
  colorConfidence?: number; // 0..1
  isDarkShadow?: boolean;
  coverage: number; // 0..1 tỷ lệ vật thể trong vùng
}

export interface ThreeZoneColorSignature {
  top: ZoneColorVector; // Trên / nắp
  middle: ZoneColorVector; // Giữa / thân
  bottom: ZoneColorVector; // Dưới / đáy
}

/**
 * Dữ liệu JSONB gọn nhẹ lưu trong cột `submissions.features` (giữ nguyên schema Supabase 3 bảng).
 * Tuyệt đối KHÔNG lưu ảnh gốc, chỉ lưu điểm dự đoán AI, chữ ký màu 3 vùng và tỷ lệ thân/đáy.
 */
export interface SubmissionMetadata {
  algorithm: 'tm-tfjs-v1';
  ai_label: AiLabelKey;
  ai_confidence: number; // 0..1 (trung bình 2 bước)
  ai_scores: AiClassScores;
  ai_margin?: number; // binh_ca_nhan - khong_hop_le
  crop_ratio?: number; // tỷ lệ center crop (mặc định 0.65)
  ai_front_scores?: AiClassScores;
  ai_rotate_scores?: AiClassScores;
  liveness_verified: boolean;
  secondary_check_passed?: boolean;
  body_base_ratio?: number;
  color_sig_3zone?: ThreeZoneColorSignature;
  dup_similarity?: number;
  is_test?: boolean;
  out_of_shift_sandbox?: boolean;
  capture_source?: CaptureSource;
  device_source?: 'Điện thoại' | 'Máy tính';
  points?: number;
  dhash?: string;
  dhash_front?: string;
  dhash_rotate?: string;
  model_source?: 'remote' | 'local';
  extracted_at: string;
}

export interface Submission {
  id: string;
  class_id: string;
  work_date: string;
  session: SessionType;
  features: SubmissionMetadata;
  is_duplicate_flag: boolean;
  is_over_quota_flag: boolean;
  status: SubmissionStatus;
  created_at: string;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  id: 1,
  morning_start: APP_CONFIG.DEFAULT_SCHEDULE.morningStart,
  morning_end: APP_CONFIG.DEFAULT_SCHEDULE.morningEnd,
  afternoon_start: APP_CONFIG.DEFAULT_SCHEDULE.afternoonStart,
  afternoon_end: APP_CONFIG.DEFAULT_SCHEDULE.afternoonEnd,
  points_per_cup: APP_CONFIG.DEFAULT_POINTS_PER_CUP,
  dup_threshold: 10,
  admin_pin: '1234',
};
