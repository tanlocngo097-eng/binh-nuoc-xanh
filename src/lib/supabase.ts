import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppSettings } from '../types';

function stripSurroundingQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

const rawEnvUrl = stripSurroundingQuotes(String(import.meta.env.VITE_SUPABASE_URL ?? ''));
const rawAnonKey = stripSurroundingQuotes(String(import.meta.env.VITE_SUPABASE_ANON_KEY ?? ''));

function isPlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    !value ||
    lower.includes('your_project_ref') ||
    lower.includes('your_supabase_') ||
    lower.includes('my_supabase_') ||
    lower === 'undefined' ||
    lower === 'null'
  );
}

interface NormalizedUrlInfo {
  normalizedUrl: string | null;
  host: string | null;
  strippedPath: string | null;
  error: string | null;
}

function normalizeSupabaseUrl(input: string): NormalizedUrlInfo {
  if (!input || isPlaceholder(input)) {
    return {
      normalizedUrl: null,
      host: null,
      strippedPath: null,
      error: 'Thiếu biến môi trường VITE_SUPABASE_URL.',
    };
  }

  const lower = input.toLowerCase();
  if (lower.startsWith('postgres://') || lower.startsWith('postgresql://')) {
    return {
      normalizedUrl: null,
      host: null,
      strippedPath: null,
      error:
        'VITE_SUPABASE_URL đang là chuỗi kết nối PostgreSQL (postgresql://...). Hãy thay bằng Project URL dạng https://xxxx.supabase.co.',
    };
  }

  try {
    const parsed = new URL(input);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return {
        normalizedUrl: null,
        host: null,
        strippedPath: null,
        error: 'VITE_SUPABASE_URL phải bắt đầu bằng https:// hoặc http://.',
      };
    }

    const rawPath = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : null;
    const strippedPath = rawPath || parsed.search || parsed.hash ? `${parsed.pathname}${parsed.search}${parsed.hash}` : null;

    // Always use only the clean origin so PostgREST never gets /rest/v1/rest/v1/...
    return {
      normalizedUrl: parsed.origin,
      host: parsed.host,
      strippedPath,
      error: null,
    };
  } catch {
    return {
      normalizedUrl: null,
      host: null,
      strippedPath: null,
      error: 'VITE_SUPABASE_URL không phải đường dẫn URL hợp lệ (cần dạng https://xxxx.supabase.co).',
    };
  }
}

function detectServiceRoleKey(key: string): boolean {
  if (!key) return false;
  if (key.startsWith('sb_secret_')) return true;
  const parts = key.split('.');
  if (parts.length === 3) {
    try {
      const payloadJson = atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'));
      const payload = JSON.parse(payloadJson) as { role?: string };
      return payload.role === 'service_role';
    } catch {
      return false;
    }
  }
  return false;
}

const urlInfo = normalizeSupabaseUrl(rawEnvUrl);

export const supabaseUrlOrigin = urlInfo.normalizedUrl;
export const supabaseUrlHost = urlInfo.host;
export const supabaseUrlStrippedPath = urlInfo.strippedPath;
export const isServiceRoleKeyDetected = detectServiceRoleKey(rawAnonKey);

export const missingConfigReasons: string[] = [];
if (urlInfo.error) {
  missingConfigReasons.push(urlInfo.error);
}

if (!rawAnonKey || isPlaceholder(rawAnonKey)) {
  missingConfigReasons.push('Thiếu biến môi trường VITE_SUPABASE_ANON_KEY.');
} else if (isServiceRoleKeyDetected) {
  missingConfigReasons.push(
    'Phát hiện bạn đang dán nhầm service_role / secret key! Hãy đổi sang Publishable / Anon key ngay.'
  );
}

export const isSupabaseConfigured = missingConfigReasons.length === 0;

export const supabaseKeyPreview = (() => {
  if (!rawAnonKey || isPlaceholder(rawAnonKey)) return null;
  if (rawAnonKey.length <= 16) return '••••••••';
  return `${rawAnonKey.slice(0, 10)}…${rawAnonKey.slice(-6)}`;
})();

const noStoreFetch: typeof fetch = (input, init) => {
  const headers = new Headers(init?.headers);
  if (!headers.has('Cache-Control')) {
    headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
  if (!headers.has('Pragma')) {
    headers.set('Pragma', 'no-cache');
  }
  return fetch(input, {
    ...init,
    cache: 'no-store',
    headers,
  });
};

export const supabase: SupabaseClient | null =
  isSupabaseConfigured && urlInfo.normalizedUrl
    ? createClient(urlInfo.normalizedUrl, rawAnonKey, {
        db: {
          schema: 'public',
        },
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
        global: {
          fetch: noStoreFetch,
        },
      })
    : null;

const PUBLIC_SETTINGS_COLUMNS =
  'id,morning_start,morning_end,afternoon_start,afternoon_end,points_per_cup,dup_threshold';
const ADMIN_SETTINGS_COLUMNS = `${PUBLIC_SETTINGS_COLUMNS},admin_pin`;

export interface PostgrestErrorLike {
  code?: string;
  message?: string;
  details?: string | null;
  hint?: string | null;
}

export function formatSupabaseError(error: PostgrestErrorLike, tableName: string): string {
  const code = error.code ? `[${error.code}] ` : '';
  const msg = error.message || 'Lỗi không xác định từ Supabase.';
  const lower = msg.toLowerCase();

  if (error.code === 'PGRST125' || lower.includes('invalid path specified')) {
    const pathNote = supabaseUrlStrippedPath
      ? ` (Đã tự cắt hậu tố "${supabaseUrlStrippedPath}" khỏi VITE_SUPABASE_URL; hãy kiểm tra lại giá trị gốc.)`
      : '';
    return `${code}${msg}${pathNote} Gợi ý: vào Supabase SQL Editor chạy lệnh: NOTIFY pgrst, 'reload schema'; và đảm bảo VITE_SUPABASE_URL chỉ là https://<project-ref>.supabase.co (không thêm /rest/v1).`;
  }

  if (error.code === 'PGRST205' || lower.includes('could not find the table')) {
    return `${code}Không tìm thấy bảng public.${tableName} trong schema cache. Chạy NOTIFY pgrst, 'reload schema'; trong SQL Editor.`;
  }

  const hint = error.hint ? ` (${error.hint})` : '';
  return `${code}${msg}${hint}`;
}

export async function fetchAppSettings(options?: {
  includePin?: boolean;
}): Promise<{ data: Partial<AppSettings> | null; error: string | null }> {
  if (!supabase) {
    return { data: null, error: missingConfigReasons.join(' ') || 'Chưa cấu hình Supabase.' };
  }

  const columns = options?.includePin ? ADMIN_SETTINGS_COLUMNS : PUBLIC_SETTINGS_COLUMNS;

  // Use .limit(1) instead of .maybeSingle() to avoid strict single-object Accept header issues
  // and keep select columns compact with no whitespace.
  const { data, error } = await supabase
    .from('app_settings')
    .select(columns)
    .eq('id', 1)
    .limit(1);

  if (error) {
    return { data: null, error: formatSupabaseError(error, 'app_settings') };
  }

  const rows = Array.isArray(data) ? (data as unknown as Partial<AppSettings>[]) : [];
  return { data: rows.length > 0 ? rows[0] : null, error: null };
}

export interface ConnectionCheckItem {
  name: string;
  ok: boolean;
  detail: string;
}

export async function testSupabaseConnection(): Promise<ConnectionCheckItem[]> {
  if (!supabase) {
    return [
      {
        name: 'Biến môi trường (.env.local / GitHub Secrets)',
        ok: false,
        detail: missingConfigReasons.join(' '),
      },
    ];
  }

  const results: ConnectionCheckItem[] = [];

  if (supabaseUrlStrippedPath) {
    results.push({
      name: 'Chuẩn hóa VITE_SUPABASE_URL',
      ok: true,
      detail: `Đã tự loại bỏ phần dư "${supabaseUrlStrippedPath}" và dùng gốc ${supabaseUrlOrigin}. Nên sửa lại biến môi trường cho gọn.`,
    });
  }

  const settingsRes = await fetchAppSettings({ includePin: false });
  if (settingsRes.error) {
    results.push({
      name: 'Bảng app_settings',
      ok: false,
      detail: `Lỗi: ${settingsRes.error}`,
    });
  } else if (!settingsRes.data) {
    results.push({
      name: 'Bảng app_settings',
      ok: false,
      detail: 'Bảng tồn tại nhưng chưa có dòng id=1. Hãy chạy lại đoạn SQL khởi tạo.',
    });
  } else {
    results.push({
      name: 'Bảng app_settings',
      ok: true,
      detail: `Đã đọc cấu hình (Sáng ${settingsRes.data.morning_start}–${settingsRes.data.morning_end}, Chiều ${settingsRes.data.afternoon_start}–${settingsRes.data.afternoon_end}).`,
    });
  }

  // Use GET with limit(1) instead of HEAD so PostgREST returns full JSON error bodies if something fails
  const classesRes = await supabase.from('classes').select('id', { count: 'exact' }).limit(1);
  if (classesRes.error) {
    results.push({
      name: 'Bảng classes',
      ok: false,
      detail: `Lỗi: ${formatSupabaseError(classesRes.error, 'classes')}`,
    });
  } else {
    results.push({
      name: 'Bảng classes',
      ok: true,
      detail: `Kết nối tốt (${classesRes.count ?? 0} lớp hiện có).`,
    });
  }

  const submissionsRes = await supabase.from('submissions').select('id', { count: 'exact' }).limit(1);
  if (submissionsRes.error) {
    results.push({
      name: 'Bảng submissions',
      ok: false,
      detail: `Lỗi: ${formatSupabaseError(submissionsRes.error, 'submissions')}`,
    });
  } else {
    results.push({
      name: 'Bảng submissions',
      ok: true,
      detail: `Kết nối tốt (${submissionsRes.count ?? 0} lượt đã ghi nhận).`,
    });
  }

  return results;
}

export const GRADE_SHIFT_CONFIG_MARKER = 'config-grade-shifts-v1';

export interface RemoteGradeShiftResult {
  shifts: Record<string, 'morning' | 'afternoon'>;
  updatedAt: string | null;
  configVersion: number;
  source: 'app_settings' | 'submissions_fallback' | 'default';
  error: string | null;
}

function parseConfigVersion(rawVersion: unknown, updatedAt: string | null): number {
  if (typeof rawVersion === 'number' && Number.isFinite(rawVersion) && rawVersion > 0) {
    return Math.floor(rawVersion);
  }
  if (typeof rawVersion === 'string') {
    const asNum = Number(rawVersion);
    if (Number.isFinite(asNum) && asNum > 0) return Math.floor(asNum);
  }
  if (updatedAt) {
    const ts = Date.parse(updatedAt);
    if (Number.isFinite(ts) && ts > 0) return ts;
  }
  return 0;
}

function sanitizeShiftMap(raw: unknown): Record<string, 'morning' | 'afternoon'> {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const source =
    obj.shifts && typeof obj.shifts === 'object'
      ? (obj.shifts as Record<string, unknown>)
      : obj;
  const cleaned: Record<string, 'morning' | 'afternoon'> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === 'morning' || v === 'afternoon') {
      const key = k.trim().toUpperCase();
      if (key) cleaned[key] = v;
    }
  }
  return cleaned;
}

function isMissingColumnError(err: PostgrestErrorLike | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code ?? '');
  const msg = String(err.message ?? '').toLowerCase();
  return (
    code === '42703' ||
    code === 'PGRST204' ||
    msg.includes('grade_shifts') ||
    msg.includes('does not exist')
  );
}

/**
 * Tải cấu hình phân ca sáng/chiều theo khối lớp trực tiếp từ Supabase (`cache: 'no-store'`).
 * Trả kèm `configVersion` & `updatedAt` để điện thoại phát hiện bản mới hơn ngay lập tức.
 * Ưu tiên cột `app_settings.grade_shifts`; nếu database chưa thêm cột này, tự fallback sang bản ghi
 * đánh dấu ẩn (`status='rejected'`, `algorithm='config-grade-shifts-v1'`) trong bảng `submissions`.
 */
export async function fetchRemoteGradeShifts(
  fallbackDefaults: Record<string, 'morning' | 'afternoon'>
): Promise<RemoteGradeShiftResult> {
  if (!supabase) {
    return {
      shifts: { ...fallbackDefaults },
      updatedAt: null,
      configVersion: 0,
      source: 'default',
      error: 'Chưa cấu hình Supabase.',
    };
  }

  // 1) Preferred: app_settings.grade_shifts JSONB column
  const settingsRes = await supabase
    .from('app_settings')
    .select('grade_shifts')
    .eq('id', 1)
    .limit(1);

  if (!settingsRes.error) {
    const row = Array.isArray(settingsRes.data) && settingsRes.data.length > 0
      ? (settingsRes.data[0] as { grade_shifts?: unknown })
      : null;
    const raw = row?.grade_shifts;
    if (raw && typeof raw === 'object') {
      const parsed = sanitizeShiftMap(raw);
      const meta = raw as { updated_at?: unknown; config_version?: unknown };
      const updatedAt = typeof meta.updated_at === 'string' ? meta.updated_at : null;
      const configVersion = parseConfigVersion(meta.config_version, updatedAt);
      if (Object.keys(parsed).length > 0) {
        return {
          shifts: { ...fallbackDefaults, ...parsed },
          updatedAt,
          configVersion,
          source: 'app_settings',
          error: null,
        };
      }
      return {
        shifts: { ...fallbackDefaults },
        updatedAt,
        configVersion,
        source: 'app_settings',
        error: null,
      };
    }
    return {
      shifts: { ...fallbackDefaults },
      updatedAt: null,
      configVersion: 0,
      source: 'app_settings',
      error: null,
    };
  }

  if (!isMissingColumnError(settingsRes.error)) {
    return {
      shifts: { ...fallbackDefaults },
      updatedAt: null,
      configVersion: 0,
      source: 'default',
      error: formatSupabaseError(settingsRes.error, 'app_settings'),
    };
  }

  // 2) Zero-migration fallback on existing 3-table schema: latest config marker in submissions
  const fallbackRes = await supabase
    .from('submissions')
    .select('id,features,created_at')
    .eq('status', 'rejected')
    .contains('features', { algorithm: GRADE_SHIFT_CONFIG_MARKER })
    .order('created_at', { ascending: false })
    .limit(1);

  if (fallbackRes.error) {
    return {
      shifts: { ...fallbackDefaults },
      updatedAt: null,
      configVersion: 0,
      source: 'default',
      error: formatSupabaseError(fallbackRes.error, 'submissions'),
    };
  }

  const markerRow = Array.isArray(fallbackRes.data) && fallbackRes.data.length > 0
    ? (fallbackRes.data[0] as { features?: unknown; created_at?: string })
    : null;
  if (markerRow?.features && typeof markerRow.features === 'object') {
    const feat = markerRow.features as {
      shifts?: unknown;
      updated_at?: unknown;
      config_version?: unknown;
    };
    const parsed = sanitizeShiftMap(feat.shifts);
    const updatedAt =
      typeof feat.updated_at === 'string' ? feat.updated_at : markerRow.created_at ?? null;
    const configVersion = parseConfigVersion(feat.config_version, updatedAt);
    if (Object.keys(parsed).length > 0) {
      return {
        shifts: { ...fallbackDefaults, ...parsed },
        updatedAt,
        configVersion,
        source: 'submissions_fallback',
        error: null,
      };
    }
    return {
      shifts: { ...fallbackDefaults },
      updatedAt,
      configVersion,
      source: 'submissions_fallback',
      error: null,
    };
  }

  return {
    shifts: { ...fallbackDefaults },
    updatedAt: null,
    configVersion: 0,
    source: 'submissions_fallback',
    error: null,
  };
}

/**
 * Lưu cấu hình phân ca từng khối kèm `updated_at` và `config_version` tăng dần lên Supabase
 * để điện thoại và máy tính khác phát hiện & áp dụng ngay bản mới nhất.
 */
export async function saveRemoteGradeShifts(
  shifts: Record<string, 'morning' | 'afternoon'>,
  preferredClassId?: string,
  previousVersion = 0
): Promise<{
  ok: boolean;
  updatedAt: string;
  configVersion: number;
  source: 'app_settings' | 'submissions_fallback';
  error: string | null;
}> {
  const nowMs = Date.now();
  const updatedAt = new Date(nowMs).toISOString();
  const configVersion = Math.max(nowMs, Math.floor(previousVersion || 0) + 1);

  if (!supabase) {
    return {
      ok: false,
      updatedAt,
      configVersion,
      source: 'app_settings',
      error: 'Chưa cấu hình Supabase.',
    };
  }

  const payload = {
    shifts,
    updated_at: updatedAt,
    config_version: configVersion,
  };

  // 1) Try updating dedicated app_settings.grade_shifts column first
  const updateRes = await supabase
    .from('app_settings')
    .update({ grade_shifts: payload })
    .eq('id', 1);

  if (!updateRes.error) {
    return { ok: true, updatedAt, configVersion, source: 'app_settings', error: null };
  }

  if (!isMissingColumnError(updateRes.error)) {
    return {
      ok: false,
      updatedAt,
      configVersion,
      source: 'app_settings',
      error: formatSupabaseError(updateRes.error, 'app_settings'),
    };
  }

  // 2) Zero-migration fallback on existing 3-table schema: store single hidden marker row in submissions
  let classId = preferredClassId ?? '';
  if (!classId) {
    const clsRes = await supabase.from('classes').select('id').limit(1);
    const firstRow = Array.isArray(clsRes.data) && clsRes.data.length > 0
      ? (clsRes.data[0] as { id?: string })
      : null;
    classId = firstRow?.id ?? '';
  }

  if (!classId) {
    return {
      ok: false,
      updatedAt,
      configVersion,
      source: 'submissions_fallback',
      error: 'Hãy thêm ít nhất 1 lớp học trước khi lưu phân ca lên Supabase.',
    };
  }

  // Find old marker rows to keep table spotless (strictly 1 latest marker row)
  const oldRes = await supabase
    .from('submissions')
    .select('id')
    .eq('status', 'rejected')
    .contains('features', { algorithm: GRADE_SHIFT_CONFIG_MARKER })
    .limit(10);
  const oldIds = Array.isArray(oldRes.data)
    ? oldRes.data.map((r) => String((r as { id: string }).id))
    : [];

  const insertRes = await supabase.from('submissions').insert({
    class_id: classId,
    work_date: '2000-01-01',
    session: 'morning',
    status: 'rejected',
    is_duplicate_flag: false,
    is_over_quota_flag: false,
    features: {
      algorithm: GRADE_SHIFT_CONFIG_MARKER,
      shifts,
      updated_at: updatedAt,
      config_version: configVersion,
      updated_by: 'admin-web',
    },
  });

  if (insertRes.error) {
    return {
      ok: false,
      updatedAt,
      configVersion,
      source: 'submissions_fallback',
      error: formatSupabaseError(insertRes.error, 'submissions'),
    };
  }

  if (oldIds.length > 0) {
    await supabase.from('submissions').delete().in('id', oldIds);
  }

  return { ok: true, updatedAt, configVersion, source: 'submissions_fallback', error: null };
}
