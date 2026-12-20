import type { AppSettings, SessionType } from '../types';

export const VIETNAM_TIMEZONE = 'Asia/Ho_Chi_Minh';

export interface VietnamClock {
  workDate: string; // YYYY-MM-DD
  timeText: string; // HH:MM:SS
  shortTime: string; // HH:MM
  minutesOfDay: number;
  displayDate: string; // DD/MM/YYYY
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

  return {
    workDate: `${year}-${month}-${day}`,
    timeText: `${hour}:${minute}:${second}`,
    shortTime: `${hour}:${minute}`,
    minutesOfDay: hNum * 60 + mNum,
    displayDate: `${day}/${month}/${year}`,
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
      statusMessage: `Đang mở ca sáng (${mLabel}) · Còn ${remaining} phút`,
      nextWindowLabel: `Ca chiều mở lúc ${settings.afternoon_start.slice(0, 5)}`,
    };
  }

  if (aStart >= 0 && aEnd >= 0 && nowMin >= aStart && nowMin <= aEnd) {
    const remaining = aEnd - nowMin;
    return {
      activeSession: 'afternoon',
      activeRangeLabel: aLabel,
      statusMessage: `Đang mở ca chiều (${aLabel}) · Còn ${remaining} phút`,
      nextWindowLabel: `Ca sáng mai mở lúc ${settings.morning_start.slice(0, 5)}`,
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
