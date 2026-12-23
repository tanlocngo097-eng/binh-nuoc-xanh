/**
 * Cấu hình tập trung duy nhất cho toàn bộ trang web Bình Nước Xanh.
 * Có thể chỉnh URL mô hình AI, ngưỡng duyệt, khung vùng quét, giờ 2 ca và múi giờ tại đây.
 */
export const AI_CONFIDENCE_THRESHOLD = 0.9; // Tự duyệt khi CẢ 2 góc đạt >= 90%

export const APP_CONFIG = {
  // Mô hình AI Teachable Machine (2 nhãn: binh_ca_nhan, khong_hop_le)
  AI_MODEL_URL: 'https://teachablemachine.withgoogle.com/models/uhA_nLFzS/',
  AI_MODEL_VERSION: '2026-12-23T06:27:41.198Z', // tự động kiểm tra timestamp mới nhất từ metadata.json; giá trị này làm fallback
  AI_LOCAL_FALLBACK_URL: './model/',
  OFFICIAL_SHARE_URL: 'https://tanlocngo097-eng.github.io/binh-nuoc-xanh/#/',
  AI_VALID_LABEL: 'binh_ca_nhan',
  AI_INVALID_LABEL: 'khong_hop_le',
  AI_CONFIDENCE_THRESHOLD,
  AI_MIN_CONFIDENCE: AI_CONFIDENCE_THRESHOLD, // Đồng bộ với AI_CONFIDENCE_THRESHOLD = 0.90
  AI_MIN_MARGIN: 0.25, // Và chênh lệch (binh_ca_nhan - khong_hop_le) >= 25%
  AI_INPUT_SIZE: 224,
  AI_PREDICT_TIMEOUT_MS: 15000, // Timeout an toàn tránh khóa nút khi WebGL/GPU treo

  // Tỷ lệ Center Crop vùng trung tâm (0..1) — dùng chung cho đường viền camera & cắt ảnh trước khi đưa vào AI
  CENTER_CROP: {
    widthRatio: 0.65,
    heightRatio: 0.65,
  },

  // Múi giờ Việt Nam (UTC+7) & quy tắc tuần thi đua (Thứ 2 -> Thứ 7, loại trừ Chủ nhật)
  TIMEZONE: 'Asia/Ho_Chi_Minh',
  CONTEST_WEEKDAYS: [1, 2, 3, 4, 5, 6] as readonly number[], // 0=CN, 1=T2..6=T7

  // Quy tắc mặc định chia 2 ca theo khối lớp (chữ hoa, bỏ khoảng trắng):
  // Khối 11 & 12 -> ca sáng; các khối còn lại (khối 10, ...) -> ca chiều
  GRADE_SHIFT_MAP: {
    morning: ['11', '12'] as readonly string[],
    afternoon: ['10'] as readonly string[],
    defaultSession: 'afternoon' as 'morning' | 'afternoon',
  },

  // Khung giờ mặc định 2 ca (cũng có thể ghi đè trực tiếp trong trang Quản lý -> Cài đặt)
  DEFAULT_SCHEDULE: {
    morningStart: '06:00',
    morningEnd: '11:30',
    afternoonStart: '12:30',
    afternoonEnd: '18:00',
  },

  // Điểm mặc định cho mỗi lượt quét hợp lệ
  DEFAULT_POINTS_PER_CUP: 1,

  // Cấu hình Pha 1 (khung căn trung tâm nhẹ máy, không tách nền / không ép hình học cứng)
  SCAN_GUIDE: {
    // Luôn khớp trực tiếp với vùng Center Crop (65% x 65%)
    boxWidthRatio: 0.65,
    boxHeightRatio: 0.65,

    // Chu kỳ kiểm tra rất nhẹ (ánh sáng, độ nét, camera sống) — KHÔNG gọi AI
    alignCheckIntervalMs: 450,

    // Giới hạn ánh sáng cứng (0..255)
    minBrightness: 36,
    maxBrightness: 242,

    // Ngưỡng cảnh báo sớm "Ánh sáng yếu / chênh sáng" (không hạ ngưỡng AI 90%)
    warnLowBrightness: 68,
    warnHighBrightness: 215,
    warnHighContrastStd: 72,
    warnUnevenLumaDiff: 58,

    // Ngưỡng độ nét tối thiểu (chỉ cảnh báo nhẹ khi rất mờ)
    minSharpness: 5.0,

    // Ngưỡng tương phản tối thiểu để nhận biết khung hình không bị trống trơn
    minCenterContrast: 8,

    // Kiểm tra camera bị đứng hình
    minLiveFrameDelta: 0.25,
    frozenMaxTicks: 8,

    // Xác nhận 2 góc chụp rời (Mặt trước -> Xoay nhẹ -> Góc xoay)
    rotationMinDiff: 4,
    rotationMaxDiff: 56,
    cooldownSecondsLive: 5,
    cooldownSecondsTest: 2,
  },

  // Đặc trưng phụ local phục vụ chống trùng bình (KHÔNG xóa nền, KHÔNG can thiệp ảnh đưa vào AI)
  SECONDARY_CHECK: {
    enabled: false,
    minBodyToBaseRatio: 0.5,
    maxBodyToBaseRatio: 2.05,
    minBandCoverage: 0.06,
    maxCloseupCoverage: 0.93,
    minColorSpreadCloseup: 18,
    fgColorDistance: 24,
  },

  // Chống trùng bình trong cùng lớp / ca / ngày (UTC+7) bằng chữ ký màu 3 vùng dọc
  DUPLICATE_CHECK: {
    enabled: true,
    action: 'block' as 'block' | 'flag',
    similarityThreshold: 0.9,
    weights: {
      top: 0.25,
      middle: 0.5,
      bottom: 0.25,
    },
  },
} as const;

export type AiLabelKey =
  | typeof APP_CONFIG.AI_VALID_LABEL
  | typeof APP_CONFIG.AI_INVALID_LABEL;
