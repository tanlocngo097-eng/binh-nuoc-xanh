import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { APP_CONFIG } from '../config';
import {
  addDemoClass,
  clearDemoSubmissions,
  deleteDemoClass,
  deleteDemoSubmission,
  getDemoClasses,
  getDemoSettings,
  getDemoSubmissions,
  resetDemoData,
  saveDemoSettings,
  updateDemoClass,
} from '../lib/demoStore';
import {
  fetchAppSettings,
  fetchRemoteGradeShifts,
  GRADE_SHIFT_CONFIG_MARKER,
  isSupabaseConfigured,
  saveRemoteGradeShifts,
  supabase,
  testSupabaseConnection,
  type ConnectionCheckItem,
} from '../lib/supabase';
import {
  addDaysToDateStr,
  formatSessionLabel,
  formatTimestampVietnam,
  getAllowedSessionForClass,
  getAvailableGrades,
  getDefaultGradeShiftMap,
  getVietnamClock,
  getWeekDatesMonToSat,
  getWeekRangeLabel,
  getWeekStartMonday,
  isContestWorkDate,
  loadGradeShiftMap,
  normalizeTimeInput,
  parseTimeToMinutes,
  saveGradeShiftMap,
  type GradeShiftMap,
} from '../lib/time';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type SchoolClass,
  type SessionType,
  type Submission,
} from '../types';

type AdminTab = 'weekly' | 'classes' | 'settings';
type DataScope = 'official' | 'test';

const ADMIN_SESSION_STORAGE_KEY = 'eco-bottle-admin-unlocked';

function csvCell(value: string | number | boolean): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function getRowPoints(sub: Submission, fallbackPoints: number): number {
  const p = sub.features?.points;
  return typeof p === 'number' && Number.isFinite(p) && p > 0 ? p : fallbackPoints;
}

export function AdminView() {
  const useRemote = isSupabaseConfigured && Boolean(supabase);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [loadingSettings, setLoadingSettings] = useState(useRemote);
  const [unlocked, setUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(ADMIN_SESSION_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('weekly');
  const [dataScope, setDataScope] = useState<DataScope>(useRemote ? 'official' : 'test');
  const isTestScope = dataScope === 'test';

  // Selected competition week (always Monday YYYY-MM-DD in UTC+7)
  const currentMonday = useMemo(() => getWeekStartMonday(getVietnamClock().workDate), []);
  const [weekStart, setWeekStart] = useState<string>(currentMonday);

  const weekDays = useMemo(() => getWeekDatesMonToSat(weekStart), [weekStart]);
  const weekRangeLabel = useMemo(() => getWeekRangeLabel(weekStart), [weekStart]);
  const weekEndSunday = useMemo(() => addDaysToDateStr(weekStart, 6), [weekStart]);

  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [gradeShifts, setGradeShifts] = useState<GradeShiftMap>(() => loadGradeShiftMap());
  const [gradeShiftUpdatedAt, setGradeShiftUpdatedAt] = useState<string | null>(null);
  const [gradeShiftVersion, setGradeShiftVersion] = useState<number>(0);
  const [gradeShiftSource, setGradeShiftSource] = useState<
    'app_settings' | 'submissions_fallback' | 'default' | 'demo'
  >(useRemote ? 'default' : 'demo');
  const [savingGradeShift, setSavingGradeShift] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastSyncDevice, setLastSyncDevice] = useState<string | null>(null);
  const [realtimeConnected, setRealtimeConnected] = useState(false);
  const availableGrades = useMemo(
    () => getAvailableGrades(classes.map((c) => c.name)),
    [classes]
  );
  const [weekSubmissions, setWeekSubmissions] = useState<Submission[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Class CRUD state
  const [newClassName, setNewClassName] = useState('');
  const [newClassMax, setNewClassMax] = useState('45');
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [editClassName, setEditClassName] = useState('');
  const [editClassMax, setEditClassMax] = useState('45');
  const [confirmDeleteClassId, setConfirmDeleteClassId] = useState<string | null>(null);
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [confirmClearTest, setConfirmClearTest] = useState(false);

  // Settings & diagnostics
  const [settingsForm, setSettingsForm] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [checkingConn, setCheckingConn] = useState(false);
  const [connChecks, setConnChecks] = useState<ConnectionCheckItem[] | null>(null);

  const showNotice = useCallback((type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
    window.setTimeout(() => {
      setFeedback((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadSettings = useCallback(async () => {
    if (!useRemote) {
      const demo = getDemoSettings();
      setSettings(demo);
      setSettingsForm(demo);
      setLoadingSettings(false);
      return;
    }

    if (!supabase) {
      setLoadingSettings(false);
      return;
    }

    setLoadingSettings(true);
    try {
      const [{ data, error }, remoteShifts] = await Promise.all([
        fetchAppSettings({ includePin: true }),
        fetchRemoteGradeShifts(getDefaultGradeShiftMap()),
      ]);
      if (error) throw new Error(error);
      if (data) {
        const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...data };
        setSettings(merged);
        setSettingsForm(merged);
      }
      if (!remoteShifts.error) {
        setGradeShifts(remoteShifts.shifts);
        setGradeShiftSource(remoteShifts.source);
        setGradeShiftUpdatedAt(remoteShifts.updatedAt);
        setGradeShiftVersion(remoteShifts.configVersion);
        saveGradeShiftMap(remoteShifts.shifts);
      }
    } catch (err) {
      setPinError(
        err instanceof Error ? err.message : 'Không thể tải cấu hình để kiểm tra mã PIN.'
      );
    } finally {
      setLoadingSettings(false);
    }
  }, [useRemote]);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  const loadWeekData = useCallback(async (options?: { silent?: boolean }) => {
    if (!unlocked) return;
    const silent = Boolean(options?.silent);

    if (!useRemote) {
      setClasses(getDemoClasses());
      const demoSubs = isTestScope
        ? getDemoSubmissions({
            startDate: weekStart,
            endDate: weekEndSunday,
          })
        : [];
      setWeekSubmissions(demoSubs);
      setLastSyncedAt(new Date().toISOString());
      setLastSyncDevice(demoSubs[0]?.features?.device_source ?? null);
      return;
    }

    if (!supabase) return;
    if (!silent) setLoadingData(true);
    try {
      const [classesRes, subRes, shiftRes] = await Promise.all([
        supabase
          .from('classes')
          .select('id,name,max_students')
          .order('name', { ascending: true }),
        supabase
          .from('submissions')
          .select('*')
          .gte('work_date', weekStart)
          .lte('work_date', weekEndSunday)
          .eq('status', 'approved')
          .order('created_at', { ascending: false })
          .limit(2000),
        fetchRemoteGradeShifts(getDefaultGradeShiftMap()),
      ]);

      if (classesRes.error) throw new Error('Không thể tải danh sách lớp.');
      if (subRes.error) throw new Error('Không thể tải dữ liệu tuần thi đua.');

      const subRows = (subRes.data ?? []) as Submission[];
      setClasses((classesRes.data ?? []) as SchoolClass[]);
      setWeekSubmissions(subRows);
      setLastSyncedAt(new Date().toISOString());
      setLastSyncDevice(subRows[0]?.features?.device_source ?? null);

      if (!shiftRes.error) {
        setGradeShifts(shiftRes.shifts);
        setGradeShiftSource(shiftRes.source);
        setGradeShiftUpdatedAt(shiftRes.updatedAt);
        setGradeShiftVersion(shiftRes.configVersion);
        saveGradeShiftMap(shiftRes.shifts);
      }
    } catch (err) {
      if (!silent) {
        showNotice(
          'err',
          err instanceof Error ? err.message : 'Không thể tải dữ liệu quản lý.'
        );
      }
    } finally {
      if (!silent) setLoadingData(false);
    }
  }, [unlocked, useRemote, isTestScope, weekStart, weekEndSunday, showNotice]);

  useEffect(() => {
    void loadWeekData();
  }, [loadWeekData]);

  // Supabase Realtime + periodic 15s fallback poll so Admin scoreboard auto-updates from phones
  useEffect(() => {
    if (!unlocked || !useRemote || !supabase) return;
    const client = supabase;

    const channel = client
      .channel(`admin-sync-${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'submissions' },
        (payload) => {
          const rec = (payload.new || payload.old) as {
            status?: string;
            features?: { algorithm?: string };
          } | null;
          if (
            rec?.status === 'rejected' &&
            rec?.features?.algorithm === GRADE_SHIFT_CONFIG_MARKER
          ) {
            void loadWeekData({ silent: true });
          } else {
            void loadWeekData({ silent: true });
          }
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'classes' },
        () => {
          void loadWeekData({ silent: true });
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'app_settings' },
        () => {
          void loadWeekData({ silent: true });
        }
      )
      .subscribe((status) => {
        setRealtimeConnected(status === 'SUBSCRIBED');
      });

    const pollId = window.setInterval(() => {
      void loadWeekData({ silent: true });
    }, 15000);

    return () => {
      setRealtimeConnected(false);
      window.clearInterval(pollId);
      void client.removeChannel(channel);
    };
  }, [unlocked, useRemote, loadWeekData]);

  // Filter strictly by Official vs Test scope AND auto-approved records
  const scopedSubmissions = useMemo(() => {
    return weekSubmissions.filter((sub) => {
      if (sub.status !== 'approved') return false;
      const markedTest = Boolean(sub.features?.is_test);
      return isTestScope ? markedTest : !markedTest;
    });
  }, [weekSubmissions, isTestScope]);

  // Exclude Sunday from weekly competition totals (T2-T7 only)
  const contestSubmissions = useMemo(
    () => scopedSubmissions.filter((sub) => isContestWorkDate(sub.work_date)),
    [scopedSubmissions]
  );

  const sundayCount = scopedSubmissions.length - contestSubmissions.length;

  const classMap = useMemo(() => {
    const map = new Map<string, SchoolClass>();
    for (const c of classes) map.set(c.id, c);
    return map;
  }, [classes]);

  // Build weekly competition table rows (T2..T7 + Tổng điểm tuần)
  const weeklyMatrix = useMemo(() => {
    const fallbackPoints = Math.max(1, settings.points_per_cup || 1);
    const byClass = new Map<string, Record<string, number>>();

    for (const cls of classes) {
      byClass.set(cls.id, {});
    }

    for (const sub of contestSubmissions) {
      if (!byClass.has(sub.class_id)) byClass.set(sub.class_id, {});
      const row = byClass.get(sub.class_id)!;
      const pts = getRowPoints(sub, fallbackPoints);
      row[sub.work_date] = (row[sub.work_date] ?? 0) + pts;
    }

    const rows = classes.map((cls) => {
      const dayPoints = byClass.get(cls.id) ?? {};
      const values = weekDays.map((d) => dayPoints[d.date] ?? 0);
      const total = values.reduce((sum, v) => sum + v, 0);
      return {
        classItem: cls,
        dayValues: values,
        weekTotal: total,
      };
    });

    rows.sort((a, b) => {
      if (b.weekTotal !== a.weekTotal) return b.weekTotal - a.weekTotal;
      return a.classItem.name.localeCompare(b.classItem.name, 'vi');
    });

    const dailyTotals = weekDays.map((_, idx) =>
      rows.reduce((sum, r) => sum + r.dayValues[idx], 0)
    );
    const grandTotal = dailyTotals.reduce((sum, v) => sum + v, 0);
    const activeClassesCount = rows.filter((r) => r.weekTotal > 0).length;
    const leader = rows.length > 0 && rows[0].weekTotal > 0 ? rows[0] : null;

    return { rows, dailyTotals, grandTotal, activeClassesCount, leader };
  }, [classes, contestSubmissions, weekDays, settings.points_per_cup]);

  // PIN Login
  const handleUnlock = (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);
    const expected = (settings.admin_pin || DEFAULT_APP_SETTINGS.admin_pin).trim();
    if (pinInput.trim() === expected) {
      setUnlocked(true);
      setPinInput('');
      try {
        sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, '1');
      } catch {
        // Ignore
      }
      return;
    }
    setPinError('Mã PIN chưa chính xác. Vui lòng thử lại.');
  };

  const handleLock = () => {
    setUnlocked(false);
    try {
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  // Export selected week CSV (T2-T7 + Tổng điểm tuần)
  const handleExportWeeklyCsv = () => {
    const headers = [
      'Lớp',
      'Ca học',
      ...weekDays.map((d) => `${d.shortLabel} (${d.dayMonth})`),
      'Tổng điểm tuần',
    ];
    const lines = [headers.map(csvCell).join(',')];

    for (const row of weeklyMatrix.rows) {
      const allowed = getAllowedSessionForClass(row.classItem.name, gradeShifts);
      const shiftText = allowed === 'morning' ? 'Ca sáng' : 'Ca chiều';
      lines.push(
        [
          row.classItem.name,
          shiftText,
          ...row.dayValues,
          row.weekTotal,
        ]
          .map(csvCell)
          .join(',')
      );
    }
    lines.push(
      ['Tổng toàn trường', '', ...weeklyMatrix.dailyTotals, weeklyMatrix.grandTotal]
        .map(csvCell)
        .join(',')
    );

    const blob = new Blob([`\uFEFF${lines.join('\n')}`], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `binh-nuoc-xanh-tuan-${weekStart}${isTestScope ? '-sandbox' : ''}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Delete single submission if needed
  const handleDeleteSubmission = async (id: string) => {
    try {
      if (!useRemote) {
        deleteDemoSubmission(id);
      } else if (supabase) {
        const { error } = await supabase.from('submissions').delete().eq('id', id);
        if (error) throw new Error('Không thể xóa lượt ghi nhận.');
      }
      setConfirmDeleteSubId(null);
      setWeekSubmissions((prev) => prev.filter((s) => s.id !== id));
      showNotice('ok', 'Đã xóa lượt ghi nhận khỏi bảng tuần.');
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi xóa dữ liệu.');
    }
  };

  // Clear Sandbox data
  const handleClearTestSubmissions = async () => {
    try {
      if (!useRemote) {
        clearDemoSubmissions();
      } else if (supabase) {
        const testIds = weekSubmissions.filter((s) => s.features?.is_test).map((s) => s.id);
        if (testIds.length > 0) {
          const { error } = await supabase.from('submissions').delete().in('id', testIds);
          if (error) throw new Error('Không thể xóa dữ liệu thử nghiệm.');
        }
      }
      setConfirmClearTest(false);
      void loadWeekData();
      showNotice('ok', 'Đã xóa dữ liệu thử nghiệm.');
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi xóa dữ liệu thử.');
    }
  };

  // Class CRUD
  const handleAddClass = async (e: FormEvent) => {
    e.preventDefault();
    const name = newClassName.trim().toUpperCase();
    const maxStudents = Math.max(1, Math.min(200, Number(newClassMax) || 45));
    if (!name) return;

    try {
      if (!useRemote) {
        const { error } = addDemoClass(name, maxStudents);
        if (error) throw new Error(error);
      } else if (supabase) {
        const { error } = await supabase
          .from('classes')
          .insert({ name, max_students: maxStudents });
        if (error) {
          throw new Error(
            error.code === '23505' ? `Lớp "${name}" đã tồn tại.` : 'Không thể thêm lớp.'
          );
        }
      }
      setNewClassName('');
      setNewClassMax('45');
      void loadWeekData();
      showNotice('ok', `Đã thêm lớp ${name}.`);
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi thêm lớp.');
    }
  };

  const handleSaveEditClass = async (id: string) => {
    const name = editClassName.trim().toUpperCase();
    const maxStudents = Math.max(1, Math.min(200, Number(editClassMax) || 45));
    if (!name) return;

    try {
      if (!useRemote) {
        const { error } = updateDemoClass(id, name, maxStudents);
        if (error) throw new Error(error);
      } else if (supabase) {
        const { error } = await supabase
          .from('classes')
          .update({ name, max_students: maxStudents })
          .eq('id', id);
        if (error) throw new Error('Không thể cập nhật thông tin lớp.');
      }
      setEditingClassId(null);
      void loadWeekData();
      showNotice('ok', `Đã cập nhật lớp ${name}.`);
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi cập nhật lớp.');
    }
  };

  const handleDeleteClass = async (id: string) => {
    try {
      if (!useRemote) {
        deleteDemoClass(id);
      } else if (supabase) {
        const { error } = await supabase.from('classes').delete().eq('id', id);
        if (error) throw new Error('Không thể xóa lớp.');
      }
      setConfirmDeleteClassId(null);
      void loadWeekData();
      showNotice('ok', 'Đã xóa lớp khỏi danh sách.');
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi xóa lớp.');
    }
  };

  // Save settings
  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    const mStart = normalizeTimeInput(settingsForm.morning_start, DEFAULT_APP_SETTINGS.morning_start);
    const mEnd = normalizeTimeInput(settingsForm.morning_end, DEFAULT_APP_SETTINGS.morning_end);
    const aStart = normalizeTimeInput(settingsForm.afternoon_start, DEFAULT_APP_SETTINGS.afternoon_start);
    const aEnd = normalizeTimeInput(settingsForm.afternoon_end, DEFAULT_APP_SETTINGS.afternoon_end);

    if (parseTimeToMinutes(mStart) >= parseTimeToMinutes(mEnd)) {
      showNotice('err', 'Giờ bắt đầu ca sáng phải trước giờ kết thúc ca sáng.');
      return;
    }
    if (parseTimeToMinutes(aStart) >= parseTimeToMinutes(aEnd)) {
      showNotice('err', 'Giờ bắt đầu ca chiều phải trước giờ kết thúc ca chiều.');
      return;
    }
    if (!settingsForm.admin_pin.trim() || settingsForm.admin_pin.trim().length < 4) {
      showNotice('err', 'Mã PIN quản lý cần ít nhất 4 ký tự.');
      return;
    }

    const payload: AppSettings = {
      ...settingsForm,
      id: 1,
      morning_start: mStart,
      morning_end: mEnd,
      afternoon_start: aStart,
      afternoon_end: aEnd,
      points_per_cup: Math.max(1, Math.round(Number(settingsForm.points_per_cup) || 1)),
      admin_pin: settingsForm.admin_pin.trim(),
    };

    setSavingSettings(true);
    try {
      if (!useRemote) {
        saveDemoSettings(payload);
        setSettings(payload);
        setSettingsForm(payload);
        showNotice('ok', 'Đã lưu cài đặt hệ thống (Sandbox).');
      } else if (supabase) {
        const { error } = await supabase
          .from('app_settings')
          .update({
            morning_start: payload.morning_start,
            morning_end: payload.morning_end,
            afternoon_start: payload.afternoon_start,
            afternoon_end: payload.afternoon_end,
            points_per_cup: payload.points_per_cup,
            dup_threshold: payload.dup_threshold,
            admin_pin: payload.admin_pin,
          })
          .eq('id', 1);
        if (error) throw new Error('Không thể lưu cài đặt lên Supabase.');

        // Bump shared config_version / updated_at so phones immediately notice schedule/points changes
        const verRes = await saveRemoteGradeShifts(
          gradeShifts,
          classes[0]?.id,
          gradeShiftVersion
        );
        if (verRes.ok) {
          setGradeShiftSource(verRes.source);
          setGradeShiftUpdatedAt(verRes.updatedAt);
          setGradeShiftVersion(verRes.configVersion);
        }

        setSettings(payload);
        setSettingsForm(payload);
        showNotice(
          'ok',
          verRes.ok
            ? `Đã lưu cài đặt lên Supabase (v${String(verRes.configVersion).slice(-6)} · ${formatTimestampVietnam(verRes.updatedAt)}).`
            : 'Đã lưu cài đặt lên Supabase.'
        );
      }
    } catch (err) {
      showNotice('err', err instanceof Error ? err.message : 'Lỗi lưu cài đặt.');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleCheckSupabase = async () => {
    setCheckingConn(true);
    try {
      const result = await testSupabaseConnection();
      setConnChecks(result);
    } finally {
      setCheckingConn(false);
    }
  };

  const persistGradeShifts = async (next: GradeShiftMap, successLabel: string) => {
    if (!useRemote) {
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      setGradeShifts(next);
      saveGradeShiftMap(next);
      setGradeShiftSource('demo');
      setGradeShiftUpdatedAt(nowIso);
      setGradeShiftVersion(nowMs);
      showNotice('ok', `${successLabel} (đã lưu ở chế độ thử nghiệm).`);
      return;
    }

    // Write to Supabase FIRST so Admin never shows an unsynced local-only shift as saved
    setSavingGradeShift(true);
    try {
      const res = await saveRemoteGradeShifts(next, classes[0]?.id, gradeShiftVersion);
      if (!res.ok) {
        showNotice(
          'err',
          `Chưa lưu được lên Supabase (${res.error ?? 'lỗi kết nối'}) — điện thoại vẫn đang dùng ca cũ.`
        );
        return;
      }
      setGradeShifts(next);
      saveGradeShiftMap(next);
      setGradeShiftSource(res.source);
      setGradeShiftUpdatedAt(res.updatedAt);
      setGradeShiftVersion(res.configVersion);
      showNotice(
        'ok',
        `${successLabel} · Đã lưu lên Supabase (v${String(res.configVersion).slice(-6)} · ${formatTimestampVietnam(res.updatedAt)}).`
      );
    } finally {
      setSavingGradeShift(false);
    }
  };

  const handleSetGradeShift = (grade: string, session: SessionType) => {
    const next: GradeShiftMap = { ...gradeShifts, [grade]: session };
    void persistGradeShifts(
      next,
      `Đã đặt Khối ${grade} quét vào ${session === 'morning' ? 'Ca sáng' : 'Ca chiều'}`
    );
  };

  const handleResetGradeShifts = () => {
    const defaults = getDefaultGradeShiftMap();
    void persistGradeShifts(
      defaults,
      'Đã đặt lại mặc định: Khối 11 & 12 ca sáng, các khối còn lại ca chiều'
    );
  };

  // Locked Screen
  if (!unlocked) {
    return (
      <div className="max-w-md mx-auto py-8 sm:py-12">
        <form
          onSubmit={handleUnlock}
          className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5"
        >
          <div className="space-y-1.5 text-center">
            <div className="mx-auto w-11 h-11 rounded-xl bg-sky-100 text-sky-600 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <h1 className="text-xl font-bold text-slate-900">
              Khu vực Quản lý
            </h1>
            <p className="text-sm text-slate-500">
              Nhập mã PIN để xem bảng tổng kết tuần thi đua và cấu hình ca học.
            </p>
          </div>

          <div className="space-y-2">
            <label htmlFor="admin-pin-input" className="block text-sm font-medium text-slate-700">
              Mã PIN
            </label>
            <div className="relative">
              <input
                id="admin-pin-input"
                type={showPin ? 'text' : 'password'}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value)}
                placeholder="Nhập mã PIN..."
                autoFocus
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-slate-50 pl-3.5 pr-11 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
              <button
                type="button"
                onClick={() => setShowPin((prev) => !prev)}
                aria-label={showPin ? 'Ẩn mã PIN' : 'Hiện mã PIN'}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 text-slate-500 hover:text-slate-800 cursor-pointer"
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {pinError && (
            <p className="text-sm text-rose-600">{pinError}</p>
          )}

          <button
            type="submit"
            disabled={loadingSettings}
            className="w-full min-h-[44px] rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
          >
            {loadingSettings ? 'Đang tải...' : 'Mở khóa quản lý'}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Bar of Admin Panel */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-0.5">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Quản lý Bình Nước Xanh
          </h1>
          <p className="text-sm text-slate-500">
            Tự duyệt bằng AI cục bộ · Không lưu ảnh gốc · Thống kê tuần Thứ 2 – Thứ 7
          </p>
        </div>

        <button
          type="button"
          onClick={handleLock}
          className="self-start sm:self-auto min-h-[38px] px-3.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-sm font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Khóa lại</span>
        </button>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === 'ok'
              ? 'border-sky-200 bg-sky-50 text-sky-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Navigation Tabs (3 clean tabs — zero manual moderation tab) */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 border border-slate-200">
          {(
            [
              { id: 'weekly', label: 'Tuần thi đua' },
              { id: 'classes', label: 'Quản lý lớp' },
              { id: 'settings', label: 'Cài đặt' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[36px] px-3.5 py-1.5 rounded-md text-sm font-medium transition-colors whitespace-nowrap cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'weekly' && (
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-200/70 border border-slate-200">
            <button
              type="button"
              onClick={() => setDataScope('official')}
              className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                dataScope === 'official'
                  ? 'bg-white text-sky-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Dữ liệu chính thức
            </button>
            <button
              type="button"
              onClick={() => setDataScope('test')}
              className={`min-h-[34px] px-3 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                dataScope === 'test'
                  ? 'bg-white text-amber-800 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Dữ liệu thử nghiệm
            </button>
          </div>
        )}
      </div>

      {/* TAB 1: WEEKLY COMPETITION TABLE (Mon–Sat) */}
      {activeTab === 'weekly' && (
        <div className="space-y-6">
          {/* Week Selector Bar */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-white p-4">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setWeekStart((prev) => addDaysToDateStr(prev, -7))}
                aria-label="Tuần trước"
                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-sky-50 text-slate-700 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <div className="px-2">
                <p className="text-sm font-semibold text-slate-900 tabular-nums">
                  Tuần {weekRangeLabel}
                </p>
                <p className="text-xs text-slate-500">
                  Chỉ cộng điểm Thứ 2 – Thứ 7 (UTC+7)
                  {lastSyncedAt && (
                    <span className="tabular-nums">
                      {' '}· Đồng bộ: {formatTimestampVietnam(lastSyncedAt)}
                      {useRemote ? (realtimeConnected ? ' (Realtime)' : ' (tự làm mới 15s)') : ' (Sandbox)'}
                    </span>
                  )}
                  {lastSyncDevice && <span> · Gần nhất: {lastSyncDevice}</span>}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setWeekStart((prev) => addDaysToDateStr(prev, 7))}
                aria-label="Tuần sau"
                className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-slate-200 hover:bg-sky-50 text-slate-700 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
              {weekStart !== currentMonday && (
                <button
                  type="button"
                  onClick={() => setWeekStart(currentMonday)}
                  className="min-h-[36px] px-2.5 rounded-lg text-xs font-medium text-sky-700 hover:bg-sky-50 whitespace-nowrap cursor-pointer"
                >
                  Tuần này
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                aria-label="Chọn ngày bất kỳ để nhảy tới tuần"
                value={weekStart}
                onChange={(e) => {
                  if (e.target.value) setWeekStart(getWeekStartMonday(e.target.value));
                }}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 px-2.5 text-xs text-slate-800 tabular-nums"
              />
              <button
                type="button"
                onClick={() => void loadWeekData()}
                className="min-h-[38px] px-3 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>
              <button
                type="button"
                onClick={handleExportWeeklyCsv}
                className="min-h-[38px] px-3 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Xuất CSV tuần</span>
              </button>
            </div>
          </div>

          {/* Weekly Summary Strip (Linked directly to Weekly Matrix totals) */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
              <p className="text-xs text-slate-500">Tổng kết Tuần thi đua</p>
              <p className="text-2xl font-bold text-sky-700 tabular-nums">
                {weeklyMatrix.grandTotal} điểm
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
              <p className="text-xs text-slate-500">Lượt hợp lệ (T2–T7)</p>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {contestSubmissions.length}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
              <p className="text-xs text-slate-500">Lớp dẫn đầu tuần</p>
              <p className="text-2xl font-bold text-slate-900">
                {weeklyMatrix.leader
                  ? `${weeklyMatrix.leader.classItem.name} (${weeklyMatrix.leader.weekTotal})`
                  : '—'}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-1">
              <p className="text-xs text-slate-500">Lớp có điểm / Tổng lớp</p>
              <p className="text-2xl font-bold text-slate-900 tabular-nums">
                {weeklyMatrix.activeClassesCount}/{classes.length}
              </p>
            </div>
          </div>

          {sundayCount > 0 && (
            <p className="text-xs text-amber-800">
              Lưu ý: Có {sundayCount} lượt ghi nhận vào Chủ nhật không được cộng vào Tổng điểm tuần (chỉ tính Thứ 2 – Thứ 7).
            </p>
          )}

          {/* Weekly Matrix Table */}
          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4 whitespace-nowrap">Lớp</th>
                    {weekDays.map((d) => (
                      <th key={d.date} className="py-3 px-3 text-center whitespace-nowrap tabular-nums">
                        <div>{d.shortLabel}</div>
                        <div className="font-normal text-slate-400">{d.dayMonth}</div>
                      </th>
                    ))}
                    <th className="py-3 px-4 text-right whitespace-nowrap text-sky-700">
                      Tổng điểm tuần
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {weeklyMatrix.rows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-8 text-center text-sm text-slate-500"
                      >
                        Chưa có lớp học nào. Thêm lớp ở mục “Quản lý lớp”.
                      </td>
                    </tr>
                  ) : (
                    weeklyMatrix.rows.map((row) => {
                      const allowed = getAllowedSessionForClass(row.classItem.name, gradeShifts);
                      return (
                        <tr
                          key={row.classItem.id}
                          className="hover:bg-sky-50/40 transition-colors"
                        >
                          <td className="py-3 px-4 whitespace-nowrap">
                            <div className="font-semibold text-slate-900">
                              {row.classItem.name}
                            </div>
                            <div className="text-xs text-slate-500">
                              {allowed === 'morning' ? 'Ca sáng' : 'Ca chiều'}
                            </div>
                          </td>
                          {row.dayValues.map((val, idx) => (
                            <td
                              key={weekDays[idx].date}
                              className={`py-3 px-3 text-center tabular-nums ${
                                val > 0
                                  ? 'text-slate-900 font-medium'
                                  : 'text-slate-300'
                              }`}
                            >
                              {val > 0 ? val : '—'}
                            </td>
                          ))}
                          <td className="py-3 px-4 text-right font-bold text-sky-700 tabular-nums">
                            {row.weekTotal}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
                {weeklyMatrix.rows.length > 0 && (
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-sky-50/60 font-semibold text-slate-900">
                      <td className="py-3 px-4 whitespace-nowrap">Tổng toàn trường</td>
                      {weeklyMatrix.dailyTotals.map((sum, idx) => (
                        <td key={weekDays[idx].date} className="py-3 px-3 text-center tabular-nums">
                          {sum}
                        </td>
                      ))}
                      <td className="py-3 px-4 text-right text-sky-800 tabular-nums">
                        {weeklyMatrix.grandTotal}
                      </td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>

          {/* Optional Compact Read-Only Log of Auto-Approved Records */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowLog((prev) => !prev)}
                className="text-sm font-medium text-sky-700 hover:underline cursor-pointer"
              >
                {showLog ? 'Ẩn chi tiết lượt đã ghi nhận' : `Xem chi tiết lượt đã ghi nhận (${scopedSubmissions.length})`}
              </button>

              {isTestScope && (
                <div className="flex items-center gap-2">
                  {!confirmClearTest ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearTest(true)}
                      className="text-xs font-medium text-rose-600 hover:underline cursor-pointer"
                    >
                      Xóa dữ liệu thử nghiệm
                    </button>
                  ) : (
                    <>
                      <span className="text-xs text-slate-600">Xác nhận xóa?</span>
                      <button
                        type="button"
                        onClick={() => void handleClearTestSubmissions()}
                        className="px-2.5 py-1 rounded bg-rose-600 text-white text-xs font-medium cursor-pointer"
                      >
                        Xóa
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClearTest(false)}
                        className="px-2.5 py-1 rounded border border-slate-300 text-xs cursor-pointer"
                      >
                        Hủy
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            {showLog && (
              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-left text-slate-500">
                        <th className="py-2.5 px-3">Thời gian</th>
                        <th className="py-2.5 px-3">Lớp</th>
                        <th className="py-2.5 px-3">Ca</th>
                        <th className="py-2.5 px-3">AI tin cậy</th>
                        <th className="py-2.5 px-3">Ghi chú</th>
                        <th className="py-2.5 px-3 text-right">Xóa</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {scopedSubmissions.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-6 text-center text-slate-500">
                            Chưa có lượt ghi nhận hợp lệ nào trong tuần này.
                          </td>
                        </tr>
                      ) : (
                        scopedSubmissions.slice(0, 120).map((sub) => {
                          const cls = classMap.get(sub.class_id);
                          const conf =
                            typeof sub.features?.ai_confidence === 'number'
                              ? `${Math.round(sub.features.ai_confidence * 100)}%`
                              : '—';
                          return (
                            <tr key={sub.id}>
                              <td className="py-2.5 px-3 whitespace-nowrap tabular-nums text-slate-600">
                                {formatTimestampVietnam(sub.created_at)}
                              </td>
                              <td className="py-2.5 px-3 font-medium text-slate-900">
                                {cls?.name ?? '—'}
                              </td>
                              <td className="py-2.5 px-3 text-slate-600">
                                {formatSessionLabel(sub.session)}
                              </td>
                              <td className="py-2.5 px-3 tabular-nums text-sky-700 font-medium">
                                {conf}
                              </td>
                              <td className="py-2.5 px-3 text-slate-500">
                                {sub.features?.out_of_shift_sandbox
                                  ? 'Ngoài ca (Sandbox)'
                                  : !isContestWorkDate(sub.work_date)
                                  ? 'Chủ nhật (không tính tuần)'
                                  : 'Tự duyệt hợp lệ'}
                              </td>
                              <td className="py-2.5 px-3 text-right">
                                {confirmDeleteSubId === sub.id ? (
                                  <span className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => void handleDeleteSubmission(sub.id)}
                                      className="text-rose-600 font-semibold cursor-pointer"
                                    >
                                      Xác nhận
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeleteSubId(null)}
                                      className="text-slate-500 cursor-pointer"
                                    >
                                      Hủy
                                    </button>
                                  </span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSubId(sub.id)}
                                    aria-label="Xóa lượt ghi nhận"
                                    className="p-1 text-slate-400 hover:text-rose-600 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                )}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: CLASS MANAGEMENT */}
      {activeTab === 'classes' && (
        <div className="space-y-5">
          {/* Per-grade shift assignment panel */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="space-y-0.5">
                <h2 className="text-base font-semibold text-slate-900">
                  Phân ca sáng / chiều theo khối lớp
                </h2>
                <p className="text-xs text-slate-500">
                  {useRemote
                    ? 'Đồng bộ trực tiếp qua Supabase cho tất cả điện thoại và máy tính.'
                    : 'Đang ở chế độ thử nghiệm — lưu cục bộ trên trình duyệt này.'}
                  {gradeShiftUpdatedAt && (
                    <span className="tabular-nums">
                      {' '}· Cập nhật gần nhất: {formatTimestampVietnam(gradeShiftUpdatedAt)}
                      {gradeShiftVersion > 0 ? ` · v${String(gradeShiftVersion).slice(-6)}` : ''}
                      {useRemote && gradeShiftSource === 'submissions_fallback'
                        ? ' (bảng chung)'
                        : ''}
                    </span>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={handleResetGradeShifts}
                disabled={savingGradeShift}
                className="self-start sm:self-auto min-h-[34px] px-3 rounded-lg border border-slate-200 hover:bg-sky-50 text-xs font-medium text-slate-600 inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer disabled:opacity-60"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Mặc định</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {availableGrades.map((grade) => {
                const current = getAllowedSessionForClass(grade, gradeShifts);
                return (
                  <div
                    key={grade}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5"
                  >
                    <span className="text-sm font-semibold text-slate-900 whitespace-nowrap">
                      Khối {grade}
                    </span>
                    <div className="inline-flex items-center gap-1 p-0.5 rounded-lg bg-slate-200/80">
                      <button
                        type="button"
                        disabled={savingGradeShift}
                        onClick={() => handleSetGradeShift(grade, 'morning')}
                        className={`min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                          current === 'morning'
                            ? 'bg-white text-sky-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Ca sáng
                      </button>
                      <button
                        type="button"
                        disabled={savingGradeShift}
                        onClick={() => handleSetGradeShift(grade, 'afternoon')}
                        className={`min-h-[30px] px-2.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 ${
                          current === 'afternoon'
                            ? 'bg-white text-sky-700 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        Ca chiều
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <form
            onSubmit={handleAddClass}
            className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col sm:flex-row gap-3 items-end"
          >
            <div className="flex-1 w-full space-y-1">
              <label htmlFor="new-class-name" className="block text-xs font-medium text-slate-600">
                Mã lớp (ví dụ: 10A1, 11A2, 12A1)
              </label>
              <input
                id="new-class-name"
                type="text"
                value={newClassName}
                onChange={(e) => setNewClassName(e.target.value)}
                placeholder="10A1"
                required
                className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
            <div className="w-full sm:w-32 space-y-1">
              <label htmlFor="new-class-max" className="block text-xs font-medium text-slate-600">
                Sĩ số
              </label>
              <input
                id="new-class-max"
                type="number"
                min={1}
                max={200}
                value={newClassMax}
                onChange={(e) => setNewClassMax(e.target.value)}
                className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500"
              />
            </div>
            <button
              type="submit"
              className="w-full sm:w-auto min-h-[42px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Thêm lớp</span>
            </button>
          </form>

          <div className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-xs font-semibold text-slate-600">
                  <th className="py-3 px-4">Lớp</th>
                  <th className="py-3 px-4">Ca quét áp dụng</th>
                  <th className="py-3 px-4 text-right">Sĩ số</th>
                  <th className="py-3 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {classes.map((cls) => {
                  const allowed = getAllowedSessionForClass(cls.name, gradeShifts);
                  const isEditing = editingClassId === cls.id;
                  return (
                    <tr key={cls.id}>
                      <td className="py-3 px-4">
                        {isEditing ? (
                          <input
                            type="text"
                            value={editClassName}
                            onChange={(e) => setEditClassName(e.target.value)}
                            className="w-28 min-h-[34px] rounded-lg border border-sky-400 px-2 text-sm"
                          />
                        ) : (
                          <span className="font-semibold text-slate-900">
                            {cls.name}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        {allowed === 'morning' ? 'Ca sáng' : 'Ca chiều'}
                      </td>
                      <td className="py-3 px-4 text-right tabular-nums">
                        {isEditing ? (
                          <input
                            type="number"
                            value={editClassMax}
                            onChange={(e) => setEditClassMax(e.target.value)}
                            className="w-20 min-h-[34px] rounded-lg border border-sky-400 px-2 text-sm text-right"
                          />
                        ) : (
                          cls.max_students
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        {isEditing ? (
                          <span className="inline-flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleSaveEditClass(cls.id)}
                              className="text-xs font-medium text-sky-700 cursor-pointer"
                            >
                              Lưu
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingClassId(null)}
                              className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
                            >
                              <X className="w-4 h-4" />
                            </button>
                          </span>
                        ) : confirmDeleteClassId === cls.id ? (
                          <span className="inline-flex items-center gap-2 text-xs">
                            <button
                              type="button"
                              onClick={() => void handleDeleteClass(cls.id)}
                              className="font-semibold text-rose-600 cursor-pointer"
                            >
                              Xóa hẳn
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteClassId(null)}
                              className="text-slate-500 cursor-pointer"
                            >
                              Hủy
                            </button>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1">
                            <button
                              type="button"
                              aria-label="Sửa lớp"
                              onClick={() => {
                                setEditingClassId(cls.id);
                                setEditClassName(cls.name);
                                setEditClassMax(String(cls.max_students));
                              }}
                              className="p-1.5 text-slate-500 hover:text-sky-700 cursor-pointer"
                            >
                              <Pencil className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              aria-label="Xóa lớp"
                              onClick={() => setConfirmDeleteClassId(cls.id)}
                              className="p-1.5 text-slate-500 hover:text-rose-600 cursor-pointer"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: SETTINGS & DIAGNOSTICS */}
      {activeTab === 'settings' && (
        <div className="space-y-6">
          <form
            onSubmit={handleSaveSettings}
            className="rounded-2xl border border-slate-200 bg-white p-6 space-y-5"
          >
            <h2 className="text-base font-semibold text-slate-900">
              Cấu hình ca học & điểm thi đua
            </h2>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Ca sáng — Bắt đầu
                </label>
                <input
                  type="time"
                  value={settingsForm.morning_start}
                  onChange={(e) => setSettingsForm((p) => ({ ...p, morning_start: e.target.value }))}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Ca sáng — Kết thúc
                </label>
                <input
                  type="time"
                  value={settingsForm.morning_end}
                  onChange={(e) => setSettingsForm((p) => ({ ...p, morning_end: e.target.value }))}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Ca chiều — Bắt đầu
                </label>
                <input
                  type="time"
                  value={settingsForm.afternoon_start}
                  onChange={(e) => setSettingsForm((p) => ({ ...p, afternoon_start: e.target.value }))}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Ca chiều — Kết thúc
                </label>
                <input
                  type="time"
                  value={settingsForm.afternoon_end}
                  onChange={(e) => setSettingsForm((p) => ({ ...p, afternoon_end: e.target.value }))}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Điểm mỗi bình hợp lệ
                </label>
                <input
                  type="number"
                  min={1}
                  value={settingsForm.points_per_cup}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, points_per_cup: Number(e.target.value) || 1 }))
                  }
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <label className="block text-xs font-medium text-slate-600">
                  Mã PIN quản lý
                </label>
                <input
                  type="text"
                  value={settingsForm.admin_pin}
                  onChange={(e) => setSettingsForm((p) => ({ ...p, admin_pin: e.target.value }))}
                  className="w-full min-h-[42px] rounded-xl border border-slate-300 bg-slate-50 px-3 text-sm"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                disabled={savingSettings}
                className="min-h-[42px] px-5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold transition-colors disabled:opacity-60 cursor-pointer"
              >
                {savingSettings ? 'Đang lưu...' : 'Lưu cài đặt'}
              </button>

              {!useRemote && (
                <button
                  type="button"
                  onClick={() => {
                    resetDemoData();
                    void loadSettings();
                    void loadWeekData();
                    showNotice('ok', 'Đã khôi phục dữ liệu mẫu Sandbox.');
                  }}
                  className="min-h-[42px] px-4 rounded-xl border border-slate-300 text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                  <span>Khôi phục dữ liệu mẫu</span>
                </button>
              )}
            </div>
          </form>

          {/* Centralized AI Config Reference */}
          <div className="rounded-2xl border border-slate-200 bg-white p-6 space-y-3 text-sm">
            <h2 className="text-base font-semibold text-slate-900">
              Cấu hình AI cục bộ
            </h2>
            <div className="space-y-1.5 text-slate-600">
              <p>
                Mô hình: <span className="font-mono text-xs break-all">{APP_CONFIG.AI_MODEL_URL}</span>
              </p>
              <p>
                Nhãn hợp lệ: <span className="font-mono text-xs">{APP_CONFIG.AI_VALID_LABEL}</span> ·
                Nhãn loại: <span className="font-mono text-xs">{APP_CONFIG.AI_INVALID_LABEL}</span>
              </p>
              <p className="tabular-nums">
                Center Crop: {Math.round(APP_CONFIG.CENTER_CROP.widthRatio * 100)}% ×{' '}
                {Math.round(APP_CONFIG.CENTER_CROP.heightRatio * 100)}% (không xóa nền) ·
                Ngưỡng {APP_CONFIG.AI_VALID_LABEL}: ≥ {Math.round(APP_CONFIG.AI_MIN_CONFIDENCE * 100)}% ·
                Chênh lệch tối thiểu: ≥ {Math.round(APP_CONFIG.AI_MIN_MARGIN * 100)}%
              </p>
              <p className="tabular-nums">
                Múi giờ: {APP_CONFIG.TIMEZONE} · Tuần thi đua: Thứ 2 – Thứ 7 ·
                Chống trùng 3 vùng màu: {Math.round(APP_CONFIG.DUPLICATE_CHECK.similarityThreshold * 100)}% (
                {APP_CONFIG.DUPLICATE_CHECK.action === 'block' ? 'từ chối tự động' : 'gắn cờ'})
              </p>
            </div>

            <div className="pt-3 border-t border-slate-200 space-y-3">
              <button
                type="button"
                onClick={() => void handleCheckSupabase()}
                disabled={checkingConn}
                className="min-h-[38px] px-4 rounded-lg border border-slate-300 hover:bg-sky-50 text-xs font-medium cursor-pointer"
              >
                {checkingConn ? 'Đang kiểm tra...' : 'Kiểm tra kết nối Supabase'}
              </button>

              {connChecks && (
                <ul className="space-y-1.5 text-xs">
                  {connChecks.map((item) => (
                    <li
                      key={item.name}
                      className={
                        item.ok
                          ? 'text-sky-700'
                          : 'text-rose-600'
                      }
                    >
                      <span className="font-semibold">{item.ok ? 'OK' : 'Lỗi'} · {item.name}:</span>{' '}
                      {item.detail}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
