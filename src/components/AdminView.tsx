import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Check,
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
import { formatColorSummary } from '../lib/bottleFeatures';
import {
  addDemoClass,
  bulkApproveDemoSubmissions,
  clearDemoSubmissions,
  deleteDemoClass,
  deleteDemoSubmission,
  getDemoClasses,
  getDemoSettings,
  getDemoSubmissions,
  saveDemoSettings,
  updateDemoClass,
  updateDemoSubmissionStatus,
} from '../lib/demoStore';
import {
  fetchAppSettings,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  formatSessionLabel,
  formatTimestampVietnam,
  getVietnamClock,
  normalizeTimeInput,
  parseTimeToMinutes,
} from '../lib/time';
import {
  DEFAULT_APP_SETTINGS,
  type AppSettings,
  type SchoolClass,
  type SessionType,
  type Submission,
  type SubmissionStatus,
} from '../types';

type AdminTab = 'moderation' | 'classes' | 'settings';
type DataScope = 'official' | 'test';

const ADMIN_SESSION_STORAGE_KEY = 'eco-bottle-admin-unlocked';

function csvCell(value: string | number | boolean): string {
  const str = String(value ?? '');
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function statusLabel(status: SubmissionStatus): string {
  if (status === 'approved') return 'Đã duyệt';
  if (status === 'rejected') return 'Từ chối';
  return 'Chờ duyệt';
}

function getCaptureSourceLabel(item: Submission): string {
  const src = item.features?.capture_source;
  if (src === 'file_upload') return 'Tải ảnh thử';
  if (src === 'camera_stream') return 'Camera trực tiếp';
  return '—';
}

function getVerdictLabel(item: Submission): string {
  const v = item.features?.object_verdict;
  if (v === 'plain_plastic_cup') return 'Từ chối ở bản chính: Nghi ly nhựa trơn';
  if (v === 'empty_frame') return 'Khung trống';
  if (item.features?.has_handle_hint) return 'Hợp lệ (có quai)';
  return 'Hợp lệ';
}

function getWarningLabels(item: Submission): string[] {
  const labels: string[] = [];
  if (item.features?.object_verdict === 'plain_plastic_cup') {
    labels.push('Từ chối ở bản chính: Nghi ly nhựa trơn');
  } else if (item.features?.object_verdict === 'empty_frame') {
    labels.push('Khung trống');
  }
  if (item.features?.screen_suspected) labels.push('Nghi chụp màn hình');
  if (item.is_duplicate_flag) labels.push('Nghi trùng');
  if (
    item.features?.needs_manual_review &&
    item.features?.object_verdict !== 'plain_plastic_cup' &&
    item.features?.object_verdict !== 'empty_frame'
  ) {
    labels.push('Cần duyệt tay');
  }
  if (item.is_over_quota_flag) labels.push('Vượt sĩ số');
  return labels;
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

  const [activeTab, setActiveTab] = useState<AdminTab>('moderation');
  const [dataScope, setDataScope] = useState<DataScope>('official');
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [allSubmissions, setAllSubmissions] = useState<Submission[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Filters
  const todayStr = useMemo(() => getVietnamClock().workDate, []);
  const [filterDate, setFilterDate] = useState<string>(todayStr);
  const [filterSession, setFilterSession] = useState<'all' | SessionType>('all');
  const [filterClassId, setFilterClassId] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<'all' | SubmissionStatus>('all');
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  // Class CRUD state
  const [newClassName, setNewClassName] = useState('');
  const [newClassMax, setNewClassMax] = useState('45');
  const [editingClassId, setEditingClassId] = useState<string | null>(null);
  const [editClassName, setEditClassName] = useState('');
  const [editClassMax, setEditClassMax] = useState('45');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmDeleteSubId, setConfirmDeleteSubId] = useState<string | null>(null);
  const [confirmClearTest, setConfirmClearTest] = useState(false);
  const [clearingTest, setClearingTest] = useState(false);
  const [bulkApproving, setBulkApproving] = useState(false);

  // Settings form state
  const [settingsForm, setSettingsForm] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);

  const isTestScope = dataScope === 'test';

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
      const { data, error } = await fetchAppSettings({ includePin: true });
      if (error) throw new Error('Không thể tải cài đặt hiện tại.');
      if (data) {
        const merged: AppSettings = { ...DEFAULT_APP_SETTINGS, ...data };
        setSettings(merged);
        setSettingsForm(merged);
      }
    } catch (err) {
      setPinError(
        err instanceof Error ? err.message : 'Không thể kết nối để kiểm tra mã PIN.'
      );
    } finally {
      setLoadingSettings(false);
    }
  }, [useRemote]);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const loadAdminData = useCallback(async () => {
    if (!unlocked) return;

    if (!useRemote) {
      setClasses(getDemoClasses());
      if (isTestScope) {
        setAllSubmissions(
          getDemoSubmissions({
            workDate: filterDate || undefined,
            session: filterSession,
          })
        );
      } else {
        setAllSubmissions([]);
      }
      return;
    }

    if (!supabase) return;
    setLoadingData(true);
    try {
      let query = supabase
        .from('submissions')
        .select('*')
        .order('created_at', { ascending: false });

      if (filterDate) {
        query = query.eq('work_date', filterDate);
      }
      if (filterSession !== 'all') {
        query = query.eq('session', filterSession);
      }

      const [classesRes, subRes] = await Promise.all([
        supabase
          .from('classes')
          .select('id,name,max_students')
          .order('name', { ascending: true }),
        query.limit(500),
      ]);

      if (classesRes.error) throw new Error('Không thể tải danh sách lớp.');
      if (subRes.error) throw new Error('Không thể tải danh sách lượt nộp.');

      setClasses((classesRes.data ?? []) as SchoolClass[]);
      setAllSubmissions((subRes.data ?? []) as Submission[]);
    } catch (err) {
      showNotice(
        'err',
        err instanceof Error ? err.message : 'Không thể tải dữ liệu quản lý.'
      );
    } finally {
      setLoadingData(false);
    }
  }, [useRemote, unlocked, isTestScope, filterDate, filterSession, showNotice]);

  useEffect(() => {
    loadAdminData();
  }, [loadAdminData]);

  // Separate official and test records strictly
  const scopedSubmissions = useMemo(() => {
    return allSubmissions.filter((row) => Boolean(row.features?.is_test) === isTestScope);
  }, [allSubmissions, isTestScope]);

  const totalTestInCurrentQuery = useMemo(() => {
    return allSubmissions.filter((row) => Boolean(row.features?.is_test)).length;
  }, [allSubmissions]);

  const classMap = useMemo(() => {
    const map = new Map<string, SchoolClass>();
    for (const c of classes) map.set(c.id, c);
    return map;
  }, [classes]);

  const handleUnlock = async (e: FormEvent) => {
    e.preventDefault();
    setPinError(null);

    if (!useRemote) {
      const latest = getDemoSettings();
      setSettings(latest);
      setSettingsForm(latest);
      if (pinInput.trim() === String(latest.admin_pin).trim()) {
        setUnlocked(true);
        setPinInput('');
        setDataScope('test');
        try {
          sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, '1');
        } catch {
          // Ignore
        }
      } else {
        setPinError('Mã PIN chưa chính xác.');
      }
      return;
    }

    if (!supabase) {
      setPinError('Hệ thống chưa sẵn sàng.');
      return;
    }

    const { data, error } = await fetchAppSettings({ includePin: true });
    if (error || !data) {
      setPinError('Không thể xác thực mã PIN lúc này. Vui lòng thử lại.');
      return;
    }

    const latest: AppSettings = { ...DEFAULT_APP_SETTINGS, ...data };
    setSettings(latest);
    setSettingsForm(latest);

    if (pinInput.trim() === String(latest.admin_pin).trim()) {
      setUnlocked(true);
      setPinInput('');
      try {
        sessionStorage.setItem(ADMIN_SESSION_STORAGE_KEY, '1');
      } catch {
        // Ignore
      }
    } else {
      setPinError('Mã PIN quản lý không chính xác.');
    }
  };

  const handleLock = () => {
    setUnlocked(false);
    setPinInput('');
    try {
      sessionStorage.removeItem(ADMIN_SESSION_STORAGE_KEY);
    } catch {
      // Ignore
    }
  };

  const filteredSubmissions = useMemo(() => {
    return scopedSubmissions.filter((row) => {
      if (filterClassId !== 'all' && row.class_id !== filterClassId) return false;
      if (filterStatus !== 'all' && row.status !== filterStatus) return false;
      if (flaggedOnly && getWarningLabels(row).length === 0) return false;
      return true;
    });
  }, [scopedSubmissions, filterClassId, filterStatus, flaggedOnly]);

  const summaryRows = useMemo(() => {
    interface AggRow {
      key: string;
      classId: string;
      className: string;
      maxStudents: number;
      session: SessionType;
      total: number;
      approved: number;
      pending: number;
      rejected: number;
      dupCount: number;
      cupCount: number;
      manualCount: number;
      overQuotaCount: number;
      points: number;
    }

    const map = new Map<string, AggRow>();
    for (const s of scopedSubmissions) {
      if (filterClassId !== 'all' && s.class_id !== filterClassId) continue;
      const cls = classMap.get(s.class_id);
      const className = cls?.name ?? 'Lớp đã xóa';
      const maxStudents = cls?.max_students ?? 0;
      const key = `${s.class_id}__${s.session}`;

      let agg = map.get(key);
      if (!agg) {
        agg = {
          key,
          classId: s.class_id,
          className,
          maxStudents,
          session: s.session,
          total: 0,
          approved: 0,
          pending: 0,
          rejected: 0,
          dupCount: 0,
          cupCount: 0,
          manualCount: 0,
          overQuotaCount: 0,
          points: 0,
        };
        map.set(key, agg);
      }

      agg.total += 1;
      if (s.status === 'approved') agg.approved += 1;
      else if (s.status === 'rejected') agg.rejected += 1;
      else agg.pending += 1;
      if (s.is_duplicate_flag) agg.dupCount += 1;
      if (s.features?.object_verdict === 'plain_plastic_cup' || s.features?.object_verdict === 'empty_frame') {
        agg.cupCount += 1;
      }
      if (s.features?.needs_manual_review) agg.manualCount += 1;
      if (s.is_over_quota_flag && s.status !== 'rejected') agg.overQuotaCount += 1;
      agg.points = agg.approved * settings.points_per_cup;
    }

    return Array.from(map.values()).sort((a, b) => {
      if (b.points !== a.points) return b.points - a.points;
      const nameCmp = a.className.localeCompare(b.className, 'vi');
      if (nameCmp !== 0) return nameCmp;
      return a.session.localeCompare(b.session);
    });
  }, [scopedSubmissions, classMap, filterClassId, settings.points_per_cup]);

  const handleUpdateStatus = async (id: string, nextStatus: SubmissionStatus) => {
    if (!useRemote) {
      updateDemoSubmissionStatus(id, nextStatus);
      setAllSubmissions((prev) =>
        prev.map((row) => (row.id === id ? { ...row, status: nextStatus } : row))
      );
      showNotice('ok', `Đã chuyển lượt ghi nhận sang "${statusLabel(nextStatus)}".`);
      return;
    }

    if (!supabase) return;
    const { error } = await supabase
      .from('submissions')
      .update({ status: nextStatus })
      .eq('id', id);

    if (error) {
      showNotice('err', 'Không thể cập nhật trạng thái lúc này.');
      return;
    }
    setAllSubmissions((prev) =>
      prev.map((row) => (row.id === id ? { ...row, status: nextStatus } : row))
    );
    showNotice('ok', `Đã chuyển lượt ghi nhận sang "${statusLabel(nextStatus)}".`);
  };

  const validPendingIds = useMemo(() => {
    return filteredSubmissions
      .filter((s) => s.status === 'pending' && getWarningLabels(s).length === 0)
      .map((s) => s.id);
  }, [filteredSubmissions]);

  const handleBulkApproveValid = async () => {
    if (validPendingIds.length === 0) return;

    if (!useRemote) {
      bulkApproveDemoSubmissions(validPendingIds);
      const approvedSet = new Set(validPendingIds);
      setAllSubmissions((prev) =>
        prev.map((row) => (approvedSet.has(row.id) ? { ...row, status: 'approved' } : row))
      );
      showNotice('ok', `Đã duyệt nhanh ${validPendingIds.length} lượt hợp lệ.`);
      return;
    }

    if (!supabase) return;
    setBulkApproving(true);
    try {
      const { error } = await supabase
        .from('submissions')
        .update({ status: 'approved' })
        .in('id', validPendingIds);

      if (error) {
        showNotice('err', 'Duyệt nhanh thất bại. Vui lòng thử lại.');
        return;
      }

      const approvedSet = new Set(validPendingIds);
      setAllSubmissions((prev) =>
        prev.map((row) => (approvedSet.has(row.id) ? { ...row, status: 'approved' } : row))
      );
      showNotice(
        'ok',
        `Đã duyệt nhanh ${validPendingIds.length} lượt hợp lệ (bỏ qua lượt có cảnh báo).`
      );
    } finally {
      setBulkApproving(false);
    }
  };

  const handleDeleteSubmission = async (id: string) => {
    if (!useRemote) {
      deleteDemoSubmission(id);
      setAllSubmissions((prev) => prev.filter((row) => row.id !== id));
      setConfirmDeleteSubId(null);
      showNotice('ok', 'Đã xóa lượt ghi nhận.');
      return;
    }

    if (!supabase) return;
    const { error } = await supabase.from('submissions').delete().eq('id', id);
    if (error) {
      showNotice('err', 'Không xóa được lượt nộp này.');
      return;
    }
    setAllSubmissions((prev) => prev.filter((row) => row.id !== id));
    setConfirmDeleteSubId(null);
    showNotice('ok', 'Đã xóa lượt ghi nhận.');
  };

  const handleClearAllTestData = async () => {
    setClearingTest(true);
    try {
      if (!useRemote) {
        clearDemoSubmissions();
        setAllSubmissions([]);
        setConfirmClearTest(false);
        showNotice('ok', 'Đã xóa toàn bộ dữ liệu thử nghiệm.');
        return;
      }

      if (!supabase) return;
      // Query IDs and strictly delete ONLY rows with features.is_test === true
      const { data, error } = await supabase
        .from('submissions')
        .select('id,features');

      if (error) throw new Error('Không thể lấy danh sách dữ liệu thử nghiệm.');

      const testIds = ((data ?? []) as Pick<Submission, 'id' | 'features'>[])
        .filter((row) => Boolean(row.features?.is_test))
        .map((row) => row.id);

      if (testIds.length === 0) {
        setConfirmClearTest(false);
        showNotice('ok', 'Không còn dữ liệu thử nghiệm nào cần xóa.');
        return;
      }

      for (let i = 0; i < testIds.length; i += 100) {
        const chunk = testIds.slice(i, i + 100);
        const delRes = await supabase.from('submissions').delete().in('id', chunk);
        if (delRes.error) {
          throw new Error('Xóa dữ liệu thử nghiệm chưa hoàn tất. Vui lòng thử lại.');
        }
      }

      const deletedSet = new Set(testIds);
      setAllSubmissions((prev) => prev.filter((row) => !deletedSet.has(row.id)));
      setConfirmClearTest(false);
      showNotice('ok', `Đã xóa nhanh ${testIds.length} lượt dữ liệu thử nghiệm.`);
    } catch (err) {
      showNotice(
        'err',
        err instanceof Error ? err.message : 'Không thể xóa dữ liệu thử nghiệm.'
      );
    } finally {
      setClearingTest(false);
    }
  };

  const handleExportCsv = () => {
    const header = [
      'Loại dữ liệu',
      'Ngày',
      'Ca',
      'Lớp',
      'Sĩ số tối đa',
      'Tổng lượt',
      'Đã duyệt',
      'Chờ duyệt',
      'Từ chối',
      'Nghi trùng',
      'Ly nhựa trơn / khung trống',
      'Cần duyệt tay',
      'Vượt sĩ số (lượt)',
      'Điểm thi đua',
    ];
    const lines = [header.map(csvCell).join(',')];

    for (const r of summaryRows) {
      lines.push(
        [
          isTestScope ? 'Thử nghiệm' : 'Chính thức',
          filterDate || 'Tất cả',
          formatSessionLabel(r.session),
          r.className,
          r.maxStudents,
          r.approved + r.pending,
          r.approved,
          r.pending,
          r.rejected,
          r.dupCount,
          r.cupCount,
          r.manualCount,
          r.overQuotaCount,
          r.points,
        ]
          .map(csvCell)
          .join(',')
      );
    }

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = isTestScope ? 'thu-nghiem' : 'chinh-thuc';
    a.download = `bang-diem-${prefix}-${filterDate || 'tat-ca'}-${filterSession}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExportDetailCsv = () => {
    const header = [
      'Loại dữ liệu',
      'Nguồn ảnh',
      'Xác thực xoay',
      'Thời gian',
      'Ngày',
      'Ca',
      'Lớp',
      'Màu chủ đạo',
      'Các tầng màu',
      'Tỷ lệ màu (%)',
      'Hình dáng',
      'Chi tiết bề mặt',
      'Kết quả lọc',
      'Điểm tin cậy (%)',
      'Lý do / Ghi chú',
      'Ghi chú kiểm tra',
      'Trạng thái',
    ];
    const lines = [header.map(csvCell).join(',')];

    for (const s of filteredSubmissions) {
      const f = s.features;
      const warnings = getWarningLabels(s);
      lines.push(
        [
          isTestScope ? 'Thử nghiệm' : 'Chính thức',
          getCaptureSourceLabel(s),
          f?.liveness_verified ? 'Đã xoay xác thực' : 'Chưa xoay',
          formatTimestampVietnam(s.created_at),
          s.work_date,
          formatSessionLabel(s.session),
          classMap.get(s.class_id)?.name ?? 'Lớp đã xóa',
          f?.color_primary_label ?? f?.dominant_color_label ?? '',
          f ? formatColorSummary(f) : '',
          Math.round((f?.color_coverage ?? f?.dominant_color_ratio ?? 0) * 100),
          f?.shape_tags?.join(' · ') ?? '',
          f?.detail_tags?.join(' · ') ?? '',
          getVerdictLabel(s),
          typeof f?.confidence_score === 'number' ? f.confidence_score : '',
          f?.reject_reason || f?.confidence_note || '',
          warnings.length > 0 ? warnings.join(' · ') : 'Hợp lệ',
          statusLabel(s.status),
        ]
          .map(csvCell)
          .join(',')
      );
    }

    const blob = new Blob(['\uFEFF' + lines.join('\r\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const prefix = isTestScope ? 'thu-nghiem' : 'chinh-thuc';
    a.download = `chi-tiet-${prefix}-${filterDate || 'tat-ca'}-${filterSession}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Class CRUD handlers
  const handleAddClass = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = newClassName.trim();
    const maxNum = Math.round(Number(newClassMax));
    if (!trimmed) {
      showNotice('err', 'Vui lòng nhập tên lớp.');
      return;
    }
    if (!Number.isFinite(maxNum) || maxNum < 1 || maxNum > 200) {
      showNotice('err', 'Sĩ số tối đa phải nằm trong khoảng 1–200.');
      return;
    }

    if (!useRemote) {
      const res = addDemoClass(trimmed, maxNum);
      if (res.error || !res.data) {
        showNotice('err', res.error ?? 'Không thêm được lớp.');
        return;
      }
      setClasses((prev) =>
        [...prev, res.data!].sort((a, b) => a.name.localeCompare(b.name, 'vi'))
      );
      setNewClassName('');
      setNewClassMax('45');
      showNotice('ok', `Đã thêm lớp ${trimmed}.`);
      return;
    }

    if (!supabase) return;
    const { data, error } = await supabase
      .from('classes')
      .insert({ name: trimmed, max_students: maxNum })
      .select('id,name,max_students')
      .limit(1);

    if (error || !data?.[0]) {
      showNotice('err', 'Không thêm được lớp. Có thể tên lớp đã tồn tại.');
      return;
    }

    const inserted = data[0] as SchoolClass;
    setClasses((prev) =>
      [...prev, inserted].sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    );
    setNewClassName('');
    setNewClassMax('45');
    showNotice('ok', `Đã thêm lớp ${trimmed}.`);
  };

  const handleSaveClassEdit = async (id: string) => {
    const trimmed = editClassName.trim();
    const maxNum = Math.round(Number(editClassMax));
    if (!trimmed || !Number.isFinite(maxNum) || maxNum < 1 || maxNum > 200) {
      showNotice('err', 'Tên lớp không được trống và sĩ số tối đa phải từ 1 đến 200.');
      return;
    }

    if (!useRemote) {
      const res = updateDemoClass(id, trimmed, maxNum);
      if (res.error) {
        showNotice('err', res.error);
        return;
      }
      setClasses((prev) =>
        prev
          .map((c) => (c.id === id ? { ...c, name: trimmed, max_students: maxNum } : c))
          .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
      );
      setEditingClassId(null);
      showNotice('ok', `Đã cập nhật lớp ${trimmed}.`);
      return;
    }

    if (!supabase) return;
    const { error } = await supabase
      .from('classes')
      .update({ name: trimmed, max_students: maxNum })
      .eq('id', id);

    if (error) {
      showNotice('err', 'Không cập nhật được thông tin lớp.');
      return;
    }

    setClasses((prev) =>
      prev
        .map((c) => (c.id === id ? { ...c, name: trimmed, max_students: maxNum } : c))
        .sort((a, b) => a.name.localeCompare(b.name, 'vi'))
    );
    setEditingClassId(null);
    showNotice('ok', `Đã cập nhật lớp ${trimmed}.`);
  };

  const handleDeleteClass = async (id: string, name: string) => {
    if (!useRemote) {
      deleteDemoClass(id);
      setClasses((prev) => prev.filter((c) => c.id !== id));
      setAllSubmissions((prev) => prev.filter((s) => s.class_id !== id));
      setConfirmDeleteId(null);
      showNotice('ok', `Đã xóa lớp ${name}.`);
      return;
    }

    if (!supabase) return;
    const { error } = await supabase.from('classes').delete().eq('id', id);
    if (error) {
      showNotice('err', 'Không xóa được lớp lúc này.');
      return;
    }
    setClasses((prev) => prev.filter((c) => c.id !== id));
    setAllSubmissions((prev) => prev.filter((s) => s.class_id !== id));
    setConfirmDeleteId(null);
    showNotice('ok', `Đã xóa lớp ${name}.`);
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();

    const payload: AppSettings = {
      id: 1,
      morning_start: normalizeTimeInput(settingsForm.morning_start, '06:50'),
      morning_end: normalizeTimeInput(settingsForm.morning_end, '09:00'),
      afternoon_start: normalizeTimeInput(settingsForm.afternoon_start, '12:30'),
      afternoon_end: normalizeTimeInput(settingsForm.afternoon_end, '15:25'),
      points_per_cup: Math.max(1, Math.round(Number(settingsForm.points_per_cup) || 1)),
      dup_threshold: Math.max(
        0,
        Math.min(64, Math.round(Number(settingsForm.dup_threshold) || 10))
      ),
      admin_pin: settingsForm.admin_pin.trim() || settings.admin_pin,
    };

    if (parseTimeToMinutes(payload.morning_start) >= parseTimeToMinutes(payload.morning_end)) {
      showNotice('err', 'Giờ bắt đầu ca sáng phải sớm hơn giờ kết thúc ca sáng.');
      return;
    }
    if (parseTimeToMinutes(payload.afternoon_start) >= parseTimeToMinutes(payload.afternoon_end)) {
      showNotice('err', 'Giờ bắt đầu ca chiều phải sớm hơn giờ kết thúc ca chiều.');
      return;
    }
    if (parseTimeToMinutes(payload.morning_end) >= parseTimeToMinutes(payload.afternoon_start)) {
      showNotice('err', 'Ca sáng nên kết thúc trước khi ca chiều bắt đầu.');
      return;
    }

    if (!useRemote) {
      saveDemoSettings(payload);
      setSettings(payload);
      setSettingsForm(payload);
      showNotice('ok', 'Đã lưu cài đặt.');
      return;
    }

    if (!supabase) return;
    setSavingSettings(true);
    try {
      const { data: updatedRows, error } = await supabase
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
        .eq('id', 1)
        .select('id')
        .limit(1);

      if (error || !updatedRows || updatedRows.length === 0) {
        throw new Error('Không thể lưu cài đặt lúc này. Vui lòng thử lại.');
      }

      setSettings(payload);
      setSettingsForm(payload);
      showNotice('ok', 'Đã lưu cài đặt khung giờ, điểm số và mã PIN.');
    } catch (err) {
      showNotice(
        'err',
        err instanceof Error ? err.message : 'Lưu cài đặt thất bại.'
      );
    } finally {
      setSavingSettings(false);
    }
  };

  if (!unlocked) {
    return (
      <div className="max-w-md mx-auto py-8 sm:py-12">
        <section className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
          <div className="space-y-2">
            <div className="flex items-center gap-2 text-slate-900 dark:text-slate-100">
              <Lock className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <h1 className="text-xl font-bold tracking-tight">Khu vực quản lý</h1>
            </div>
            <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
              Nhập mã PIN dành cho thầy cô hoặc ban cán sự để duyệt lượt nộp, quản lý lớp và xuất bảng điểm.
            </p>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div className="space-y-1.5">
              <label
                htmlFor="admin-pin-input"
                className="text-sm font-medium text-slate-800 dark:text-slate-200"
              >
                Mã PIN quản lý
              </label>
              <div className="relative">
                <input
                  id="admin-pin-input"
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  autoComplete="off"
                  value={pinInput}
                  onChange={(e) => {
                    setPinInput(e.target.value);
                    setPinError(null);
                  }}
                  placeholder="Nhập mã PIN..."
                  disabled={loadingSettings}
                  className="w-full min-h-[48px] pl-3.5 pr-12 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-mono text-base focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:opacity-60"
                />
                <button
                  type="button"
                  onClick={() => setShowPin((v) => !v)}
                  aria-label={showPin ? 'Ẩn mã PIN' : 'Hiện mã PIN'}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer"
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {pinError && (
              <p className="text-sm text-red-600 dark:text-red-400">{pinError}</p>
            )}

            <button
              type="submit"
              disabled={loadingSettings || !pinInput.trim()}
              className="w-full min-h-[48px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {loadingSettings ? 'Đang chuẩn bị...' : 'Đăng nhập'}
            </button>
          </form>
        </section>
      </div>
    );
  }

  const tabs: { id: AdminTab; label: string }[] = [
    { id: 'moderation', label: 'Duyệt lượt nộp' },
    { id: 'classes', label: 'Quản lý lớp' },
    { id: 'settings', label: 'Cài đặt' },
  ];

  const totalPending = scopedSubmissions.filter((s) => s.status === 'pending').length;
  const totalApproved = scopedSubmissions.filter((s) => s.status === 'approved').length;
  const totalDup = scopedSubmissions.filter((s) => s.is_duplicate_flag).length;
  const totalReview = scopedSubmissions.filter(
    (s) =>
      s.features?.object_verdict === 'plain_plastic_cup' ||
      s.features?.object_verdict === 'empty_frame' ||
      s.features?.needs_manual_review ||
      s.is_over_quota_flag
  ).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Quản lý thi đua bình nước
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Duyệt lượt nộp, tách riêng dữ liệu chính thức và thử nghiệm, quản lý lớp và xuất bảng điểm.
          </p>
        </div>

        <button
          type="button"
          onClick={handleLock}
          className="min-h-[40px] self-start md:self-auto inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <LogOut className="w-4 h-4" />
          <span>Khóa trang quản lý</span>
        </button>
      </div>

      {/* Main section tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-xl bg-slate-200/70 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 w-fit max-w-full overflow-x-auto">
        {tabs.map((tab) => {
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`min-h-[38px] px-3.5 py-1.5 rounded-lg text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                active
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          role="status"
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            feedback.type === 'ok'
              ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-900 dark:text-emerald-200'
              : 'border-red-200 dark:border-red-900/70 bg-red-50 dark:bg-red-950/30 text-red-900 dark:text-red-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Tab 1: Moderation & Summary */}
      {activeTab === 'moderation' && (
        <div className="space-y-6">
          {/* Official vs Test data scope switcher */}
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDataScope('official');
                  setConfirmClearTest(false);
                }}
                className={`min-h-[40px] px-3.5 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  dataScope === 'official'
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                Dữ liệu chính thức
              </button>
              <button
                type="button"
                onClick={() => {
                  setDataScope('test');
                  setConfirmClearTest(false);
                }}
                className={`min-h-[40px] px-3.5 py-2 rounded-lg text-sm font-medium transition-colors cursor-pointer ${
                  dataScope === 'test'
                    ? 'bg-amber-600 text-white'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                }`}
              >
                Dữ liệu thử nghiệm
                {useRemote && totalTestInCurrentQuery > 0
                  ? ` (${totalTestInCurrentQuery})`
                  : ''}
              </button>
            </div>

            {dataScope === 'test' && (
              <div className="flex flex-wrap items-center gap-2">
                {confirmClearTest ? (
                  <>
                    <span className="text-xs font-medium text-red-700 dark:text-red-300">
                      Xóa hết lượt thử nghiệm?
                    </span>
                    <button
                      type="button"
                      onClick={handleClearAllTestData}
                      disabled={clearingTest}
                      className="min-h-[38px] px-3 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-semibold cursor-pointer"
                    >
                      {clearingTest ? 'Đang xóa...' : 'Xác nhận xóa'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmClearTest(false)}
                      className="min-h-[38px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                    >
                      Hủy
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmClearTest(true)}
                    disabled={scopedSubmissions.length === 0 && !useRemote}
                    className="min-h-[38px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-red-300 dark:border-red-900/70 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium disabled:opacity-50 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Xóa nhanh dữ liệu thử nghiệm</span>
                  </button>
                )}
              </div>
            )}
          </div>

          {!useRemote && dataScope === 'official' && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3 text-sm text-amber-950 dark:text-amber-200">
              Hệ thống chưa sẵn sàng lưu dữ liệu chính thức. Hiện tại bạn có thể xem mục{' '}
              <strong>Dữ liệu thử nghiệm</strong>.
            </div>
          )}

          {dataScope === 'test' && (
            <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50/80 dark:bg-amber-950/35 px-4 py-2.5 text-xs font-medium text-amber-950 dark:text-amber-200">
              Đang xem dữ liệu thử nghiệm — hoàn toàn tách biệt, không tính vào bảng điểm và tệp xuất chính thức.
            </div>
          )}

          {/* Compact KPI row */}
          <dl className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Tổng lượt đang lọc
              </dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {scopedSubmissions.length}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Chờ duyệt / Đã duyệt
              </dt>
              <dd className="mt-1 text-2xl font-bold tabular-nums text-slate-900 dark:text-slate-100">
                {totalPending} <span className="text-base font-normal text-slate-400">/</span>{' '}
                <span className="text-emerald-700 dark:text-emerald-400">{totalApproved}</span>
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Nghi trùng
              </dt>
              <dd
                className={`mt-1 text-2xl font-bold tabular-nums ${
                  totalDup > 0
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {totalDup}
              </dd>
            </div>
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4">
              <dt className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Ly nhựa trơn · Duyệt tay · Vượt sĩ số
              </dt>
              <dd
                className={`mt-1 text-2xl font-bold tabular-nums ${
                  totalReview > 0
                    ? 'text-red-700 dark:text-red-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {totalReview}
              </dd>
            </div>
          </dl>

          {/* Filter bar */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-4 sm:p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="flt-date"
                    className="text-xs font-medium text-slate-600 dark:text-slate-400"
                  >
                    Ngày
                  </label>
                  <button
                    type="button"
                    onClick={() => setFilterDate((prev) => (prev ? '' : todayStr))}
                    className="text-[11px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline cursor-pointer"
                  >
                    {filterDate ? 'Xem tất cả' : 'Về hôm nay'}
                  </button>
                </div>
                <input
                  id="flt-date"
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 tabular-nums"
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="flt-session"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Ca thi đua
                </label>
                <select
                  id="flt-session"
                  value={filterSession}
                  onChange={(e) => setFilterSession(e.target.value as 'all' | SessionType)}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="all">Tất cả các ca</option>
                  <option value="morning">Ca sáng</option>
                  <option value="afternoon">Ca chiều</option>
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="flt-class"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Lớp
                </label>
                <select
                  id="flt-class"
                  value={filterClassId}
                  onChange={(e) => setFilterClassId(e.target.value)}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="all">Tất cả các lớp</option>
                  {classes.map((c) => (
                    <option key={c.id} value={c.id}>
                      Lớp {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="flt-status"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Trạng thái duyệt
                </label>
                <select
                  id="flt-status"
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value as 'all' | SubmissionStatus)}
                  className="w-full min-h-[42px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                >
                  <option value="all">Tất cả</option>
                  <option value="pending">Chờ duyệt</option>
                  <option value="approved">Đã duyệt</option>
                  <option value="rejected">Từ chối</option>
                </select>
              </div>

              <div className="flex items-end gap-2">
                <button
                  type="button"
                  onClick={loadAdminData}
                  disabled={loadingData}
                  className="min-h-[42px] flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
                  <span>Tải lại</span>
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={summaryRows.length === 0}
                  className="min-h-[42px] flex-1 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 dark:disabled:bg-slate-800 disabled:text-slate-500 text-white text-sm font-medium whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
                >
                  <Download className="w-4 h-4" />
                  <span>Xuất CSV</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={flaggedOnly}
                  onChange={(e) => setFlaggedOnly(e.target.checked)}
                  className="w-4 h-4 rounded accent-amber-600"
                />
                <span>Chỉ hiện các lượt cần chú ý (nghi trùng, ly nhựa trơn, duyệt tay, vượt sĩ số)</span>
              </label>

              <button
                type="button"
                onClick={handleExportDetailCsv}
                disabled={filteredSubmissions.length === 0}
                className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Xuất chi tiết từng lượt</span>
              </button>
            </div>
          </section>

          {/* Summary table */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Tổng hợp theo lớp &amp; ca ({isTestScope ? 'Thử nghiệm' : 'Chính thức'})
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {summaryRows.length} dòng
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4 whitespace-nowrap">Lớp</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Ca</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Tổng / Sĩ số</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Đã duyệt</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Chờ duyệt</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Từ chối</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Lưu ý</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Điểm</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {summaryRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-8 px-4 text-center text-slate-500 dark:text-slate-400"
                      >
                        Chưa có dữ liệu trong bộ lọc hiện tại.
                      </td>
                    </tr>
                  ) : (
                    summaryRows.map((row) => {
                      const activeCount = row.approved + row.pending;
                      const hasWarning =
                        row.dupCount > 0 ||
                        row.cupCount > 0 ||
                        row.manualCount > 0 ||
                        row.overQuotaCount > 0 ||
                        activeCount > row.maxStudents;
                      return (
                        <tr
                          key={row.key}
                          className={
                            hasWarning
                              ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/80 dark:hover:bg-amber-950/25'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="py-2.5 px-4 font-semibold text-slate-900 dark:text-slate-100 whitespace-nowrap">
                            {row.className}
                          </td>
                          <td className="py-2.5 px-4 text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {formatSessionLabel(row.session)}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums whitespace-nowrap text-slate-900 dark:text-slate-100">
                            {activeCount} / {row.maxStudents}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                            {row.approved}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                            {row.pending}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono tabular-nums text-red-600 dark:text-red-400">
                            {row.rejected}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            {!hasWarning ? (
                              <span className="text-xs text-slate-400 dark:text-slate-500">
                                Không
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-800 dark:text-amber-300">
                                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                <span>
                                  {[
                                    row.dupCount > 0 ? `${row.dupCount} nghi trùng` : null,
                                    row.cupCount > 0 ? `${row.cupCount} ly nhựa/trống` : null,
                                    row.manualCount > 0 ? `${row.manualCount} duyệt tay` : null,
                                    row.overQuotaCount > 0 || activeCount > row.maxStudents
                                      ? `vượt sĩ số (${row.overQuotaCount})`
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </span>
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right font-mono font-bold tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                            {row.points}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Individual submissions moderation table */}
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                  Danh sách từng lượt nộp
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  · {filteredSubmissions.length} lượt
                </span>
              </div>

              {validPendingIds.length > 0 && (
                <button
                  type="button"
                  onClick={handleBulkApproveValid}
                  disabled={bulkApproving}
                  className="min-h-[36px] inline-flex items-center gap-1.5 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-medium whitespace-nowrap cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>
                    {bulkApproving
                      ? 'Đang duyệt...'
                      : `Duyệt nhanh ${validPendingIds.length} lượt hợp lệ`}
                  </span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4 whitespace-nowrap">Thời gian</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Lớp · Ca</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Nguồn ảnh</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Màu sắc</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Dáng bình &amp; chi tiết</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Gợi ý kiểm tra</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Trạng thái</th>
                    <th className="py-2.5 px-4 text-right whitespace-nowrap">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredSubmissions.length === 0 ? (
                    <tr>
                      <td
                        colSpan={8}
                        className="py-8 px-4 text-center text-slate-500 dark:text-slate-400"
                      >
                        Không có lượt ghi nhận phù hợp bộ lọc.
                      </td>
                    </tr>
                  ) : (
                    filteredSubmissions.map((item) => {
                      const clsName = classMap.get(item.class_id)?.name ?? '—';
                      const f = item.features;
                      const warnings = getWarningLabels(item);
                      const hasWarning = warnings.length > 0;
                      const colorHex = f?.color_primary_hex ?? f?.dominant_color_hex ?? '#94a3b8';
                      const colorText = f ? formatColorSummary(f) : '—';
                      const colorPct = Math.round(
                        (f?.color_coverage ?? f?.dominant_color_ratio ?? 0) * 100
                      );
                      const shapeText =
                        f?.shape_tags && f.shape_tags.length > 0
                          ? f.shape_tags.join(' · ')
                          : '—';
                      const ratioText = (f?.bbox_ratio ?? f?.aspect_ratio ?? 0).toFixed(2);
                      const detailText =
                        f?.detail_tags && f.detail_tags.length > 0
                          ? f.detail_tags.join(' · ')
                          : '';
                      const reasonsTitle = f?.review_reasons?.join(', ') || undefined;

                      return (
                        <tr
                          key={item.id}
                          className={
                            hasWarning
                              ? 'bg-amber-50/40 dark:bg-amber-950/15 hover:bg-amber-50/70 dark:hover:bg-amber-950/25'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                          }
                        >
                          <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-700 dark:text-slate-300 whitespace-nowrap">
                            {formatTimestampVietnam(item.created_at)}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <span className="font-semibold text-slate-900 dark:text-slate-100">
                              {clsName}
                            </span>
                            <span className="text-slate-400 mx-1.5" aria-hidden="true">
                              ·
                            </span>
                            <span className="text-slate-600 dark:text-slate-400">
                              {formatSessionLabel(item.session)}
                            </span>
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap text-xs">
                            <div className="flex flex-col gap-0.5">
                              <span
                                className={
                                  item.features?.capture_source === 'file_upload'
                                    ? 'font-medium text-amber-800 dark:text-amber-300'
                                    : item.features?.capture_source === 'camera_stream'
                                    ? 'font-medium text-emerald-700 dark:text-emerald-400'
                                    : 'text-slate-400 dark:text-slate-500'
                                }
                              >
                                {getCaptureSourceLabel(item)}
                              </span>
                              {item.features?.liveness_verified === true && (
                                <span className="text-[11px] text-emerald-700 dark:text-emerald-400">
                                  Đã xoay xác thực
                                </span>
                              )}
                              {item.features?.liveness_verified === false && (
                                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                  Chưa xoay
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="flex items-center gap-2 text-xs text-slate-800 dark:text-slate-200">
                              <span
                                aria-hidden="true"
                                className="w-3 h-3 rounded-xs border border-black/15 dark:border-white/20 shrink-0"
                                style={{ backgroundColor: colorHex }}
                              />
                              <span className="font-medium">{colorText}</span>
                              <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                ({colorPct}%)
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="text-xs text-slate-800 dark:text-slate-200">
                              <span>{shapeText}</span>
                              <span className="text-slate-400 mx-1.5" aria-hidden="true">
                                ·
                              </span>
                              <span className="font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                                {ratioText}
                              </span>
                            </div>
                            {detailText && (
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                {detailText}
                              </div>
                            )}
                          </td>
                          <td
                            className="py-2.5 px-4 whitespace-nowrap text-xs"
                            title={reasonsTitle || f?.confidence_note || undefined}
                          >
                            {!hasWarning ? (
                              <div className="flex flex-col gap-0.5">
                                <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                                  {f?.has_handle_hint ? 'Hợp lệ (có quai)' : 'Hợp lệ'}
                                </span>
                                {f?.confidence_note && (
                                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                                    {f.confidence_note}
                                  </span>
                                )}
                              </div>
                            ) : (
                              <div className="flex flex-col gap-0.5">
                                <span className="inline-flex items-center gap-1 font-medium text-amber-800 dark:text-amber-300">
                                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                                  <span>{warnings.join(' · ')}</span>
                                </span>
                                {(f?.reject_reason || f?.confidence_note) && (
                                  <span className="text-[11px] text-amber-900/75 dark:text-amber-300/80">
                                    {f?.reject_reason || f?.confidence_note}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap text-xs font-medium">
                            <div className="flex flex-col gap-0.5">
                              <span
                                className={
                                  item.status === 'approved'
                                    ? 'text-emerald-700 dark:text-emerald-400'
                                    : item.status === 'rejected'
                                    ? 'text-red-600 dark:text-red-400'
                                    : 'text-slate-700 dark:text-slate-300'
                                }
                              >
                                {item.status === 'approved' && f?.auto_approved
                                  ? 'Đã duyệt (tự động)'
                                  : statusLabel(item.status)}
                              </span>
                              {typeof f?.confidence_score === 'number' && (
                                <span className="text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                  Tin cậy: {f.confidence_score}%
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              {item.status !== 'approved' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStatus(item.id, 'approved')}
                                  className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>Duyệt</span>
                                </button>
                              )}
                              {item.status !== 'rejected' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStatus(item.id, 'rejected')}
                                  className="min-h-[34px] inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 text-xs font-medium cursor-pointer"
                                >
                                  <X className="w-3.5 h-3.5" />
                                  <span>Từ chối</span>
                                </button>
                              )}
                              {item.status !== 'pending' && (
                                <button
                                  type="button"
                                  onClick={() => handleUpdateStatus(item.id, 'pending')}
                                  title="Đưa về Chờ duyệt"
                                  aria-label="Đưa về Chờ duyệt"
                                  className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                >
                                  <RotateCcw className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {confirmDeleteSubId === item.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteSubmission(item.id)}
                                    className="min-h-[34px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium cursor-pointer"
                                  >
                                    Xác nhận
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteSubId(null)}
                                    className="min-h-[34px] px-2 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                                  >
                                    Hủy
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSubId(item.id)}
                                  title="Xóa lượt nộp"
                                  aria-label="Xóa lượt nộp"
                                  className="min-h-[34px] min-w-[34px] inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:border-red-300 dark:hover:border-red-800 cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Tab 2: Classes CRUD */}
      {activeTab === 'classes' && (
        <div className="space-y-6">
          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100 mb-4">
              Thêm lớp mới
            </h2>
            <form
              onSubmit={handleAddClass}
              className="grid grid-cols-1 sm:grid-cols-12 gap-3 items-end"
            >
              <div className="sm:col-span-6 space-y-1">
                <label
                  htmlFor="new-class-name"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Tên lớp (vd: 6A1, 10A2)
                </label>
                <input
                  id="new-class-name"
                  type="text"
                  value={newClassName}
                  onChange={(e) => setNewClassName(e.target.value)}
                  placeholder="Ví dụ: 9A2"
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-3 space-y-1">
                <label
                  htmlFor="new-class-max"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Sĩ số tối đa
                </label>
                <input
                  id="new-class-max"
                  type="number"
                  min={1}
                  max={200}
                  value={newClassMax}
                  onChange={(e) => setNewClassMax(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="sm:col-span-3">
                <button
                  type="submit"
                  className="w-full min-h-[44px] inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-medium cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  <span>Thêm lớp</span>
                </button>
              </div>
            </form>
          </section>

          <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
            <div className="px-4 sm:px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Danh sách lớp hiện tại
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                {classes.length} lớp
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 dark:bg-slate-950/60 text-xs font-semibold text-slate-600 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="py-2.5 px-4">Tên lớp</th>
                    <th className="py-2.5 px-4 text-right">Sĩ số tối đa</th>
                    <th className="py-2.5 px-4 text-right">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {classes.length === 0 ? (
                    <tr>
                      <td
                        colSpan={3}
                        className="py-8 px-4 text-center text-slate-500 dark:text-slate-400"
                      >
                        Chưa có lớp nào. Hãy thêm lớp ở biểu mẫu phía trên.
                      </td>
                    </tr>
                  ) : (
                    classes.map((cls) => {
                      const isEditing = editingClassId === cls.id;
                      const isConfirmingDelete = confirmDeleteId === cls.id;
                      return (
                        <tr key={cls.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                          <td className="py-2.5 px-4">
                            {isEditing ? (
                              <input
                                type="text"
                                value={editClassName}
                                onChange={(e) => setEditClassName(e.target.value)}
                                className="min-h-[36px] w-full max-w-[200px] px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                              />
                            ) : (
                              <span className="font-semibold text-slate-900 dark:text-slate-100">
                                {cls.name}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 text-right">
                            {isEditing ? (
                              <input
                                type="number"
                                min={1}
                                max={200}
                                value={editClassMax}
                                onChange={(e) => setEditClassMax(e.target.value)}
                                className="min-h-[36px] w-24 px-2.5 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono tabular-nums text-right"
                              />
                            ) : (
                              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                                {cls.max_students}
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-4 whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              {isEditing ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleSaveClassEdit(cls.id)}
                                    className="min-h-[34px] px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium cursor-pointer"
                                  >
                                    Lưu
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setEditingClassId(null)}
                                    className="min-h-[34px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                                  >
                                    Hủy
                                  </button>
                                </>
                              ) : isConfirmingDelete ? (
                                <>
                                  <span className="text-xs text-red-700 dark:text-red-300 mr-1">
                                    Xóa cả lượt nộp?
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleDeleteClass(cls.id, cls.name)}
                                    className="min-h-[34px] px-2.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-medium cursor-pointer"
                                  >
                                    Xác nhận xóa
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(null)}
                                    className="min-h-[34px] px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 cursor-pointer"
                                  >
                                    Hủy
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingClassId(cls.id);
                                      setEditClassName(cls.name);
                                      setEditClassMax(String(cls.max_students));
                                      setConfirmDeleteId(null);
                                    }}
                                    className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    <span>Sửa</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteId(cls.id)}
                                    className="min-h-[34px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-red-200 dark:border-red-900/70 text-xs font-medium text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    <span>Xóa</span>
                                  </button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* Tab 3: Business Settings only */}
      {activeTab === 'settings' && (
        <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 max-w-2xl">
          <form onSubmit={handleSaveSettings} className="space-y-6">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                Cài đặt thi đua
              </h2>
              <p className="text-sm text-slate-600 dark:text-slate-400">
                Thay đổi có hiệu lực ngay trên trang học sinh theo giờ Việt Nam.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1">
                <label
                  htmlFor="m-start"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Ca sáng — Bắt đầu
                </label>
                <input
                  id="m-start"
                  type="time"
                  value={settingsForm.morning_start.slice(0, 5)}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, morning_start: e.target.value }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="m-end"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Ca sáng — Kết thúc
                </label>
                <input
                  id="m-end"
                  type="time"
                  value={settingsForm.morning_end.slice(0, 5)}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, morning_end: e.target.value }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="a-start"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Ca chiều — Bắt đầu
                </label>
                <input
                  id="a-start"
                  type="time"
                  value={settingsForm.afternoon_start.slice(0, 5)}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, afternoon_start: e.target.value }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="a-end"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Ca chiều — Kết thúc
                </label>
                <input
                  id="a-end"
                  type="time"
                  value={settingsForm.afternoon_end.slice(0, 5)}
                  onChange={(e) =>
                    setSettingsForm((p) => ({ ...p, afternoon_end: e.target.value }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
              <div className="space-y-1">
                <label
                  htmlFor="points-per-cup"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Điểm mỗi lượt được duyệt
                </label>
                <input
                  id="points-per-cup"
                  type="number"
                  min={1}
                  max={100}
                  value={settingsForm.points_per_cup}
                  onChange={(e) =>
                    setSettingsForm((p) => ({
                      ...p,
                      points_per_cup: Number(e.target.value),
                    }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100"
                />
              </div>
              <div className="space-y-1">
                <label
                  htmlFor="dup-threshold"
                  className="text-xs font-medium text-slate-600 dark:text-slate-400"
                >
                  Độ nhạy phát hiện trùng (0–64)
                </label>
                <input
                  id="dup-threshold"
                  type="number"
                  min={0}
                  max={64}
                  value={settingsForm.dup_threshold}
                  onChange={(e) =>
                    setSettingsForm((p) => ({
                      ...p,
                      dup_threshold: Number(e.target.value),
                    }))
                  }
                  className="w-full min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm tabular-nums text-slate-900 dark:text-slate-100"
                />
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Mức gợi ý: 8–12. Số càng lớn sẽ nhắc nghi trùng càng chặt.
                </p>
              </div>
            </div>

            <div className="space-y-1 pt-2 border-t border-slate-200 dark:border-slate-800">
              <label
                htmlFor="new-admin-pin"
                className="text-xs font-medium text-slate-600 dark:text-slate-400"
              >
                Mã PIN quản lý
              </label>
              <input
                id="new-admin-pin"
                type="text"
                value={settingsForm.admin_pin}
                onChange={(e) =>
                  setSettingsForm((p) => ({ ...p, admin_pin: e.target.value }))
                }
                className="w-full max-w-xs min-h-[44px] px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono text-sm text-slate-900 dark:text-slate-100"
              />
            </div>

            <button
              type="submit"
              disabled={savingSettings}
              className="min-h-[46px] px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-600/50 text-white text-sm font-semibold transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {savingSettings ? 'Đang lưu...' : 'Lưu cài đặt'}
            </button>
          </form>
        </section>
      )}
    </div>
  );
}
