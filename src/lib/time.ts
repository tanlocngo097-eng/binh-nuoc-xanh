import { APP_CONFIG } from '../config';
import type { AppSettings, SessionType } from '../types';

export const VIETNAM_TIMEZONE = APP_CONFIG.TIMEZONE;

export interface VietnamClock {
  workDate: string; // YYYY-MM-DD (UTC+7)
  timeText: string; // HH:MM:SS
  shortTime: string; // HH:MM
  minutesOfDay: number;
  displayDate: string; // DD/MM/YYYY
  weekday: number; // 0=CN, 1=T2..6=T7
  weekdayLabel: string; // Chủ nhật, Thứ 2..Thứ 7
  isContestDay: boolean; // T2–T7 = true, CN = false
}

const WEEKDAY_LABELS = [
  'Chủ nhật',
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7',
];

export const CONTEST_DAY_SHORT_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;

export function getVietnamWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return 0;
  // Use UTC noon to avoid any DST/timezone boundary shifts
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

export function isContestWorkDate(dateStr: string): boolean {
  const wd = getVietnamWeekday(dateStr);
  return APP_CONFIG.CONTEST_WEEKDAYS.includes(wd);
}

export function addDaysToDateStr(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/**
 * Trả về ngày Thứ 2 (YYYY-MM-DD) của tuần chứa `dateStr` theo lịch Việt Nam.
 */
export function getWeekStartMonday(dateStr: string): string {
  const wd = getVietnamWeekday(dateStr); // 0=CN, 1=T2..6=T7
  const diffToMonday = wd === 0 ? -6 : 1 - wd;
  return addDaysToDateStr(dateStr, diffToMonday);
}

/**
 * Trả về mảng 6 ngày thi đua từ Thứ 2 đến Thứ 7 của tuần bắt đầu bằng `weekStartMonday`.
 */
export function getWeekDatesMonToSat(weekStartMonday: string): Array<{
  date: string;
  shortLabel: string;
  dayMonth: string;
}> {
  return CONTEST_DAY_SHORT_LABELS.map((shortLabel, idx) => {
    const date = addDaysToDateStr(weekStartMonday, idx);
    return {
      date,
      shortLabel,
      dayMonth: formatShortDateVN(date),
    };
  });
}

export function formatShortDateVN(dateStr: string): string {
  const parts = dateStr.split('-');
  if (parts.length !== 3) return dateStr;
  return `${parts[2]}/${parts[1]}`;
}

export function getWeekRangeLabel(weekStartMonday: string): string {
  const sat = addDaysToDateStr(weekStartMonday, 5);
  const [y, m, d] = sat.split('-');
  return `${formatShortDateVN(weekStartMonday)} – ${d}/${m}/${y}`;
}

export function getVietnamClock(now: Date = new Date()): VietnamClock {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: VIETNAM_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(now);
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';

  const year = pick('year');
  const month = pick('month');
  const day = pick('day');
  let hour = pick('hour');
  if (hour === '24') hour = '00';
  const minute = pick('minute');
  const second = pick('second');

  const hNum = parseInt(hour, 10);
  const mNum = parseInt(minute, 10);
  const workDate = `${year}-${month}-${day}`;
  const weekday = getVietnamWeekday(workDate);

  return {
    workDate,
    timeText: `${hour}:${minute}:${second}`,
    shortTime: `${hour}:${minute}`,
    minutesOfDay: hNum * 60 + mNum,
    displayDate: `${day}/${month}/${year}`,
    weekday,
    weekdayLabel: WEEKDAY_LABELS[weekday] ?? '',
    isContestDay: APP_CONFIG.CONTEST_WEEKDAYS.includes(weekday),
  };
}

export function parseTimeToMinutes(hhmm: string): number {
  const cleaned = hhmm.trim().slice(0, 5);
  const [hStr, mStr] = cleaned.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1;
  return h * 60 + m;
}

export const GRADE_SHIFTS_STORAGE_KEY = 'eco-bottle-grade-shifts-v1';

export type GradeShiftMap = Record<string, SessionType>;

export function normalizeClassCode(rawName: string): string {
  return rawName.trim().toUpperCase().replace(/\s+/g, '');
}

/**
 * Lấy mã khối từ đầu tên lớp (ví dụ: "10A1" -> "10", "11B2" -> "11", "12C1" -> "12", "9A1" -> "9").
 */
export function extractGradePrefix(className: string): string {
  const normalized = normalizeClassCode(className);
  const digitMatch = normalized.match(/^(\d+)/);
  if (digitMatch) return digitMatch[1];
  return normalized.slice(0, 2);
}

export function getDefaultSessionForGrade(grade: string): SessionType {
  const cleaned = grade.trim().toUpperCase();
  if (APP_CONFIG.GRADE_SHIFT_MAP.morning.includes(cleaned)) return 'morning';
  if (APP_CONFIG.GRADE_SHIFT_MAP.afternoon.includes(cleaned)) return 'afternoon';
  return APP_CONFIG.GRADE_SHIFT_MAP.defaultSession;
}

export function getDefaultGradeShiftMap(): GradeShiftMap {
  return {
    '10': 'afternoon',
    '11': 'morning',
    '12': 'morning',
  };
}

export function loadGradeShiftMap(): GradeShiftMap {
  const base = getDefaultGradeShiftMap();
  if (typeof window === 'undefined') return base;
  try {
    const raw = localStorage.getItem(GRADE_SHIFTS_STORAGE_KEY);
    if (!raw) return base;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return base;
    const merged: GradeShiftMap = { ...base };
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'morning' || v === 'afternoon') {
        merged[k.trim().toUpperCase()] = v;
      }
    }
    return merged;
  } catch {
    return base;
  }
}

export function saveGradeShiftMap(map: GradeShiftMap): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(GRADE_SHIFTS_STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new Event('eco-grade-shifts-updated'));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Xác định ca hợp lệ cho lớp:
 * Ưu tiên cấu hình phân ca theo khối do Quản lý chọn;
 * Mặc định: khối 11 & 12 -> ca sáng; các khối còn lại -> ca chiều.
 */
export function getAllowedSessionForClass(
  className: string,
  customMap?: GradeShiftMap
): SessionType {
  const grade = extractGradePrefix(className);
  const map = customMap ?? loadGradeShiftMap();
  if (grade && (map[grade] === 'morning' || map[grade] === 'afternoon')) {
    return map[grade];
  }
  return getDefaultSessionForGrade(grade);
}

/**
 * Trả về danh sách các khối lớp đang có (luôn gồm 10, 11, 12 và sắp xếp tăng dần).
 */
export function getAvailableGrades(classNames: string[]): string[] {
  const set = new Set<string>(['10', '11', '12']);
  for (const name of classNames) {
    const g = extractGradePrefix(name);
    if (g) set.add(g);
  }
  return Array.from(set).sort((a, b) => {
    const na = Number(a);
    const nb = Number(b);
    if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
    return a.localeCompare(b, 'vi');
  });
}

export interface SessionWindowState {
  activeSession: SessionType | null;
  activeRangeLabel: string | null;
  statusMessage: string;
  nextWindowLabel: string;
}

export function evaluateSessionWindow(
  clock: VietnamClock,
  settings: AppSettings
): SessionWindowState {
  const mStart = parseTimeToMinutes(settings.morning_start);
  const mEnd = parseTimeToMinutes(settings.morning_end);
  const aStart = parseTimeToMinutes(settings.afternoon_start);
  const aEnd = parseTimeToMinutes(settings.afternoon_end);

  const nowMin = clock.minutesOfDay;
  const mLabel = `${settings.morning_start.slice(0, 5)}–${settings.morning_end.slice(0, 5)}`;
  const aLabel = `${settings.afternoon_start.slice(0, 5)}–${settings.afternoon_end.slice(0, 5)}`;

  if (mStart >= 0 && mEnd >= 0 && nowMin >= mStart && nowMin <= mEnd) {
    const remaining = mEnd - nowMin;
    return {
      activeSession: 'morning',
      activeRangeLabel: mLabel,
      statusMessage: `Ca sáng đang mở (${mLabel}) · Còn ${remaining} phút`,
      nextWindowLabel: `Ca chiều mở lúc ${settings.afternoon_start.slice(0, 5)} (${aLabel})`,
    };
  }

  if (aStart >= 0 && aEnd >= 0 && nowMin >= aStart && nowMin <= aEnd) {
    const remaining = aEnd - nowMin;
    return {
      activeSession: 'afternoon',
      activeRangeLabel: aLabel,
      statusMessage: `Ca chiều đang mở (${aLabel}) · Còn ${remaining} phút`,
      nextWindowLabel: `Ca sáng mai mở lúc ${settings.morning_start.slice(0, 5)} (${mLabel})`,
    };
  }

  if (mStart >= 0 && nowMin < mStart) {
    return {
      activeSession: null,
      activeRangeLabel: null,
      statusMessage: 'Ngoài giờ ghi nhận',
      nextWindowLabel: `Ca sáng mở lúc ${settings.morning_start.slice(0, 5)} (${mLabel})`,
    };
  }

  if (aStart >= 0 && nowMin < aStart) {
    return {
      activeSession: null,
      activeRangeLabel: null,
      statusMessage: 'Ngoài giờ ghi nhận',
      nextWindowLabel: `Ca chiều mở lúc ${settings.afternoon_start.slice(0, 5)} (${aLabel})`,
    };
  }

  return {
    activeSession: null,
    activeRangeLabel: null,
    statusMessage: 'Đã hết giờ ghi nhận hôm nay',
    nextWindowLabel: `Ca sáng ngày mai mở lúc ${settings.morning_start.slice(0, 5)} (${mLabel})`,
  };
}

export interface ClassShiftEvaluation {
  normalizedCode: string;
  activeSession: SessionType | null;
  allowedSession: SessionType | null;
  allowedRangeLabel: string | null;
  isAllowedNow: boolean;
  isSunday: boolean;
  reason: string | null;
}

export function evaluateClassShift(
  className: string,
  clock: VietnamClock,
  settings: AppSettings,
  customMap?: GradeShiftMap
): ClassShiftEvaluation {
  const normalizedCode = normalizeClassCode(className);
  const windowState = evaluateSessionWindow(clock, settings);
  const allowedSession = normalizedCode ? getAllowedSessionForClass(className, customMap) : null;
  const mLabel = `${settings.morning_start.slice(0, 5)}–${settings.morning_end.slice(0, 5)}`;
  const aLabel = `${settings.afternoon_start.slice(0, 5)}–${settings.afternoon_end.slice(0, 5)}`;
  const allowedRangeLabel =
    allowedSession === 'morning'
      ? mLabel
      : allowedSession === 'afternoon'
      ? aLabel
      : null;

  const isSunday = !clock.isContestDay;

  if (!normalizedCode) {
    return {
      normalizedCode: '',
      activeSession: windowState.activeSession,
      allowedSession: null,
      allowedRangeLabel: null,
      isAllowedNow: false,
      isSunday,
      reason: 'Vui lòng chọn lớp trước khi quét.',
    };
  }

  if (isSunday) {
    return {
      normalizedCode,
      activeSession: windowState.activeSession,
      allowedSession,
      allowedRangeLabel,
      isAllowedNow: false,
      isSunday: true,
      reason: 'Hôm nay là Chủ nhật — hệ thống chỉ tính điểm thi đua từ Thứ 2 đến Thứ 7.',
    };
  }

  if (allowedSession === 'morning' && windowState.activeSession !== 'morning') {
    return {
      normalizedCode,
      activeSession: windowState.activeSession,
      allowedSession,
      allowedRangeLabel,
      isAllowedNow: false,
      isSunday: false,
      reason: `Lớp ${normalizedCode} chỉ được quét vào ca sáng (${mLabel}).`,
    };
  }

  if (allowedSession === 'afternoon' && windowState.activeSession !== 'afternoon') {
    return {
      normalizedCode,
      activeSession: windowState.activeSession,
      allowedSession,
      allowedRangeLabel,
      isAllowedNow: false,
      isSunday: false,
      reason: `Lớp ${normalizedCode} chỉ được quét vào ca chiều (${aLabel}).`,
    };
  }

  if (!windowState.activeSession) {
    return {
      normalizedCode,
      activeSession: null,
      allowedSession,
      allowedRangeLabel,
      isAllowedNow: false,
      isSunday: false,
      reason: `${windowState.statusMessage}. ${windowState.nextWindowLabel}.`,
    };
  }

  return {
    normalizedCode,
    activeSession: windowState.activeSession,
    allowedSession,
    allowedRangeLabel,
    isAllowedNow: true,
    isSunday: false,
    reason: null,
  };
}

export function formatSessionLabel(session: SessionType): string {
  return session === 'morning' ? 'Ca sáng' : 'Ca chiều';
}

export function formatTimestampVietnam(iso: string): string {
  try {
    return new Intl.DateTimeFormat('vi-VN', {
      timeZone: VIETNAM_TIMEZONE,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      day: '2-digit',
      month: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function normalizeTimeInput(raw: string, fallback: string): string {
  const match = raw.trim().match(/^(\d{2}):(\d{2})/);
  if (!match) return fallback;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return fallback;
  return `${match[1]}:${match[2]}`;
}
