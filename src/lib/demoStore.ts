import { addDaysToDateStr, getVietnamClock, getWeekStartMonday } from './time';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type SchoolClass,
  type SessionType,
  type Submission,
  type SubmissionMetadata,
} from '../types';

const DEMO_SETTINGS_KEY = 'eco-bottle-demo-settings-v2';
const DEMO_CLASSES_KEY = 'eco-bottle-demo-classes-v2';
const DEMO_SUBMISSIONS_KEY = 'eco-bottle-demo-submissions-v2';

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
    { id: 'demo-10a1', name: '10A1', max_students: 42 },
    { id: 'demo-10a2', name: '10A2', max_students: 40 },
    { id: 'demo-11a1', name: '11A1', max_students: 44 },
    { id: 'demo-11a2', name: '11A2', max_students: 42 },
    { id: 'demo-12a1', name: '12A1', max_students: 40 },
  ];
}

function buildSeedSubmissions(): Submission[] {
  const today = getVietnamClock().workDate;
  const monday = getWeekStartMonday(today);
  const items: Submission[] = [];

  const seeds: Array<{
    classId: string;
    session: SessionType;
    dayOffset: number;
    count: number;
    conf: number;
  }> = [
    { classId: 'demo-11a1', session: 'morning', dayOffset: 0, count: 4, conf: 0.94 },
    { classId: 'demo-11a1', session: 'morning', dayOffset: 1, count: 3, conf: 0.91 },
    { classId: 'demo-11a1', session: 'morning', dayOffset: 2, count: 5, conf: 0.89 },
    { classId: 'demo-11a2', session: 'morning', dayOffset: 0, count: 2, conf: 0.86 },
    { classId: 'demo-11a2', session: 'morning', dayOffset: 2, count: 4, conf: 0.92 },
    { classId: 'demo-10a1', session: 'afternoon', dayOffset: 0, count: 3, conf: 0.88 },
    { classId: 'demo-10a1', session: 'afternoon', dayOffset: 1, count: 4, conf: 0.95 },
    { classId: 'demo-10a2', session: 'afternoon', dayOffset: 1, count: 2, conf: 0.83 },
    { classId: 'demo-12a1', session: 'morning', dayOffset: 0, count: 5, conf: 0.96 },
    { classId: 'demo-12a1', session: 'morning', dayOffset: 2, count: 3, conf: 0.9 },
  ];

  let idx = 1;
  for (const s of seeds) {
    const workDate = addDaysToDateStr(monday, s.dayOffset);
    for (let i = 0; i < s.count; i++) {
      const confidence = Math.max(0.74, Math.min(0.99, Number((s.conf - (i % 3) * 0.02).toFixed(3))));
      const features: SubmissionMetadata = {
        algorithm: 'tm-tfjs-v1',
        ai_label: 'binh_ca_nhan',
        ai_confidence: confidence,
        ai_scores: {
          binh_ca_nhan: confidence,
          khong_hop_le: Number((1 - confidence).toFixed(3)),
        },
        liveness_verified: true,
        is_test: true,
        capture_source: 'camera_stream',
        points: 1,
        model_source: 'remote',
        extracted_at: `${workDate}T${s.session === 'morning' ? '07:15' : '13:30'}:${String(
          (i * 7 + idx) % 59
        ).padStart(2, '0')}.000+07:00`,
      };
      items.push({
        id: `demo-sub-${idx++}`,
        class_id: s.classId,
        work_date: workDate,
        session: s.session,
        features,
        is_duplicate_flag: false,
        is_over_quota_flag: false,
        status: 'approved',
        created_at: new Date(`${workDate}T${s.session === 'morning' ? '07:15' : '13:30'}:00+07:00`).toISOString(),
      });
    }
  }

  return items.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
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
    name: name.trim().toUpperCase(),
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
    c.id === id ? { ...c, name: name.trim().toUpperCase(), max_students: maxStudents } : c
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
  startDate?: string;
  endDate?: string;
  workDate?: string;
  session?: 'all' | SessionType;
}): Submission[] {
  ensureInitialized();
  const all = readJson<Submission[]>(DEMO_SUBMISSIONS_KEY) ?? [];
  return all
    .filter((s) => {
      if (filters?.classId && s.class_id !== filters.classId) return false;
      if (filters?.workDate && s.work_date !== filters.workDate) return false;
      if (filters?.startDate && s.work_date < filters.startDate) return false;
      if (filters?.endDate && s.work_date > filters.endDate) return false;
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
  features: SubmissionMetadata;
  is_duplicate_flag?: boolean;
}): Submission {
  const all = getDemoSubmissions();
  const created: Submission = {
    id: safeId('demo-sub'),
    class_id: payload.class_id,
    work_date: payload.work_date,
    session: payload.session,
    features: { ...payload.features, is_test: true },
    is_duplicate_flag: Boolean(payload.is_duplicate_flag),
    is_over_quota_flag: false,
    status: 'approved',
    created_at: new Date().toISOString(),
  };
  writeJson(DEMO_SUBMISSIONS_KEY, [created, ...all]);
  return created;
}

export function deleteDemoSubmission(id: string): void {
  const all = getDemoSubmissions();
  writeJson(
    DEMO_SUBMISSIONS_KEY,
    all.filter((s) => s.id !== id)
  );
}
