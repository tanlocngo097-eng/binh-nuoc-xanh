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
