import { getVietnamClock } from './time';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type BottleFeatures,
  type ColorGroupKey,
  type SchoolClass,
  type SessionType,
  type Submission,
  type SubmissionStatus,
} from '../types';

const DEMO_SETTINGS_KEY = 'eco-bottle-demo-settings-v1';
const DEMO_CLASSES_KEY = 'eco-bottle-demo-classes-v1';
const DEMO_SUBMISSIONS_KEY = 'eco-bottle-demo-submissions-v1';

function safeId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function writeJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota errors
  }
}

function buildSeedClasses(): SchoolClass[] {
  return [
    { id: 'demo-6a1', name: '6A1', max_students: 40 },
    { id: 'demo-6a2', name: '6A2', max_students: 40 },
    { id: 'demo-7a1', name: '7A1', max_students: 42 },
    { id: 'demo-8a1', name: '8A1', max_students: 44 },
  ];
}

function buildSeedSubmissions(): Submission[] {
  const clock = getVietnamClock();
  const today = clock.workDate;
  const now = Date.now();

  const makeFeature = (opts: {
    dhash: string;
    bodyHash: string;
    color: ColorGroupKey;
    label: string;
    hex: string;
    coverage: number;
    bboxRatio: number;
    shapeTags: string[];
    detailTags: string[];
    zones: [
      { key: ColorGroupKey; label: string; hex: string },
      { key: ColorGroupKey; label: string; hex: string },
      { key: ColorGroupKey; label: string; hex: string }
    ];
    hasHandle?: boolean;
    isCup?: boolean;
    offsetMin: number;
  }): BottleFeatures => ({
    is_test: true,
    capture_source: opts.hasHandle ? 'file_upload' : 'camera_stream',
    object_verdict: 'valid_container',
    reject_reason: null,
    confidence_note: opts.hasHandle
      ? 'Phát hiện ca/bình có quai cầm hợp lệ.'
      : 'Phát hiện bình nước cá nhân hợp lệ.',
    confidence_score: 92,
    auto_approved: true,
    liveness_verified: !opts.hasHandle,
    screen_suspected: false,
    mask_area_ratio: 0.32,
    oval_area_ratio: 0.48,
    bbox_ratio: opts.bboxRatio,
    height_to_width: Number((1 / opts.bboxRatio).toFixed(2)),
    top_width_ratio: opts.isCup ? 0.96 : 0.72,
    side_protrusion_score: opts.hasHandle ? 0.34 : 0.04,
    shape_tags: opts.shapeTags,
    color_primary: opts.color,
    color_primary_label: opts.label,
    color_primary_hex: opts.hex,
    color_coverage: opts.coverage,
    color_saturation: opts.color === 'black' ? 0.08 : 0.54,
    color_zones: {
      top: { ...opts.zones[0], coverage: 0.78 },
      middle: { ...opts.zones[1], coverage: 0.84 },
      bottom: { ...opts.zones[2], coverage: 0.81 },
    },
    has_handle_hint: Boolean(opts.hasHandle),
    is_cup_hint: false,
    needs_manual_review: false,
    review_reasons: [],
    detail_tags: opts.detailTags,
    dhash_64: opts.dhash,
    dhash_body: opts.bodyHash,
    mask_coverage: 0.32,

    dhash: opts.dhash,
    dominant_color: opts.color,
    dominant_color_label: opts.label,
    dominant_color_hex: opts.hex,
    dominant_color_ratio: opts.coverage,
    secondary_color: 'white',
    secondary_color_label: 'Trắng',
    secondary_color_hex: '#f1f5f9',
    secondary_color_ratio: Number(Math.max(0.05, 1 - opts.coverage).toFixed(3)),
    aspect_ratio: opts.bboxRatio,
    detail_density: opts.detailTags.includes('Có logo/sticker') ? 0.19 : 0.05,
    sample_width: 144,
    sample_height: 192,
    extracted_at: new Date(now - opts.offsetMin * 60_000).toISOString(),
    algorithm: 'canvas-masked-v2',
  });

  return [
    {
      id: 'demo-sub-1',
      class_id: 'demo-6a1',
      work_date: today,
      session: 'morning',
      features: makeFeature({
        dhash: '60e0a0acaca0a080',
        bodyHash: '40404e564a404040',
        color: 'black',
        label: 'Đen',
        hex: '#18181b',
        coverage: 0.87,
        bboxRatio: 0.38,
        shapeTags: ['Cao', 'Thon', 'Cổ thon'],
        detailTags: ['Có logo/sticker'],
        zones: [
          { key: 'black', label: 'Đen', hex: '#18181b' },
          { key: 'black', label: 'Đen', hex: '#18181b' },
          { key: 'black', label: 'Đen', hex: '#18181b' },
        ],
        offsetMin: 35,
      }),
      is_duplicate_flag: false,
      is_over_quota_flag: false,
      status: 'approved',
      created_at: new Date(now - 35 * 60_000).toISOString(),
    },
    {
      id: 'demo-sub-2',
      class_id: 'demo-6a1',
      work_date: today,
      session: 'morning',
      features: makeFeature({
        dhash: '60e0a0acaca0a082',
        bodyHash: '40404e564a404042',
        color: 'black',
        label: 'Đen',
        hex: '#18181b',
        coverage: 0.85,
        bboxRatio: 0.39,
        shapeTags: ['Cao', 'Thon', 'Cổ thon'],
        detailTags: ['Có logo/sticker'],
        zones: [
          { key: 'black', label: 'Đen', hex: '#18181b' },
          { key: 'black', label: 'Đen', hex: '#18181b' },
          { key: 'black', label: 'Đen', hex: '#18181b' },
        ],
        offsetMin: 22,
      }),
      is_duplicate_flag: true,
      is_over_quota_flag: false,
      status: 'pending',
      created_at: new Date(now - 22 * 60_000).toISOString(),
    },
    {
      id: 'demo-sub-3',
      class_id: 'demo-7a1',
      work_date: today,
      session: 'morning',
      features: makeFeature({
        dhash: '1f3e7c78f0e0c080',
        bodyHash: '3173626470303010',
        color: 'blue',
        label: 'Xanh dương',
        hex: '#3b82f6',
        coverage: 0.79,
        bboxRatio: 0.76,
        shapeTags: ['Tròn/Bầu', 'Có quai cầm'],
        detailTags: ['Ít họa tiết'],
        zones: [
          { key: 'white', label: 'Trắng', hex: '#f1f5f9' },
          { key: 'blue', label: 'Xanh dương', hex: '#3b82f6' },
          { key: 'blue', label: 'Xanh dương', hex: '#3b82f6' },
        ],
        hasHandle: true,
        isCup: true,
        offsetMin: 15,
      }),
      is_duplicate_flag: false,
      is_over_quota_flag: false,
      status: 'pending',
      created_at: new Date(now - 15 * 60_000).toISOString(),
    },
  ];
}

function ensureInitialized(): void {
  if (!readJson<AppSettings>(DEMO_SETTINGS_KEY)) {
    writeJson(DEMO_SETTINGS_KEY, { ...DEFAULT_APP_SETTINGS });
  }
  if (!readJson<SchoolClass[]>(DEMO_CLASSES_KEY)) {
    writeJson(DEMO_CLASSES_KEY, buildSeedClasses());
  }
  if (!readJson<Submission[]>(DEMO_SUBMISSIONS_KEY)) {
    writeJson(DEMO_SUBMISSIONS_KEY, buildSeedSubmissions());
  }
}

export function resetDemoData(): void {
  writeJson(DEMO_SETTINGS_KEY, { ...DEFAULT_APP_SETTINGS });
  writeJson(DEMO_CLASSES_KEY, buildSeedClasses());
  writeJson(DEMO_SUBMISSIONS_KEY, buildSeedSubmissions());
}

export function clearDemoSubmissions(): void {
  writeJson(DEMO_SUBMISSIONS_KEY, []);
}

export function getDemoSettings(): AppSettings {
  ensureInitialized();
  const saved = readJson<Partial<AppSettings>>(DEMO_SETTINGS_KEY);
  return { ...DEFAULT_APP_SETTINGS, ...(saved ?? {}) };
}

export function saveDemoSettings(next: AppSettings): AppSettings {
  const payload: AppSettings = { ...next, id: 1 };
  writeJson(DEMO_SETTINGS_KEY, payload);
  return payload;
}

export function getDemoClasses(): SchoolClass[] {
  ensureInitialized();
  const list = readJson<SchoolClass[]>(DEMO_CLASSES_KEY) ?? [];
  return [...list].sort((a, b) => a.name.localeCompare(b.name, 'vi'));
}

export function addDemoClass(
  name: string,
  maxStudents: number
): { data: SchoolClass | null; error: string | null } {
  const list = getDemoClasses();
  if (list.some((c) => c.name.trim().toLowerCase() === name.trim().toLowerCase())) {
    return { data: null, error: `Lớp "${name}" đã tồn tại.` };
  }
  const created: SchoolClass = {
    id: safeId('demo-cls'),
    name: name.trim(),
    max_students: maxStudents,
  };
  writeJson(DEMO_CLASSES_KEY, [...list, created]);
  return { data: created, error: null };
}

export function updateDemoClass(
  id: string,
  name: string,
  maxStudents: number
): { error: string | null } {
  const list = getDemoClasses();
  if (list.some((c) => c.id !== id && c.name.trim().toLowerCase() === name.trim().toLowerCase())) {
    return { error: `Lớp "${name}" đã tồn tại.` };
  }
  const updated = list.map((c) =>
    c.id === id ? { ...c, name: name.trim(), max_students: maxStudents } : c
  );
  writeJson(DEMO_CLASSES_KEY, updated);
  return { error: null };
}

export function deleteDemoClass(id: string): void {
  const classes = getDemoClasses().filter((c) => c.id !== id);
  writeJson(DEMO_CLASSES_KEY, classes);
  const subs = getDemoSubmissions().filter((s) => s.class_id !== id);
  writeJson(DEMO_SUBMISSIONS_KEY, subs);
}

export function getDemoSubmissions(filters?: {
  classId?: string;
  workDate?: string;
  session?: 'all' | SessionType;
}): Submission[] {
  ensureInitialized();
  const all = readJson<Submission[]>(DEMO_SUBMISSIONS_KEY) ?? [];
  return all
    .filter((s) => {
      if (filters?.classId && s.class_id !== filters.classId) return false;
      if (filters?.workDate && s.work_date !== filters.workDate) return false;
      if (filters?.session && filters.session !== 'all' && s.session !== filters.session)
        return false;
      return true;
    })
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}

export function insertDemoSubmission(payload: {
  class_id: string;
  work_date: string;
  session: SessionType;
  features: BottleFeatures;
  is_duplicate_flag: boolean;
  is_over_quota_flag: boolean;
  status?: SubmissionStatus;
}): Submission {
  const all = getDemoSubmissions();
  const created: Submission = {
    id: safeId('demo-sub'),
    ...payload,
    features: { ...payload.features, is_test: true },
    status: payload.status ?? 'pending',
    created_at: new Date().toISOString(),
  };
  writeJson(DEMO_SUBMISSIONS_KEY, [created, ...all]);
  return created;
}

export function updateDemoSubmissionStatus(id: string, status: SubmissionStatus): void {
  const all = getDemoSubmissions();
  writeJson(
    DEMO_SUBMISSIONS_KEY,
    all.map((s) => (s.id === id ? { ...s, status } : s))
  );
}

export function bulkApproveDemoSubmissions(ids: string[]): void {
  const idSet = new Set(ids);
  const all = getDemoSubmissions();
  writeJson(
    DEMO_SUBMISSIONS_KEY,
    all.map((s) => (idSet.has(s.id) ? { ...s, status: 'approved' } : s))
  );
}

export function deleteDemoSubmission(id: string): void {
  const all = getDemoSubmissions();
  writeJson(
    DEMO_SUBMISSIONS_KEY,
    all.filter((s) => s.id !== id)
  );
}
