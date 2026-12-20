export type AppMode = 'live' | 'demo';

export type SessionType = 'morning' | 'afternoon';

export type SubmissionStatus = 'pending' | 'approved' | 'rejected';

export type CaptureSource = 'camera_stream' | 'file_upload';

export type ObjectVerdict = 'valid_container' | 'empty_frame' | 'plain_plastic_cup';

export type ColorGroupKey =
  | 'green'
  | 'teal'
  | 'blue'
  | 'purple'
  | 'pink'
  | 'red'
  | 'orange'
  | 'yellow'
  | 'brown'
  | 'white'
  | 'gray'
  | 'black';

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

export interface ColorZoneInfo {
  key: ColorGroupKey;
  label: string;
  hex: string;
  coverage: number;
}

export interface BottleColorZones {
  top: ColorZoneInfo;
  middle: ColorZoneInfo;
  bottom: ColorZoneInfo;
}

export interface BottleFeatures {
  // Test vs official flag & capture source stored inside JSONB without altering SQL schema
  is_test?: boolean;
  capture_source?: CaptureSource;

  // Object acceptance filter result
  object_verdict?: ObjectVerdict;
  reject_reason?: string | null;
  confidence_note?: string | null;
  confidence_score?: number;
  auto_approved?: boolean;
  liveness_verified?: boolean;
  screen_suspected?: boolean;
  mask_area_ratio?: number;
  oval_area_ratio?: number;

  // Upgraded foreground-masked features
  bbox_ratio?: number;
  height_to_width?: number;
  top_width_ratio?: number;
  side_protrusion_score?: number;
  shape_tags?: string[];
  color_primary?: ColorGroupKey;
  color_primary_label?: string;
  color_primary_hex?: string;
  color_coverage?: number;
  color_saturation?: number;
  color_zones?: BottleColorZones;
  has_handle_hint?: boolean;
  is_cup_hint?: boolean;
  needs_manual_review?: boolean;
  review_reasons?: string[];
  detail_tags?: string[];
  dhash_64?: string;
  dhash_body?: string;
  mask_coverage?: number;

  // Backwards-compatible summary fields
  dhash: string;
  dominant_color: ColorGroupKey;
  dominant_color_label: string;
  dominant_color_hex: string;
  dominant_color_ratio: number;
  secondary_color: ColorGroupKey | null;
  secondary_color_label: string | null;
  secondary_color_hex: string | null;
  secondary_color_ratio: number;
  aspect_ratio: number;
  detail_density: number;
  sample_width: number;
  sample_height: number;
  extracted_at: string;
  algorithm: 'canvas-local-v1' | 'canvas-masked-v2';
}

export interface Submission {
  id: string;
  class_id: string;
  work_date: string;
  session: SessionType;
  features: BottleFeatures;
  is_duplicate_flag: boolean;
  is_over_quota_flag: boolean;
  status: SubmissionStatus;
  created_at: string;
}

export interface DuplicateCheckResult {
  isDuplicate: boolean;
  minHammingDistance: number | null;
  minBodyDistance: number | null;
  colorMatched: boolean;
  matchedSubmissionId: string | null;
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  id: 1,
  morning_start: '06:50',
  morning_end: '09:00',
  afternoon_start: '12:30',
  afternoon_end: '15:25',
  points_per_cup: 1,
  dup_threshold: 10,
  admin_pin: '1234',
};
