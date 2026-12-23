import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import {
  AlertCircle,
  Camera,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  ExternalLink,
  Loader2,
  RefreshCw,
  RotateCw,
  Upload,
  XCircle,
} from 'lucide-react';
import { APP_CONFIG } from '../config';
import {
  copyTextToClipboard,
  detectBrowserEnv,
  inspectPickedMediaFile,
} from '../lib/browserEnv';
import {
  disposeCanvas,
  fileToModelCanvas,
  loadAiModel,
  predictTwoFrames,
  resetAiPredictLock,
  yieldToUi,
  type AiPredictionResult,
  type ModelLoadStatus,
} from '../lib/aiModel';
import {
  getDemoClasses,
  getDemoSettings,
  getDemoSubmissions,
  insertDemoSubmission,
} from '../lib/demoStore';
import {
  extractBottleSecondaryFeatures,
  findDuplicateByThreeZoneSignature,
  type DominantColorInfo,
  type SecondaryFeatureResult,
} from '../lib/bottleSignature';
import {
  captureGuideFrameCanvas,
  computeCanvasDHash,
  hammingDistanceHex,
  runFramePreCheck,
  type FrameIssueCode,
} from '../lib/frameCheck';
import {
  fetchAppSettings,
  fetchRemoteGradeShifts,
  GRADE_SHIFT_CONFIG_MARKER,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  evaluateClassShift,
  formatSessionLabel,
  formatTimestampVietnam,
  getAllowedSessionForClass,
  getAvailableGrades,
  getDefaultGradeShiftMap,
  getVietnamClock,
  GRADE_SHIFTS_STORAGE_KEY,
  loadGradeShiftMap,
  saveGradeShiftMap,
  type GradeShiftMap,
} from '../lib/time';
import {
  DEFAULT_APP_SETTINGS,
  type AppMode,
  type AppSettings,
  type CaptureSource,
  type SchoolClass,
  type SessionType,
  type SubmissionMetadata,
} from '../types';

const LAST_CLASS_KEY_LIVE = 'eco-bottle-last-class-id';
const LAST_CLASS_KEY_TEST = 'eco-bottle-last-class-id-demo';

// 2 clear discrete phases:
// - Phase 1 (align_front / align_rotate): lightweight framing guide only (NO AI, NO auto-shoot loop)
// - Phase 2 (analyzing): user clicked Capture -> run Teachable Machine AI on both snapshots once
type CapturePhase = 'align_front' | 'align_rotate' | 'analyzing' | 'done';

interface ApprovedOutcome {
  className: string;
  workDate: string;
  session: SessionType;
  points: number;
  confidence: number;
  shot1Confidence?: number;
  shot2Confidence?: number;
  margin: number;
  scores: { binh_ca_nhan: number; khong_hop_le: number };
  bodyBaseRatio?: number;
  zoneColors?: {
    top: string;
    middle: string;
    bottom: string;
  };
  detectedColor?: DominantColorInfo;
  durationMs?: number;
  lightingWarning?: string | null;
  duplicateFlagged?: boolean;
  dupSimilarity?: number;
  outOfShiftSandbox: boolean;
  isSundaySandbox: boolean;
  isTest: boolean;
}

interface RejectedOutcome {
  title: string;
  reason: string;
  confidence?: number;
  shot1Confidence?: number;
  shot2Confidence?: number;
  margin?: number;
  scores?: { binh_ca_nhan: number; khong_hop_le: number };
  detectedColor?: DominantColorInfo;
  durationMs?: number;
  lightingWarning?: string | null;
}

interface OutcomeMetricsBlockProps {
  tone: 'approved' | 'rejected';
  showDebug: boolean;
  shot1Confidence?: number;
  shot2Confidence?: number;
  scores?: { binh_ca_nhan: number; khong_hop_le: number };
  margin?: number;
  detectedColor?: DominantColorInfo;
  durationMs?: number;
}

function OutcomeMetricsBlock({
  tone,
  showDebug,
  shot1Confidence,
  shot2Confidence,
  scores,
  margin,
  detectedColor,
  durationMs,
}: OutcomeMetricsBlockProps) {
  const hasShots =
    typeof shot1Confidence === 'number' && typeof shot2Confidence === 'number';
  const hasScores = Boolean(scores);
  const hasColor = showDebug && Boolean(detectedColor);
  const hasPerf = showDebug && typeof durationMs === 'number';

  if (!hasShots && !hasScores && !hasColor && !hasPerf) {
    return null;
  }

  const surfaceClass =
    tone === 'approved'
      ? 'border-sky-200/80 bg-white/75 text-sky-950'
      : 'border-rose-200/80 bg-white/75 text-rose-950';
  const labelClass = tone === 'approved' ? 'text-sky-700/85' : 'text-rose-700/85';
  const dotClass = tone === 'approved' ? 'text-sky-300' : 'text-rose-300';

  const rowClass =
    'whitespace-nowrap tabular-nums text-[clamp(11px,3vw,13px)] leading-snug';

  return (
    <div
      className={`overflow-x-auto rounded-lg border px-3 py-2.5 space-y-1.5 ${surfaceClass}`}
    >
      {hasShots && (
        <div className={rowClass}>
          <span className={labelClass}>Ảnh 1:</span>{' '}
          <span className="font-medium">{Math.round(shot1Confidence * 100)}%</span>
          <span className={`mx-1.5 ${dotClass}`} aria-hidden="true">
            ·
          </span>
          <span className={labelClass}>Ảnh 2:</span>{' '}
          <span className="font-medium">{Math.round(shot2Confidence * 100)}%</span>
        </div>
      )}

      {scores && (
        <div className={rowClass}>
          <span className={labelClass}>Bình cá nhân:</span>{' '}
          <span className="font-medium">{Math.round(scores.binh_ca_nhan * 100)}%</span>
          <span className={`mx-1.5 ${dotClass}`} aria-hidden="true">
            ·
          </span>
          <span className={labelClass}>Không hợp lệ:</span>{' '}
          <span className="font-medium">{Math.round(scores.khong_hop_le * 100)}%</span>
          {typeof margin === 'number' && (
            <>
              <span className={`mx-1.5 ${dotClass}`} aria-hidden="true">
                ·
              </span>
              <span className={labelClass}>Chênh lệch:</span>{' '}
              <span className="font-medium">{Math.round(margin * 100)}%</span>
            </>
          )}
        </div>
      )}

      {hasColor && detectedColor && (
        <>
          <div className={rowClass}>
            <span className={labelClass}>Màu dự đoán:</span>{' '}
            <span className="font-semibold">{detectedColor.name}</span>{' '}
            <span className={labelClass}>
              ({Math.round(detectedColor.confidence * 100)}%)
            </span>
          </div>
          <div className={rowClass}>
            <span className={labelClass}>LAB:</span>{' '}
            <span className="font-medium">
              ({detectedColor.lab.L}, {detectedColor.lab.a}, {detectedColor.lab.b})
            </span>
          </div>
          <div className={rowClass}>
            <span className={labelClass}>HSV:</span>{' '}
            <span className="font-medium">
              ({detectedColor.hsv.h}°, {Math.round(detectedColor.hsv.s * 100)}%,{' '}
              {Math.round(detectedColor.hsv.v * 100)}%)
            </span>
          </div>
        </>
      )}

      {hasPerf && typeof durationMs === 'number' && (
        <div className={rowClass}>
          <span className={labelClass}>Hiệu năng:</span>{' '}
          <span className="font-medium">{durationMs}ms</span>
        </div>
      )}
    </div>
  );
}

interface StudentViewProps {
  mode: AppMode;
}

export function StudentView({ mode }: StudentViewProps) {
  const isTest = mode === 'demo';
  const useRemote = !isTest && isSupabaseConfigured && Boolean(supabase);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [gradeShifts, setGradeShifts] = useState<GradeShiftMap>(() =>
    useRemote ? getDefaultGradeShiftMap() : loadGradeShiftMap()
  );
  const [shiftSyncedAt, setShiftSyncedAt] = useState<string | null>(null);
  const [configVersion, setConfigVersion] = useState<number>(0);
  const configVersionRef = useRef<number>(0);
  const hasLoadedInitialConfigRef = useRef<boolean>(false);
  const configToastTimerRef = useRef<number | null>(null);
  const [configUpdateNotice, setConfigUpdateNotice] = useState<string | null>(null);
  const [usingOfflineCache, setUsingOfflineCache] = useState<boolean>(false);
  const [shiftSyncSource, setShiftSyncSource] = useState<
    'app_settings' | 'submissions_fallback' | 'default' | 'demo'
  >(useRemote ? 'default' : 'demo');
  const [syncingConfig, setSyncingConfig] = useState(false);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => getVietnamClock());
  const refreshTodayRef = useRef<() => void>(() => {});

  // AI Model loading state (only runs prediction in Phase 2 after user taps Capture)
  const [modelStatus, setModelStatus] = useState<ModelLoadStatus>('idle');
  const [modelError, setModelError] = useState<string | null>(null);

  // Browser environment detection (Zalo In-App Browser on Android/iOS)
  const browserEnv = useMemo(() => detectBrowserEnv(), []);

  // Camera state
  const cameraViewportRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraFallbackActive, setCameraFallbackActive] = useState(false);
  const [zaloCameraWarning, setZaloCameraWarning] = useState(false);
  const [zaloOpenHint, setZaloOpenHint] = useState<string | null>(null);
  const [copiedShareLink, setCopiedShareLink] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  // Safe 2-shot still-photo fallback state (NO capture="environment" / NO camcorder mode)
  const fallbackFileInputRef = useRef<HTMLInputElement | null>(null);
  const fallbackFrontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const fallbackFrontDHashRef = useRef<string | null>(null);
  const [fallbackStep, setFallbackStep] = useState<'front' | 'rotate'>('front');
  const [fallbackFrontPreview, setFallbackFrontPreview] = useState<string | null>(null);
  const [fallbackBusy, setFallbackBusy] = useState(false);

  // Phase 1 lightweight object-in-frame indicator state (no auto-capture!)
  const [phase, setPhase] = useState<CapturePhase>('align_front');
  const [frameCode, setFrameCode] = useState<FrameIssueCode>('empty');
  const [frameMessage, setFrameMessage] = useState('Đưa bình vào trong khung hình');
  const [lightingWarning, setLightingWarning] = useState<string | null>(null);
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);
  const [shotStatusNote, setShotStatusNote] = useState<string | null>(null);

  // Captured discrete snapshots
  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontDHashRef = useRef<string | null>(null);
  const frontLightingWarningRef = useRef<string | null>(null);
  const captureStartedAtRef = useRef<number | null>(null);
  const [frontCapturedPreview, setFrontCapturedPreview] = useState<string | null>(null);
  const prevSigRef = useRef<Float32Array | null>(null);
  const frozenTicksRef = useRef(0);

  // Sandbox optional 2-photo upload (completely absent/blocked in Production)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingUploadFront, setPendingUploadFront] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Outcomes & state
  const capturingRef = useRef(false);
  const [isCapturing, setIsCapturing] = useState(false);
  const processingRef = useRef(false);
  const [processing, setProcessing] = useState(false);
  const captureAbortRef = useRef<AbortController | null>(null);
  const resetTimerRef = useRef<number | null>(null);
  const [approvedOutcome, setApprovedOutcome] = useState<ApprovedOutcome | null>(null);
  const [rejectedOutcome, setRejectedOutcome] = useState<RejectedOutcome | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [classTodayCount, setClassTodayCount] = useState<number>(0);

  // Live Vietnam clock
  useEffect(() => {
    const id = window.setInterval(() => {
      setClock(getVietnamClock());
    }, 1000);
    return () => window.clearInterval(id);
  }, []);

  // Keep grade shift preferences synced via localStorage ONLY in Sandbox (demo) mode;
  // Live mode strictly trusts Supabase as the single source of truth.
  useEffect(() => {
    if (useRemote) return;
    const sync = () => setGradeShifts(loadGradeShiftMap());
    const onStorage = (e: StorageEvent) => {
      if (e.key === GRADE_SHIFTS_STORAGE_KEY) sync();
    };
    window.addEventListener('eco-grade-shifts-updated', sync);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('eco-grade-shifts-updated', sync);
      window.removeEventListener('storage', onStorage);
    };
  }, [useRemote]);

  useEffect(() => {
    return () => {
      if (configToastTimerRef.current !== null) {
        window.clearTimeout(configToastTimerRef.current);
      }
    };
  }, []);

  // Cooldown timer
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setTimeout(() => setCooldownSec((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldownSec]);

  // Preload + warm-up Teachable Machine model once (singleton) as soon as camera screen initializes
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const startLoadModel = useCallback(() => {
    setModelError(null);
    loadAiModel((status, err) => {
      if (!mountedRef.current) return;
      setModelStatus(status);
      if (err) setModelError(err);
    }).catch(() => {
      // Error state handled via callback
    });
  }, []);

  useEffect(() => {
    startLoadModel();
  }, [startLoadModel]);

  // Always fetch fresh settings, grade shifts, and classes from Supabase (no stale localStorage lock)
  const syncRemoteConfig = useCallback(
    async (options?: { initial?: boolean; silent?: boolean }) => {
      const initial = Boolean(options?.initial);
      const silent = Boolean(options?.silent);

      if (initial) setLoadingInit(true);
      if (!silent) setSyncingConfig(true);
      if (!silent) setInitError(null);

      try {
        const storageKey = isTest ? LAST_CLASS_KEY_TEST : LAST_CLASS_KEY_LIVE;
        const savedId = (() => {
          try {
            return localStorage.getItem(storageKey) ?? '';
          } catch {
            return '';
          }
        })();

        if (!useRemote) {
          const demoSettings = getDemoSettings();
          const demoClasses = getDemoClasses();
          const demoShifts = loadGradeShiftMap();
          setSettings(demoSettings);
          setGradeShifts(demoShifts);
          setShiftSyncSource('demo');
          setShiftSyncedAt(new Date().toISOString());
          setClasses(demoClasses);
          setSelectedClassId((prev) => {
            if (prev && demoClasses.some((c) => c.id === prev)) return prev;
            if (savedId && demoClasses.some((c) => c.id === savedId)) return savedId;
            return demoClasses[0]?.id ?? '';
          });
          return;
        }

        if (!supabase) {
          throw new Error('Chưa cấu hình kết nối Supabase cho Bản chính thức.');
        }

        const [settingsRes, gradeShiftRes, classesRes] = await Promise.all([
          fetchAppSettings({ includePin: false }),
          fetchRemoteGradeShifts(getDefaultGradeShiftMap()),
          supabase
            .from('classes')
            .select('id,name,max_students')
            .order('name', { ascending: true }),
        ]);

        if (settingsRes.data) {
          setSettings({ ...DEFAULT_APP_SETTINGS, ...settingsRes.data });
        }

        if (!gradeShiftRes.error) {
          const prevVersion = configVersionRef.current;
          const nextVersion = gradeShiftRes.configVersion;
          const isNewerRemoteVersion =
            hasLoadedInitialConfigRef.current && nextVersion > 0 && nextVersion > prevVersion;

          setGradeShifts(gradeShiftRes.shifts);
          setShiftSyncSource(gradeShiftRes.source);
          setShiftSyncedAt(gradeShiftRes.updatedAt ?? new Date().toISOString());
          setConfigVersion(nextVersion);
          configVersionRef.current = nextVersion;
          setUsingOfflineCache(Boolean(settingsRes.error));
          hasLoadedInitialConfigRef.current = true;

          // Mirror latest Supabase config into localStorage ONLY as offline fallback cache
          saveGradeShiftMap(gradeShiftRes.shifts);

          if (isNewerRemoteVersion) {
            setConfigUpdateNotice('Đã cập nhật ca học mới từ hệ thống');
            if (configToastTimerRef.current !== null) {
              window.clearTimeout(configToastTimerRef.current);
            }
            configToastTimerRef.current = window.setTimeout(() => {
              setConfigUpdateNotice(null);
            }, 6000);
          }
        } else {
          // True offline / network failure: explicitly fall back to localStorage and inform user clearly
          setGradeShifts(loadGradeShiftMap());
          setUsingOfflineCache(true);
          hasLoadedInitialConfigRef.current = true;
        }

        if (classesRes.error) {
          throw new Error('Không thể tải danh sách lớp từ hệ thống.');
        }
        const rows = (classesRes.data ?? []) as SchoolClass[];
        setClasses(rows);
        setSelectedClassId((prev) => {
          if (prev && rows.some((c) => c.id === prev)) return prev;
          if (savedId && rows.some((c) => c.id === savedId)) return savedId;
          return rows[0]?.id ?? '';
        });
      } catch (err) {
        if (useRemote) {
          setGradeShifts(loadGradeShiftMap());
          setUsingOfflineCache(true);
        }
        if (!silent) {
          setInitError(
            err instanceof Error ? err.message : 'Không thể tải dữ liệu lớp học.'
          );
        }
      } finally {
        if (initial) setLoadingInit(false);
        if (!silent) setSyncingConfig(false);
      }
    },
    [isTest, useRemote]
  );

  useEffect(() => {
    void syncRemoteConfig({ initial: true });
  }, [syncRemoteConfig]);

  // Supabase Realtime + focus/visibility + gentle periodic fallback so phones always get new shifts
  useEffect(() => {
    if (!useRemote || !supabase) return;
    const client = supabase;

    const channel = client
      .channel(`student-sync-${Date.now()}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'app_settings' },
        () => {
          void syncRemoteConfig({ silent: true });
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'classes' },
        () => {
          void syncRemoteConfig({ silent: true });
        }
      )
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'submissions' },
        (payload) => {
          const rec = payload.new as { status?: string; features?: { algorithm?: string } } | null;
          if (
            rec?.status === 'rejected' &&
            rec?.features?.algorithm === GRADE_SHIFT_CONFIG_MARKER
          ) {
            void syncRemoteConfig({ silent: true });
          } else if (rec?.status === 'approved') {
            refreshTodayRef.current();
          }
        }
      )
      .subscribe();

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void syncRemoteConfig({ silent: true });
      }
    };
    const onFocus = () => {
      void syncRemoteConfig({ silent: true });
    };
    // Handle mobile bfcache restore (iOS Safari / Chrome Android)
    const onPageShow = () => {
      void syncRemoteConfig({ silent: true });
    };
    const onOnline = () => {
      void syncRemoteConfig({ silent: true });
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisibility);

    // Fallback poll every 25s in case Realtime isn't enabled on Supabase Dashboard
    const pollId = window.setInterval(() => {
      void syncRemoteConfig({ silent: true });
    }, 25000);

    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.clearInterval(pollId);
      void client.removeChannel(channel);
    };
  }, [useRemote, syncRemoteConfig]);

  useEffect(() => {
    if (!selectedClassId) return;
    try {
      localStorage.setItem(isTest ? LAST_CLASS_KEY_TEST : LAST_CLASS_KEY_LIVE, selectedClassId);
    } catch {
      // Ignore
    }
  }, [isTest, selectedClassId]);

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId]
  );

  const shiftEval = useMemo(
    () => evaluateClassShift(selectedClass?.name ?? '', clock, settings, gradeShifts),
    [selectedClass, clock, settings, gradeShifts]
  );

  const refreshClassTodayCount = useCallback(async () => {
    if (!selectedClassId) {
      setClassTodayCount(0);
      return;
    }
    if (!useRemote) {
      const list = getDemoSubmissions({
        classId: selectedClassId,
        workDate: clock.workDate,
      }).filter((s) => s.status === 'approved');
      setClassTodayCount(list.length);
      return;
    }
    if (!supabase) return;
    const { count } = await supabase
      .from('submissions')
      .select('id', { count: 'exact' })
      .eq('class_id', selectedClassId)
      .eq('work_date', clock.workDate)
      .eq('status', 'approved')
      .limit(1);
    setClassTodayCount(count ?? 0);
  }, [selectedClassId, useRemote, clock.workDate]);

  useEffect(() => {
    refreshTodayRef.current = () => {
      void refreshClassTodayCount();
    };
  }, [refreshClassTodayCount]);

  useEffect(() => {
    void refreshClassTodayCount();
  }, [refreshClassTodayCount]);

  // Block image paste in Production
  useEffect(() => {
    if (isTest) return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          e.preventDefault();
          setSubmitError(
            'Bản chính thức chỉ chấp nhận chụp trực tiếp từ camera, không cho dán ảnh.'
          );
          return;
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isTest]);

  const clearSnapshots = useCallback(() => {
    captureAbortRef.current?.abort();
    captureAbortRef.current = null;
    resetAiPredictLock();
    capturingRef.current = false;
    setIsCapturing(false);
    processingRef.current = false;
    setProcessing(false);
    disposeCanvas(frontCanvasRef.current);
    frontCanvasRef.current = null;
    frontDHashRef.current = null;
    frontLightingWarningRef.current = null;
    captureStartedAtRef.current = null;
    setFrontCapturedPreview(null);
    disposeCanvas(fallbackFrontCanvasRef.current);
    fallbackFrontCanvasRef.current = null;
    fallbackFrontDHashRef.current = null;
    setFallbackFrontPreview(null);
    setFallbackStep('front');
    setFallbackBusy(false);
    prevSigRef.current = null;
    frozenTicksRef.current = 0;
    setPendingUploadFront(null);
    setCaptureNotice(null);
    setShotStatusNote(null);
    setLightingWarning(null);
    setFrameCode('empty');
    setFrameMessage('Đưa bình vào trong khung hình');
    setPhase('align_front');
  }, []);

  const stopCamera = useCallback(() => {
    if (resetTimerRef.current !== null) {
      window.clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
      stopCamera();
      clearSnapshots();
    };
  }, [stopCamera, clearSnapshots]);

  const handleCopyShareLink = useCallback(async () => {
    const ok = await copyTextToClipboard(APP_CONFIG.OFFICIAL_SHARE_URL);
    if (ok) {
      setCopiedShareLink(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedShareLink(false);
      }, 2500);
    }
  }, []);

  const handleOpenInExternalBrowser = useCallback(async () => {
    const targetUrl = APP_CONFIG.OFFICIAL_SHARE_URL;
    // Always copy first so even if Zalo blocks external intent, the link is ready to paste
    const copied = await copyTextToClipboard(targetUrl);
    if (copied) {
      setCopiedShareLink(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        setCopiedShareLink(false);
      }, 2500);
    }

    if (browserEnv.isAndroid) {
      setZaloOpenHint(
        'Đang yêu cầu mở bằng Chrome. Nếu Zalo không tự chuyển, hãy bấm dấu ⋮ góc trên → Mở bằng trình duyệt hoặc dán link đã sao chép.'
      );
      try {
        const cleanUrl = targetUrl.replace(/^https?:\/\//, '');
        window.location.href = `intent://${cleanUrl}#Intent;scheme=https;package=com.android.chrome;end`;
      } catch {
        // Fallback copy hint already shown above
      }
      return;
    }

    setZaloOpenHint(
      `Đã sao chép link! Trên Zalo ${browserEnv.isIOS ? 'iOS' : ''}, hãy bấm dấu ⋮ góc trên → Mở bằng ${browserEnv.recommendedBrowser} hoặc dán link vào ${browserEnv.recommendedBrowser}.`
    );
  }, [browserEnv]);

  // Prevent accidental pinch-zoom / gesture-zoom on camera viewport in Zalo WKWebView & mobile Safari
  useEffect(() => {
    if (!cameraOpen) return;
    const el = cameraViewportRef.current;
    if (!el) return;

    const blockPinch = (e: TouchEvent) => {
      if (e.touches.length > 1) {
        e.preventDefault();
      }
    };
    const blockGesture = (e: Event) => {
      e.preventDefault();
    };

    el.addEventListener('touchmove', blockPinch, { passive: false });
    el.addEventListener('gesturestart', blockGesture, { passive: false } as AddEventListenerOptions);
    el.addEventListener('gesturechange', blockGesture, { passive: false } as AddEventListenerOptions);
    return () => {
      el.removeEventListener('touchmove', blockPinch);
      el.removeEventListener('gesturestart', blockGesture as EventListener);
      el.removeEventListener('gesturechange', blockGesture as EventListener);
    };
  }, [cameraOpen]);

  const openCamera = useCallback(async () => {
    setCameraError(null);
    setSubmitError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);
    setUploadError(null);
    setCameraFallbackActive(false);
    setZaloCameraWarning(false);

    if (!selectedClass) {
      setSubmitError('Vui lòng chọn lớp trước khi mở camera.');
      return;
    }

    if (!isTest && !shiftEval.isAllowedNow) {
      setSubmitError(shiftEval.reason ?? 'Hiện chưa đúng ca học của lớp.');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraFallbackActive(true);
      if (browserEnv.isZalo) {
        setZaloCameraWarning(true);
      }
      setCameraError(
        browserEnv.isZalo
          ? 'Trình duyệt Zalo không hỗ trợ mở camera trực tiếp. Bạn có thể chụp bằng chế độ dự phòng bên dưới hoặc mở bằng Chrome/Safari.'
          : 'Trình duyệt không hỗ trợ mở camera trực tiếp. Bạn có thể chụp/chọn ảnh dự phòng bên dưới hoặc dùng Chrome/Safari bản mới.'
      );
      return;
    }

    clearSnapshots();
    setCameraOpen(true);
    setCameraReady(false);

    // Primary constraint uses clean facingMode ideal (no forced dimensions that cause Zalo WebView zoom/mode bugs)
    const attempts: MediaStreamConstraints[] = [
      {
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      },
      {
        video: true,
        audio: false,
      },
    ];

    let stream: MediaStream | null = null;
    let lastError: unknown = null;

    for (const constraints of attempts) {
      try {
        stream = await navigator.mediaDevices.getUserMedia(constraints);
        break;
      } catch (err) {
        lastError = err;
        const name = err instanceof Error ? err.name : '';
        // Permission denied or insecure context -> do not waste time retrying
        if (
          name === 'NotAllowedError' ||
          name === 'PermissionDeniedError' ||
          name === 'SecurityError'
        ) {
          break;
        }
      }
    }

    if (!stream) {
      stopCamera();
      setCameraFallbackActive(true);
      if (browserEnv.isZalo) {
        setZaloCameraWarning(true);
      }
      const errName = lastError instanceof Error ? lastError.name : '';
      const isDenied =
        errName === 'NotAllowedError' ||
        errName === 'PermissionDeniedError' ||
        errName === 'SecurityError';
      setCameraError(
        isDenied
          ? browserEnv.isZalo
            ? `Quyền camera trong Zalo đang bị chặn. Hãy dùng nút chụp ảnh dự phòng bên dưới hoặc mở bằng ${browserEnv.recommendedBrowser}.`
            : 'Bạn đã từ chối quyền camera. Hãy cấp lại quyền trong cài đặt trình duyệt hoặc dùng nút chụp ảnh dự phòng bên dưới.'
          : browserEnv.isZalo
          ? `Không thể khởi động luồng camera trực tiếp trong Zalo. Hãy dùng nút chụp ảnh dự phòng bên dưới hoặc mở bằng ${browserEnv.recommendedBrowser}.`
          : 'Không thể mở camera trực tiếp. Hãy thử lại hoặc dùng nút chụp ảnh dự phòng bên dưới.'
      );
      return;
    }

    streamRef.current = stream;

    // Wait 1 frame if React hasn't attached the <video> ref yet
    let videoEl = videoRef.current;
    if (!videoEl) {
      await yieldToUi();
      videoEl = videoRef.current;
    }

    if (!videoEl) {
      for (const track of stream.getTracks()) track.stop();
      streamRef.current = null;
      stopCamera();
      setCameraFallbackActive(true);
      setCameraError('Không thể gắn luồng camera. Vui lòng dùng nút chụp ảnh dự phòng bên dưới.');
      return;
    }

    try {
      // Required on iOS Zalo WKWebView to prevent fullscreen player takeover / stalled video
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.setAttribute('playsinline', 'true');
      videoEl.setAttribute('webkit-playsinline', 'true');
      videoEl.srcObject = stream;

      if (videoEl.readyState < 1) {
        await new Promise<void>((resolve) => {
          const timer = window.setTimeout(resolve, 4000);
          const onMeta = () => {
            window.clearTimeout(timer);
            videoEl?.removeEventListener('loadedmetadata', onMeta);
            resolve();
          };
          videoEl?.addEventListener('loadedmetadata', onMeta);
        });
      }

      await videoEl.play();

      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        setCameraReady(true);
      } else {
        // Give mobile WebView a short extra tick to emit first decoded frame dimensions
        window.setTimeout(() => {
          const currentVideo = videoRef.current;
          if (currentVideo && currentVideo.videoWidth > 0 && currentVideo.videoHeight > 0) {
            setCameraReady(true);
          } else {
            stopCamera();
            setCameraFallbackActive(true);
            if (browserEnv.isZalo) setZaloCameraWarning(true);
            setCameraError(
              'Camera mở lên nhưng chưa trả về hình ảnh. Bạn hãy dùng nút chụp ảnh dự phòng bên dưới hoặc mở bằng Chrome/Safari.'
            );
          }
        }, 1200);
      }
    } catch {
      stopCamera();
      setCameraFallbackActive(true);
      if (browserEnv.isZalo) setZaloCameraWarning(true);
      setCameraError(
        'Trình duyệt không phát được khung hình camera trực tiếp. Hãy dùng nút chụp ảnh dự phòng bên dưới hoặc mở bằng Chrome/Safari.'
      );
    }
  }, [selectedClass, isTest, shiftEval, clearSnapshots, stopCamera, browserEnv]);

  // Phase 1 ONLY: lightweight near/far framing guide.
  // Never calls AI and never auto-captures!
  useEffect(() => {
    if (!cameraOpen || !cameraReady) return;
    if (phase !== 'align_front' && phase !== 'align_rotate') return;

    const checkOnce = () => {
      const videoEl = videoRef.current;
      if (!videoEl || videoEl.readyState < 2) return;
      const rect = videoEl.getBoundingClientRect();
      const result = runFramePreCheck(
        videoEl,
        rect.width,
        rect.height,
        prevSigRef.current,
        frozenTicksRef.current
      );
      if (result.frameDelta < APP_CONFIG.SCAN_GUIDE.minLiveFrameDelta) {
        frozenTicksRef.current += 1;
      } else {
        frozenTicksRef.current = 0;
      }
      prevSigRef.current = result.signature;
      setFrameCode(result.code);
      setFrameMessage(result.message);
      setLightingWarning(result.lightingWarning);
    };

    checkOnce();
    const id = window.setInterval(checkOnce, APP_CONFIG.SCAN_GUIDE.alignCheckIntervalMs);
    return () => window.clearInterval(id);
  }, [cameraOpen, cameraReady, phase]);

  // Phase 2: Run Teachable Machine AI strictly once on the 2 discrete captured photos
  const runAiOnCapturedPair = useCallback(
    async (
      frontCanvas: HTMLCanvasElement,
      rotateCanvas: HTMLCanvasElement,
      source: CaptureSource,
      frontHash: string,
      rotateHash: string
    ) => {
      if (!selectedClass || processingRef.current) {
        disposeCanvas(frontCanvas);
        disposeCanvas(rotateCanvas);
        return;
      }
      processingRef.current = true;
      const abortController = new AbortController();
      captureAbortRef.current = abortController;
      const activeLightingWarning = frontLightingWarningRef.current ?? lightingWarning;
      const pairStartMs =
        captureStartedAtRef.current ??
        (typeof performance !== 'undefined' ? performance.now() : Date.now());

      setPhase('analyzing');
      setProcessing(true);
      setShotStatusNote('Đang phân tích 2 góc bằng AI...');
      setCaptureNotice(null);

      try {
        // Yield 1 frame so React paints the loading overlay immediately before local analysis & AI
        await yieldToUi();

        if (abortController.signal.aborted) {
          return;
        }

        let prediction: AiPredictionResult;
        let secondary: SecondaryFeatureResult;
        try {
          // Compute local-only perceptual color signature (crop + Gray World WB + CIELAB/HSV) BEFORE disposing canvases
          secondary = extractBottleSecondaryFeatures(frontCanvas);
          prediction = await predictTwoFrames(frontCanvas, rotateCanvas, {
            signal: abortController.signal,
            timeoutMs: APP_CONFIG.AI_PREDICT_TIMEOUT_MS,
          });
        } catch (err) {
          if (abortController.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return;
          }
          stopCamera();
          setRejectedOutcome({
            title: 'Chưa thể chạy AI',
            reason:
              err instanceof Error
                ? err.message
                : 'Lỗi tải hoặc chạy mô hình AI. Vui lòng thử lại.',
            lightingWarning: activeLightingWarning,
          });
          return;
        } finally {
          // STRICT PRIVACY & MEMORY: immediately wipe pixel buffers after inference
          disposeCanvas(frontCanvas);
          disposeCanvas(rotateCanvas);
          frontCanvasRef.current = null;
          setFrontCapturedPreview(null);
        }

        const totalDurationMs = Math.max(
          prediction.durationMs,
          Math.round(
            (typeof performance !== 'undefined' ? performance.now() : Date.now()) - pairStartMs
          )
        );

        // Concise structured log strictly in Sandbox mode
        if (isTest) {
          console.info('[Bình Nước Xanh · Sandbox]', {
            confidence_shot_1: Number(prediction.frontValidConfidence.toFixed(4)),
            confidence_shot_2: Number(prediction.rotateValidConfidence.toFixed(4)),
            detected_color_lab: secondary.dominantColor.lab,
            capture_duration_ms: totalDurationMs,
          });
        }

        const outOfShiftSandbox = isTest && !shiftEval.isAllowedNow;
        const effectiveSession: SessionType =
          shiftEval.activeSession ?? getAllowedSessionForClass(selectedClass.name, gradeShifts);
        const minPct = Math.round(APP_CONFIG.AI_CONFIDENCE_THRESHOLD * 100);
        const minMarginPct = Math.round(APP_CONFIG.AI_MIN_MARGIN * 100);
        const shot1Pct = Math.round(prediction.frontValidConfidence * 100);
        const shot2Pct = Math.round(prediction.rotateValidConfidence * 100);
        const invalidPct = Math.round(prediction.scores.khong_hop_le * 100);
        const marginPct = Math.round(prediction.margin * 100);

        if (!isTest && !shiftEval.isAllowedNow) {
          stopCamera();
          setRejectedOutcome({
            title: 'Ngoài ca ghi nhận',
            reason: shiftEval.reason ?? 'Hiện chưa đúng ca học của lớp.',
            confidence: prediction.confidence,
            shot1Confidence: prediction.frontValidConfidence,
            shot2Confidence: prediction.rotateValidConfidence,
            margin: prediction.margin,
            scores: prediction.scores,
            detectedColor: secondary.dominantColor,
            durationMs: totalDurationMs,
            lightingWarning: activeLightingWarning,
          });
          return;
        }

        // Strict AI 2-class auto-approval: BOTH shots >= 90%, valid label, AND margin >= 25%
        if (!prediction.isValid) {
          stopCamera();
          const lightHint = activeLightingWarning
            ? ' (Lưu ý: ánh sáng yếu / chênh sáng có thể làm giảm điểm — hãy di chuyển tới nơi sáng đều hơn, ngưỡng vẫn giữ 90%.)'
            : '';
          let reason: string;
          if (prediction.rejectReason === 'invalid_label') {
            reason = `Phát hiện vật thể không hợp lệ (${invalidPct}%) — vui lòng đưa rõ bình nước cá nhân vào khung, tránh tay, chân hoặc ly/chai nhựa dùng một lần.${lightHint}`;
          } else if (prediction.rejectReason === 'low_margin') {
            reason = `Chênh lệch 2 nhãn chưa đạt ${minMarginPct}% (hiện tại: ${marginPct}%, ảnh 1: ${shot1Pct}%, ảnh 2: ${shot2Pct}%). Hãy đặt bình rõ ràng vào vùng trung tâm và chụp lại.${lightHint}`;
          } else if (prediction.rejectReason === 'low_confidence_shot1') {
            reason = `Độ tin cậy ảnh 1 chưa đạt ${minPct}% (ảnh 1: ${shot1Pct}%, ảnh 2: ${shot2Pct}%) — vui lòng đưa rõ bình nước vào khung, tránh tay/chân che khuất.${lightHint}`;
          } else if (prediction.rejectReason === 'low_confidence_shot2') {
            reason = `Độ tin cậy ảnh 2 chưa đạt ${minPct}% (ảnh 1: ${shot1Pct}%, ảnh 2: ${shot2Pct}%) — vui lòng xoay rõ bình nước trong khung, tránh tay/chân che khuất.${lightHint}`;
          } else {
            reason = `Độ tin cậy chưa đạt ${minPct}% (ảnh 1: ${shot1Pct}%, ảnh 2: ${shot2Pct}%) — vui lòng đưa rõ bình nước vào khung, tránh tay/chân che khuất.${lightHint}`;
          }
          setRejectedOutcome({
            title: 'Chưa đạt yêu cầu',
            reason,
            confidence: prediction.confidence,
            shot1Confidence: prediction.frontValidConfidence,
            shot2Confidence: prediction.rotateValidConfidence,
            margin: prediction.margin,
            scores: prediction.scores,
            detectedColor: secondary.dominantColor,
            durationMs: totalDurationMs,
            lightingWarning: activeLightingWarning,
          });
          return;
        }

        if (APP_CONFIG.SECONDARY_CHECK.enabled && !secondary.passed) {
          stopCamera();
          setRejectedOutcome({
            title: 'Chưa đạt kiểm tra phụ',
            reason:
              secondary.reason ??
              'Đặc trưng ảnh chưa rõ nét. Hãy đặt bình ngay giữa khung và chụp lại.',
            confidence: prediction.confidence,
            shot1Confidence: prediction.frontValidConfidence,
            shot2Confidence: prediction.rotateValidConfidence,
            margin: prediction.margin,
            scores: prediction.scores,
            detectedColor: secondary.dominantColor,
            durationMs: totalDurationMs,
            lightingWarning: activeLightingWarning,
          });
          return;
        }

        // Layer 3: Duplicate bottle check by 3-zone color signature (same class + session + date UTC+7)
        let isDuplicateFlag = false;
        let dupSimilarity = 0;
        if (APP_CONFIG.DUPLICATE_CHECK.enabled) {
          try {
            let existing: Array<{ id: string; signature?: SubmissionMetadata['color_sig_3zone'] }> = [];
            if (!useRemote) {
              existing = getDemoSubmissions({
                classId: selectedClass.id,
                workDate: clock.workDate,
                session: effectiveSession,
              })
                .filter((s) => s.status === 'approved')
                .map((s) => ({ id: s.id, signature: s.features?.color_sig_3zone }));
            } else if (supabase) {
              const { data: rows } = await supabase
                .from('submissions')
                .select('id,features')
                .eq('class_id', selectedClass.id)
                .eq('work_date', clock.workDate)
                .eq('session', effectiveSession)
                .eq('status', 'approved')
                .limit(200);
              existing = (rows ?? []).map((r) => ({
                id: String(r.id),
                signature: (r.features as SubmissionMetadata | null)?.color_sig_3zone,
              }));
            }

            const dupResult = findDuplicateByThreeZoneSignature(secondary.signature, existing);
            dupSimilarity = dupResult.maxSimilarity;
            if (dupResult.isDuplicate) {
              if (APP_CONFIG.DUPLICATE_CHECK.action === 'block') {
                const simPct = Math.round(dupResult.maxSimilarity * 100);
                stopCamera();
                setRejectedOutcome({
                  title: 'Nghi ngờ trùng bình',
                  reason: `Bình này có màu 3 vùng (nắp / thân / đáy) giống ${simPct}% với một lượt đã ghi nhận của lớp ${selectedClass.name} trong cùng ca hôm nay.`,
                  confidence: prediction.confidence,
                  scores: prediction.scores,
                });
                return;
              }
              isDuplicateFlag = true;
            }
          } catch {
            // Non-blocking fallback if duplicate query fails transiently
          }
        }

        const deviceSource: 'Điện thoại' | 'Máy tính' =
          typeof navigator !== 'undefined' &&
          /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
            ? 'Điện thoại'
            : 'Máy tính';

        const pointsEarned = Math.max(1, settings.points_per_cup || 1);
        const metadata: SubmissionMetadata = {
          algorithm: 'tm-tfjs-v1',
          ai_label: prediction.topLabel,
          ai_confidence: prediction.confidence,
          ai_scores: prediction.scores,
          ai_margin: prediction.margin,
          crop_ratio: APP_CONFIG.CENTER_CROP.widthRatio,
          ai_front_scores: prediction.frontScores,
          ai_rotate_scores: prediction.rotateScores,
          liveness_verified: true,
          secondary_check_passed: secondary.passed,
          body_base_ratio: secondary.bodyToBaseRatio,
          color_sig_3zone: secondary.signature,
          dup_similarity: dupSimilarity > 0 ? Number(dupSimilarity.toFixed(4)) : undefined,
          is_test: isTest,
          out_of_shift_sandbox: outOfShiftSandbox || undefined,
          capture_source: source,
          device_source: deviceSource,
          points: pointsEarned,
          dhash: frontHash,
          dhash_front: frontHash,
          dhash_rotate: rotateHash,
          model_source: prediction.modelSource,
          extracted_at: new Date().toISOString(),
        };

        try {
          if (!useRemote) {
            insertDemoSubmission({
              class_id: selectedClass.id,
              work_date: clock.workDate,
              session: effectiveSession,
              features: metadata,
              is_duplicate_flag: isDuplicateFlag,
            });
          } else if (supabase) {
            const { error } = await supabase.from('submissions').insert({
              class_id: selectedClass.id,
              work_date: clock.workDate,
              session: effectiveSession,
              features: metadata,
              is_duplicate_flag: isDuplicateFlag,
              is_over_quota_flag: false,
              status: 'approved',
            });
            if (error) {
              throw new Error('Không thể lưu điểm lên Supabase. Vui lòng thử lại.');
            }
          }

          const toRgb = (z: { r: number; g: number; b: number }) => `rgb(${z.r}, ${z.g}, ${z.b})`;
          setPhase('done');
          stopCamera();
          setApprovedOutcome({
            className: selectedClass.name,
            workDate: clock.workDate,
            session: effectiveSession,
            points: pointsEarned,
            confidence: prediction.confidence,
            shot1Confidence: prediction.frontValidConfidence,
            shot2Confidence: prediction.rotateValidConfidence,
            margin: prediction.margin,
            scores: prediction.scores,
            bodyBaseRatio: secondary.bodyToBaseRatio,
            zoneColors: {
              top: toRgb(secondary.signature.top),
              middle: toRgb(secondary.signature.middle),
              bottom: toRgb(secondary.signature.bottom),
            },
            detectedColor: secondary.dominantColor,
            durationMs: totalDurationMs,
            lightingWarning: activeLightingWarning,
            duplicateFlagged: isDuplicateFlag,
            dupSimilarity,
            outOfShiftSandbox,
            isSundaySandbox: isTest && shiftEval.isSunday,
            isTest,
          });
          setCooldownSec(
            isTest
              ? APP_CONFIG.SCAN_GUIDE.cooldownSecondsTest
              : APP_CONFIG.SCAN_GUIDE.cooldownSecondsLive
          );
          void refreshClassTodayCount();
        } catch (err) {
          stopCamera();
          setSubmitError(
            err instanceof Error ? err.message : 'Không thể ghi nhận lượt chụp.'
          );
        }
      } finally {
        if (captureAbortRef.current === abortController) {
          captureAbortRef.current = null;
        }
        processingRef.current = false;
        setProcessing(false);
        setShotStatusNote(null);
      }
    },
    [
      selectedClass,
      isTest,
      shiftEval,
      gradeShifts,
      settings.points_per_cup,
      useRemote,
      clock.workDate,
      lightingWarning,
      stopCamera,
      refreshClassTodayCount,
    ]
  );

  // User clicks Shutter Button:
  // Step 1 -> safely captures front view with isCapturing + try/finally -> unlocks Step 2 immediately
  // Step 2 -> safely captures rotated view -> runs Phase 2 AI with timeout & AbortController
  const handleShutterClick = async () => {
    const videoEl = videoRef.current;
    if (
      !videoEl ||
      !cameraReady ||
      capturingRef.current ||
      processing ||
      processingRef.current ||
      modelStatus !== 'ready'
    ) {
      return;
    }

    capturingRef.current = true;
    setIsCapturing(true);
    setCaptureNotice(null);

    // Safety unlock in case a mobile browser ever hangs canvas draw / video frame read
    const safetyUnlockTimer = window.setTimeout(() => {
      capturingRef.current = false;
      setIsCapturing(false);
      setShotStatusNote(null);
    }, 6000);

    try {
      setShotStatusNote(phase === 'align_front' ? 'Đang xử lý ảnh 1...' : 'Đang xử lý ảnh 2...');
      await yieldToUi();

      const liveVideo = videoRef.current;
      if (!liveVideo || liveVideo.readyState < 2) {
        setCaptureNotice('Camera chưa sẵn sàng — hãy chờ 1 giây hoặc bấm Reset camera.');
        return;
      }

      const rect = liveVideo.getBoundingClientRect();
      const check = runFramePreCheck(liveVideo, rect.width, rect.height, prevSigRef.current, 0);
      setFrameCode(check.code);
      setFrameMessage(check.message);
      setLightingWarning(check.lightingWarning);

      if (check.code === 'frozen') {
        setCaptureNotice(check.message);
        return;
      }

      if (phase === 'align_front') {
        let frontCanvas: HTMLCanvasElement | null = null;
        try {
          frontCanvas = captureGuideFrameCanvas(liveVideo, rect.width, rect.height);
          const previewDataUrl = frontCanvas.toDataURL('image/jpeg', 0.6);

          disposeCanvas(frontCanvasRef.current);
          frontCanvasRef.current = frontCanvas;
          frontCanvas = null;
          frontDHashRef.current = check.dhash;
          frontLightingWarningRef.current = check.lightingWarning;
          captureStartedAtRef.current =
            typeof performance !== 'undefined' ? performance.now() : Date.now();
          setFrontCapturedPreview(previewDataUrl);
          setPhase('align_rotate');
          setShotStatusNote('Sẵn sàng chụp góc 2');

          // Ensure mobile browsers didn't silently pause the live video stream after Shot 1
          if (liveVideo.paused) {
            liveVideo.play().catch(() => {
              setCaptureNotice('Luồng camera bị tạm dừng — bấm Reset camera / Chụp lại từ đầu.');
            });
          }
        } catch {
          disposeCanvas(frontCanvas);
          setCaptureNotice('Chưa chụp được ảnh mặt trước, hãy thử lại.');
          setShotStatusNote(null);
        }
        return;
      }

      if (phase === 'align_rotate') {
        const frontCanvas = frontCanvasRef.current;
        const frontHash = frontDHashRef.current;
        if (!frontCanvas || !frontHash) {
          setPhase('align_front');
          setShotStatusNote(null);
          return;
        }

        const diff = hammingDistanceHex(frontHash, check.dhash);
        if (diff < APP_CONFIG.SCAN_GUIDE.rotationMinDiff) {
          setCaptureNotice(
            'Góc chụp còn quá giống ảnh 1 — hãy xoay nhẹ bình khoảng 1/3 vòng rồi bấm chụp lại.'
          );
          setShotStatusNote('Sẵn sàng chụp góc 2');
          return;
        }

        try {
          const rotateCanvas = captureGuideFrameCanvas(liveVideo, rect.width, rect.height);
          // Detach immediately so frontCanvas cannot be double-processed or double-disposed
          frontCanvasRef.current = null;
          void runAiOnCapturedPair(
            frontCanvas,
            rotateCanvas,
            'camera_stream',
            frontHash,
            check.dhash
          );
        } catch {
          setCaptureNotice('Chưa chụp được ảnh góc xoay, hãy thử lại.');
          setShotStatusNote('Sẵn sàng chụp góc 2');
        }
      }
    } finally {
      window.clearTimeout(safetyUnlockTimer);
      capturingRef.current = false;
      setIsCapturing(false);
    }
  };

  // Full camera & capture pipeline reset (always clickable if mobile browser stalls stream after Shot 1)
  const handleResetCameraAndRestart = useCallback(() => {
    stopCamera();
    clearSnapshots();
    setSubmitError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);
    setCameraError(null);
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      void openCamera();
    }, 120);
  }, [stopCamera, clearSnapshots, openCamera]);

  const handleRetakeFront = () => {
    disposeCanvas(frontCanvasRef.current);
    frontCanvasRef.current = null;
    frontDHashRef.current = null;
    frontLightingWarningRef.current = null;
    captureStartedAtRef.current = null;
    setFrontCapturedPreview(null);
    setCaptureNotice(null);
    setShotStatusNote(null);
    setPhase('align_front');
  };

  // Safe fallback picker click: ALWAYS photo mode (NO capture attribute, never camcorder)
  const triggerFallbackPhotoPicker = useCallback(() => {
    const input = fallbackFileInputRef.current;
    if (!input || !selectedClass || modelStatus !== 'ready' || processing || fallbackBusy) return;
    setUploadError(null);
    setSubmitError(null);
    input.removeAttribute('capture');
    input.setAttribute('accept', 'image/jpeg,image/png,image/webp');
    input.value = '';
    input.click();
  }, [selectedClass, modelStatus, processing, fallbackBusy]);

  const handleFallbackRetakeFront = useCallback(() => {
    disposeCanvas(fallbackFrontCanvasRef.current);
    fallbackFrontCanvasRef.current = null;
    fallbackFrontDHashRef.current = null;
    setFallbackFrontPreview(null);
    setFallbackStep('front');
    setUploadError(null);
  }, []);

  const handleFallbackFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !selectedClass || modelStatus !== 'ready' || processing || processingRef.current) {
      return;
    }

    setUploadError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);

    const media = inspectPickedMediaFile(file);
    if (media.isVideo) {
      setZaloCameraWarning(true);
      setUploadError('Vui lòng chụp ảnh tĩnh, không chọn video.');
      return;
    }
    if (!media.ok) {
      setUploadError('Vui lòng chọn ảnh tĩnh định dạng JPG, PNG hoặc WebP.');
      return;
    }

    setFallbackBusy(true);
    let decodedCanvas: HTMLCanvasElement | null = null;
    try {
      decodedCanvas = await fileToModelCanvas(file);
      const dhash = computeCanvasDHash(decodedCanvas);

      if (fallbackStep === 'front' || !fallbackFrontCanvasRef.current) {
        disposeCanvas(fallbackFrontCanvasRef.current);
        fallbackFrontCanvasRef.current = decodedCanvas;
        fallbackFrontDHashRef.current = dhash;
        captureStartedAtRef.current =
          typeof performance !== 'undefined' ? performance.now() : Date.now();
        setFallbackFrontPreview(decodedCanvas.toDataURL('image/jpeg', 0.6));
        decodedCanvas = null;
        setFallbackStep('rotate');
        return;
      }

      const frontHash = fallbackFrontDHashRef.current ?? '';
      if (frontHash && dhash) {
        const diff = hammingDistanceHex(frontHash, dhash);
        if (diff < APP_CONFIG.SCAN_GUIDE.rotationMinDiff) {
          disposeCanvas(decodedCanvas);
          decodedCanvas = null;
          setUploadError(
            'Ảnh 2 còn quá giống ảnh 1 — hãy xoay nhẹ bình khoảng 1/3 vòng rồi chụp/chọn lại ảnh 2.'
          );
          return;
        }
      }

      const frontCanvas = fallbackFrontCanvasRef.current;
      fallbackFrontCanvasRef.current = null;
      const rotateCanvas = decodedCanvas;
      decodedCanvas = null;
      setFallbackFrontPreview(null);
      setFallbackStep('front');
      fallbackFrontDHashRef.current = null;

      await runAiOnCapturedPair(
        frontCanvas,
        rotateCanvas,
        'file_upload',
        frontHash || 'fallback-front',
        dhash || 'fallback-rotate'
      );
    } catch (err) {
      disposeCanvas(decodedCanvas);
      if (browserEnv.isZalo) {
        setZaloCameraWarning(true);
      }
      setUploadError(
        err instanceof Error
          ? err.message
          : 'Không thể giải mã ảnh vừa chụp. Hãy thử chụp lại ở định dạng JPG/PNG.'
      );
    } finally {
      setFallbackBusy(false);
    }
  };

  // Sandbox-only 2-photo upload test
  const processUploadedFile = async (file: File) => {
    if (!isTest || !selectedClass || modelStatus !== 'ready' || processing || processingRef.current) return;
    setUploadError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);

    const media = inspectPickedMediaFile(file);
    if (media.isVideo) {
      setZaloCameraWarning(true);
      setUploadError('Vui lòng chụp ảnh tĩnh, không chọn video.');
      return;
    }
    if (!media.ok) {
      setUploadError('Vui lòng chọn ảnh tĩnh định dạng JPG, PNG hoặc WebP.');
      return;
    }

    if (!pendingUploadFront) {
      setPendingUploadFront(file);
      return;
    }

    let c1: HTMLCanvasElement | null = null;
    let c2: HTMLCanvasElement | null = null;
    setProcessing(true);
    try {
      [c1, c2] = await Promise.all([
        fileToModelCanvas(pendingUploadFront),
        fileToModelCanvas(file),
      ]);
      setPendingUploadFront(null);
      await runAiOnCapturedPair(c1, c2, 'file_upload', 'upload-front', 'upload-rotate');
      c1 = null;
      c2 = null;
    } catch (err) {
      disposeCanvas(c1);
      disposeCanvas(c2);
      setProcessing(false);
      setUploadError(err instanceof Error ? err.message : 'Không thể đọc ảnh thử.');
    }
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void processUploadedFile(file);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (!isTest) {
      setSubmitError('Bản chính thức không cho phép kéo-thả ảnh. Vui lòng chụp bằng camera.');
      return;
    }
    const file = e.dataTransfer.files?.[0];
    if (file) void processUploadedFile(file);
  };

  const handleScanAgain = () => {
    setApprovedOutcome(null);
    setRejectedOutcome(null);
    setSubmitError(null);
    setUploadError(null);
    clearSnapshots();
    void openCamera();
  };

  const shiftBadgeText = useMemo(() => {
    if (!selectedClass) return null;
    const allowed = getAllowedSessionForClass(selectedClass.name, gradeShifts);
    if (allowed === 'morning') {
      return `Ca sáng (${settings.morning_start.slice(0, 5)}–${settings.morning_end.slice(0, 5)})`;
    }
    return `Ca chiều (${settings.afternoon_start.slice(0, 5)}–${settings.afternoon_end.slice(0, 5)})`;
  }, [selectedClass, settings, gradeShifts]);

  const availableGrades = useMemo(
    () => getAvailableGrades(classes.map((c) => c.name)),
    [classes]
  );

  const isAiBusy = modelStatus === 'loading' || modelStatus === 'warming';
  const canStartCamera =
    !loadingInit &&
    Boolean(selectedClass) &&
    cooldownSec === 0 &&
    modelStatus !== 'error' &&
    (isTest || shiftEval.isAllowedNow);

  const isFrameReady = frameCode === 'ok';

  return (
    <div
      className="max-w-2xl mx-auto space-y-5"
      onDragOver={(e) => {
        e.preventDefault();
        if (isTest) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
    >
      {/* Clean Hero Intro */}
      <section className="space-y-1.5">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Ghi nhận bình nước cá nhân
        </h1>
        <p className="text-sm text-slate-600">
          {clock.weekdayLabel}, {clock.displayDate} · {clock.shortTime} (UTC+7)
        </p>
      </section>

      {/* AI Model Preload & Warm-up Status Banner */}
      {isAiBusy && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 flex items-center gap-2.5">
          <Loader2 className="w-4 h-4 shrink-0 animate-spin text-sky-600" />
          <span>
            {modelStatus === 'warming'
              ? 'Đang khởi động AI để các lần chụp sau chạy mượt (~1 giây)...'
              : 'Đang khởi động AI... (chỉ tải 1 lần khi mở trang)'}
          </span>
        </div>
      )}

      {modelStatus === 'error' && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900 flex items-center justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
            <span>{modelError ?? 'Không thể tải mô hình AI.'}</span>
          </div>
          <button
            type="button"
            onClick={startLoadModel}
            className="min-h-[34px] px-3 rounded-lg bg-white border border-rose-200 text-xs font-medium text-rose-700 hover:bg-rose-100 transition-colors whitespace-nowrap cursor-pointer"
          >
            Thử lại
          </button>
        </div>
      )}

      {configUpdateNotice && (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm font-medium text-emerald-900 flex items-center gap-2"
        >
          <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
          <span>{configUpdateNotice}</span>
        </div>
      )}

      {usingOfflineCache && useRemote && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-medium text-amber-900 flex items-center justify-between gap-2"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
            <span>Đang dùng cấu hình lưu tạm (chưa đồng bộ mạng)</span>
          </span>
          <button
            type="button"
            onClick={() => void syncRemoteConfig({ silent: false })}
            className="min-h-[30px] px-2.5 rounded-lg border border-amber-300 bg-white text-xs font-medium text-amber-900 hover:bg-amber-100 whitespace-nowrap cursor-pointer"
          >
            Thử đồng bộ lại
          </button>
        </div>
      )}

      {initError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
          {initError}
        </div>
      )}

      {/* Step 1: Class & Shift Selection */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            1. Chọn lớp học
          </h2>
          {selectedClass && (
            <span className="text-xs text-slate-500 tabular-nums">
              Hôm nay: {classTodayCount} lượt
            </span>
          )}
        </div>

        <div className="space-y-2">
          <label htmlFor="class-select" className="sr-only">
            Chọn lớp học
          </label>
          <select
            id="class-select"
            value={selectedClassId}
            disabled={loadingInit || cameraOpen || processing}
            onChange={(e) => {
              setSelectedClassId(e.target.value);
              setSubmitError(null);
              setRejectedOutcome(null);
              setApprovedOutcome(null);
            }}
            className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-slate-50 px-3.5 text-sm font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500 disabled:opacity-60"
          >
            {classes.length === 0 ? (
              <option value="">
                {loadingInit ? 'Đang tải danh sách lớp...' : 'Chưa có lớp học nào'}
              </option>
            ) : (
              classes.map((cls) => (
                <option key={cls.id} value={cls.id}>
                  Lớp {cls.name}
                </option>
              ))
            )}
          </select>

          {selectedClass && (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 pt-1">
              <Clock className="w-3.5 h-3.5 shrink-0 text-sky-600" />
              <span>Khung giờ lớp {selectedClass.name}:</span>
              <span className="font-medium text-slate-700">
                {shiftBadgeText}
              </span>
              <span aria-hidden="true">·</span>
              <span>Thi đua Thứ 2 – Thứ 7</span>
            </div>
          )}

          {/* Compact synced shift schedule for all grades */}
          <div className="rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-700">
              {availableGrades.map((grade) => {
                const s = getAllowedSessionForClass(grade, gradeShifts);
                return (
                  <span key={grade} className="whitespace-nowrap">
                    <span className="font-semibold text-slate-900">Khối {grade}:</span>{' '}
                    <span className={s === 'morning' ? 'text-sky-700 font-medium' : 'text-amber-800 font-medium'}>
                      {s === 'morning' ? 'Sáng' : 'Chiều'}
                    </span>
                  </span>
                );
              })}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-slate-500 shrink-0">
              {shiftSyncedAt && (
                <span className="tabular-nums whitespace-nowrap">
                  {shiftSyncSource === 'demo'
                    ? 'Sandbox'
                    : usingOfflineCache
                    ? 'Lưu tạm'
                    : 'Đồng bộ'}{' '}
                  {formatTimestampVietnam(shiftSyncedAt)}
                  {configVersion > 0 ? ` · v${String(configVersion).slice(-6)}` : ''}
                </span>
              )}
              <button
                type="button"
                onClick={() => void syncRemoteConfig({ silent: false })}
                disabled={syncingConfig || loadingInit}
                className="min-h-[28px] px-2 rounded-md border border-slate-200 bg-white hover:bg-sky-50 text-sky-700 font-medium inline-flex items-center gap-1 transition-colors disabled:opacity-60 cursor-pointer"
                title="Làm mới ca học từ Supabase"
              >
                <RefreshCw className={`w-3 h-3 ${syncingConfig ? 'animate-spin' : ''}`} />
                <span>Làm mới</span>
              </button>
            </div>
          </div>
        </div>

        {selectedClass && !shiftEval.isAllowedNow && (
          <div
            role="status"
            className={`rounded-xl border px-3.5 py-2.5 text-sm flex items-start gap-2.5 ${
              isTest
                ? 'border-amber-200 bg-amber-50 text-amber-900'
                : 'border-slate-200 bg-slate-50 text-slate-700'
            }`}
          >
            <AlertCircle
              className={`w-4 h-4 shrink-0 mt-0.5 ${
                isTest ? 'text-amber-700' : 'text-sky-600'
              }`}
            />
            <div className="space-y-0.5">
              <p className="font-medium">
                {isTest ? 'Ngoài ca (Sandbox) — vẫn cho phép thử nghiệm' : shiftEval.reason}
              </p>
              {isTest && shiftEval.reason && (
                <p className="text-xs opacity-90">{shiftEval.reason}</p>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Step 2: Discrete 2-Phase Camera Capture + AI Verification */}
      <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-base font-semibold text-slate-900">
            2. Căn khung & chụp ảnh xác nhận
          </h2>
          <span className="text-xs text-slate-500">
            Ngưỡng AI {Math.round(APP_CONFIG.AI_CONFIDENCE_THRESHOLD * 100)}%
          </span>
        </div>

        {/* Result: Approved */}
        {approvedOutcome && (
          <div className="rounded-xl border border-sky-200 bg-sky-50 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <CheckCircle2 className="w-6 h-6 shrink-0 text-sky-600 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-sky-950">
                  Đã ghi nhận hợp lệ (+{approvedOutcome.points} điểm)
                </h3>
                <p className="text-sm text-sky-900/80">
                  Lớp {approvedOutcome.className} · {formatSessionLabel(approvedOutcome.session)} ·{' '}
                  <span className="tabular-nums">
                    AI tin cậy {Math.round(approvedOutcome.confidence * 100)}%
                  </span>
                </p>
                {approvedOutcome.zoneColors && (
                  <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="w-3 h-3 rounded-full border border-slate-300"
                        style={{ backgroundColor: approvedOutcome.zoneColors.top }}
                        aria-hidden="true"
                      />
                      Nắp
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="w-3 h-3 rounded-full border border-slate-300"
                        style={{ backgroundColor: approvedOutcome.zoneColors.middle }}
                        aria-hidden="true"
                      />
                      Thân
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className="w-3 h-3 rounded-full border border-slate-300"
                        style={{ backgroundColor: approvedOutcome.zoneColors.bottom }}
                        aria-hidden="true"
                      />
                      Đáy
                    </span>
                    {typeof approvedOutcome.bodyBaseRatio === 'number' &&
                      approvedOutcome.bodyBaseRatio > 0 && (
                        <span className="tabular-nums text-slate-500">
                          · Tỷ lệ thân/đáy {approvedOutcome.bodyBaseRatio.toFixed(2)}
                        </span>
                      )}
                  </div>
                )}
                {approvedOutcome.duplicateFlagged && (
                  <p className="text-xs font-medium text-amber-800">
                    Gắn cờ kiểm tra: tương đồng màu 3 vùng{' '}
                    {Math.round((approvedOutcome.dupSimilarity ?? 0) * 100)}%
                  </p>
                )}
                {approvedOutcome.outOfShiftSandbox && (
                  <p className="text-xs font-medium text-amber-800">
                    Gắn nhãn: Ngoài ca (Sandbox)
                    {approvedOutcome.isSundaySandbox ? ' · Chủ nhật không tính vào tuần thi đua' : ''}
                  </p>
                )}
              </div>
            </div>

            <OutcomeMetricsBlock
              tone="approved"
              showDebug={isTest}
              shot1Confidence={approvedOutcome.shot1Confidence}
              shot2Confidence={approvedOutcome.shot2Confidence}
              scores={approvedOutcome.scores}
              margin={approvedOutcome.margin}
              detectedColor={approvedOutcome.detectedColor}
              durationMs={approvedOutcome.durationMs}
            />

            <div className="pt-3 border-t border-sky-200/70 flex justify-end">
              <button
                type="button"
                onClick={handleScanAgain}
                disabled={cooldownSec > 0}
                className="min-h-[42px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>{cooldownSec > 0 ? `Chờ ${cooldownSec}s...` : 'Chụp lượt tiếp theo'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Result: Rejected immediately (nothing saved) */}
        {rejectedOutcome && !approvedOutcome && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 p-5 space-y-4">
            <div className="flex items-start gap-3">
              <XCircle className="w-6 h-6 shrink-0 text-rose-600 mt-0.5" />
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-rose-950">
                  {rejectedOutcome.title}
                </h3>
                <p className="text-sm text-rose-900/90">
                  {rejectedOutcome.reason}
                </p>
              </div>
            </div>

            <OutcomeMetricsBlock
              tone="rejected"
              showDebug={isTest}
              shot1Confidence={rejectedOutcome.shot1Confidence}
              shot2Confidence={rejectedOutcome.shot2Confidence}
              scores={rejectedOutcome.scores}
              margin={rejectedOutcome.margin}
              detectedColor={rejectedOutcome.detectedColor}
              durationMs={rejectedOutcome.durationMs}
            />

            <div className="pt-3 border-t border-rose-200/70 flex justify-end">
              <button
                type="button"
                onClick={handleScanAgain}
                className="min-h-[42px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                <RefreshCw className="w-4 h-4" />
                <span>Chụp lại</span>
              </button>
            </div>
          </div>
        )}

        {/* Active Camera: Exact 65% Center Crop Guide -> Discrete Capture -> AI */}
        {cameraOpen && !approvedOutcome && !rejectedOutcome && (
          <div className="space-y-3">
            <div
              ref={cameraViewportRef}
              className="relative w-full aspect-[3/4] max-h-[460px] rounded-2xl overflow-hidden bg-slate-900 border border-slate-300 touch-manipulation select-none overscroll-none"
            >
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover touch-manipulation select-none pointer-events-none"
              />

              {/* Center Crop Guide Frame (matches exact crop region sent to AI) */}
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div
                  className={`relative rounded-2xl border-2 transition-colors duration-200 ${
                    phase === 'analyzing'
                      ? 'border-sky-400 bg-sky-500/15'
                      : isFrameReady
                      ? 'border-sky-400'
                      : 'border-white/85 border-dashed'
                  }`}
                  style={{
                    width: `${Math.round(APP_CONFIG.CENTER_CROP.widthRatio * 100)}%`,
                    height: `${Math.round(APP_CONFIG.CENTER_CROP.heightRatio * 100)}%`,
                    boxShadow: '0 0 0 9999px rgba(15, 23, 42, 0.42)',
                  }}
                >
                  <div className="absolute -top-9 left-1/2 -translate-x-1/2 whitespace-nowrap px-3 py-1 rounded-full bg-slate-900/75 text-white text-xs font-medium backdrop-blur-xs">
                    {phase === 'align_front' && 'Ảnh 1/2: Đặt bình vào giữa khung'}
                    {phase === 'align_rotate' && 'Ảnh 2/2: Xoay nhẹ bình'}
                    {phase === 'analyzing' && 'Đang kiểm tra bằng AI...'}
                  </div>

                  {/* Subtle center crosshair label */}
                  <div className="absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] font-medium text-white/90 drop-shadow-xs">
                    Vùng cắt AI ({Math.round(APP_CONFIG.CENTER_CROP.widthRatio * 100)}% ×{' '}
                    {Math.round(APP_CONFIG.CENTER_CROP.heightRatio * 100)}%)
                  </div>
                </div>
              </div>

              {/* Tiny ephemeral preview of shot 1 while student aligns shot 2 */}
              {phase === 'align_rotate' && frontCapturedPreview && (
                <div className="absolute bottom-3 left-3 flex items-center gap-2 rounded-lg bg-slate-900/75 p-1.5 backdrop-blur-xs border border-white/20">
                  <img
                    src={frontCapturedPreview}
                    alt="Ảnh mặt trước đã chụp"
                    className="w-10 h-10 rounded object-cover"
                  />
                  <span className="text-[11px] font-medium text-white pr-1.5">
                    Đã chụp ảnh 1
                  </span>
                </div>
              )}

              {/* Phase 2 AI overlay while running inference */}
              {phase === 'analyzing' && (
                <div className="absolute inset-0 bg-slate-950/55 flex flex-col items-center justify-center gap-2 text-white">
                  <Loader2 className="w-7 h-7 animate-spin text-sky-300" />
                  <span className="text-sm font-medium">Đang phân tích 2 ảnh đã cắt trung tâm...</span>
                </div>
              )}
            </div>

            {/* Lightweight Framing Status Bar */}
            <div
              className={`rounded-xl border px-3.5 py-2.5 text-sm flex items-center gap-2.5 transition-colors ${
                phase === 'analyzing'
                  ? 'border-sky-200 bg-sky-50 text-sky-900'
                  : isFrameReady
                  ? 'border-sky-200 bg-sky-50 text-sky-900'
                  : 'border-amber-200 bg-amber-50 text-amber-900'
              }`}
            >
              {phase === 'analyzing' ? (
                <Loader2 className="w-4 h-4 shrink-0 animate-spin text-sky-600" />
              ) : phase === 'align_rotate' && isFrameReady ? (
                <RotateCw className="w-4 h-4 shrink-0 text-sky-600" />
              ) : isFrameReady ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 text-sky-600" />
              ) : (
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
              )}
              <span className="font-medium">
                {phase === 'analyzing'
                  ? 'Đang gửi 2 ảnh đã center-crop vào mô hình AI...'
                  : shotStatusNote
                  ? shotStatusNote
                  : phase === 'align_rotate' && isFrameReady
                  ? 'Sẵn sàng chụp góc 2 — Xoay nhẹ bình rồi bấm Chụp'
                  : frameMessage}
              </span>
            </div>

              {/* Early non-blocking warning for weak / uneven lighting (does NOT lower 90% threshold) */}
              {lightingWarning && phase !== 'analyzing' && (
                <div
                  role="status"
                  className="rounded-xl border border-amber-300 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-900 flex items-center gap-2"
                >
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-600" />
                  <span>{lightingWarning}</span>
                </div>
              )}

              {captureNotice && (
                <p className="text-xs font-medium text-rose-600 px-1">
                  {captureNotice}
                </p>
              )}

              {/* Discrete Capture Controls — safe try/finally + always-available Reset camera button */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void handleShutterClick()}
                  disabled={
                    !cameraReady ||
                    isCapturing ||
                    processing ||
                    phase === 'analyzing' ||
                    modelStatus !== 'ready'
                  }
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  {isAiBusy || isCapturing || processing || phase === 'analyzing' ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Camera className="w-4 h-4" />
                  )}
                  <span>
                    {processing || phase === 'analyzing'
                      ? 'Đang phân tích AI...'
                      : isCapturing
                      ? phase === 'align_front'
                        ? 'Đang xử lý ảnh 1...'
                        : 'Đang xử lý ảnh 2...'
                      : isAiBusy
                      ? 'Đang khởi động AI...'
                      : modelStatus === 'error'
                      ? 'AI chưa sẵn sàng'
                      : phase === 'align_rotate'
                      ? 'Sẵn sàng chụp · Ảnh 2 (xoay)'
                      : 'Sẵn sàng chụp · Ảnh 1'}
                  </span>
                </button>

              {phase === 'align_rotate' && !processing && (
                <button
                  type="button"
                  onClick={handleRetakeFront}
                  disabled={isCapturing}
                  className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-sm font-medium whitespace-nowrap disabled:opacity-50 cursor-pointer"
                >
                  Chụp lại ảnh 1
                </button>
              )}

              <button
                type="button"
                onClick={handleResetCameraAndRestart}
                className="min-h-[46px] px-3.5 rounded-xl border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100 text-sm font-medium inline-flex items-center gap-1.5 whitespace-nowrap cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Reset camera / Chụp lại từ đầu</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  clearSnapshots();
                }}
                className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-sm font-medium whitespace-nowrap cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        )}

        {/* Hidden safe still-photo fallback input (strict image MIME list, NO capture attribute) */}
        <input
          ref={fallbackFileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handleFallbackFileChange}
          className="hidden"
        />

        {/* Default Idle State */}
        {!cameraOpen && !approvedOutcome && !rejectedOutcome && (
          <div className="space-y-4">
            <div
              className={`rounded-xl border p-6 text-center space-y-3 transition-colors ${
                isDragging && isTest
                  ? 'border-sky-500 bg-sky-50'
                  : 'border-slate-200 bg-slate-50/70'
              }`}
            >
              <div className="mx-auto w-12 h-12 rounded-2xl bg-sky-100 text-sky-600 flex items-center justify-center">
                <Camera className="w-6 h-6" />
              </div>
              <div className="space-y-1 max-w-md mx-auto">
                <p className="text-sm font-medium text-slate-900">
                  Căn bình nằm gọn trong khung rồi bấm Chụp ảnh 2 góc
                </p>
                <p className="text-xs text-slate-500">
                  Chụp ảnh mặt trước, xoay nhẹ 1/3 vòng chụp ảnh 2 — AI chỉ chạy sau khi bấm chụp, không lưu ảnh gốc.
                </p>
              </div>

              <div className="pt-1 flex flex-wrap items-center justify-center gap-2.5">
                <button
                  type="button"
                  onClick={() => void openCamera()}
                  disabled={!canStartCamera}
                  className="min-h-[46px] px-6 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>
                    {cooldownSec > 0
                      ? `Chờ ${cooldownSec}s để chụp lại`
                      : modelStatus === 'error'
                      ? 'Chưa tải được AI'
                      : cameraFallbackActive
                      ? 'Thử mở lại camera trực tiếp'
                      : 'Mở camera chụp ảnh'}
                  </span>
                </button>

                {/* Fallback 2-shot still-photo picker: ONLY unlocked when getUserMedia fails/is unavailable */}
                {cameraFallbackActive && (
                  <button
                    type="button"
                    disabled={modelStatus !== 'ready' || processing || fallbackBusy || !canStartCamera}
                    onClick={triggerFallbackPhotoPicker}
                    className="min-h-[46px] px-5 rounded-xl border border-sky-300 bg-white hover:bg-sky-50 text-sky-800 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    {fallbackBusy || processing || phase === 'analyzing' ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Camera className="w-4 h-4" />
                    )}
                    <span>
                      {processing || phase === 'analyzing'
                        ? 'Đang phân tích AI...'
                        : fallbackBusy
                        ? 'Đang đọc ảnh...'
                        : fallbackStep === 'rotate'
                        ? 'Chụp / chọn ảnh 2 (góc xoay)'
                        : 'Chụp / chọn ảnh dự phòng (Ảnh 1)'}
                    </span>
                  </button>
                )}

                {/* Sandbox ONLY: optional 2-photo upload test */}
                {isTest && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={modelStatus !== 'ready' || processing || !selectedClass}
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[46px] px-4 rounded-xl border border-slate-300 bg-white hover:bg-slate-100 text-slate-700 text-sm font-medium inline-flex items-center gap-2 transition-colors disabled:opacity-50 cursor-pointer"
                    >
                      <Upload className="w-4 h-4" />
                      <span>
                        {pendingUploadFront ? 'Chọn ảnh thử thứ 2 (xoay)' : 'Tải 2 ảnh thử (Sandbox)'}
                      </span>
                    </button>
                  </>
                )}
              </div>

              {/* Fallback Shot 1 preview + clear retake button */}
              {cameraFallbackActive && fallbackStep === 'rotate' && fallbackFrontPreview && (
                <div className="mx-auto max-w-sm rounded-xl border border-sky-200 bg-sky-50/90 px-3 py-2 flex items-center justify-between gap-3 text-left">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <img
                      src={fallbackFrontPreview}
                      alt="Ảnh 1 đã chọn"
                      className="w-10 h-10 rounded-lg object-cover border border-sky-200 shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-sky-950 truncate">
                        Đã nhận ảnh 1 (mặt trước)
                      </p>
                      <p className="text-[11px] text-sky-800">
                        Xoay nhẹ bình rồi bấm chụp/chọn ảnh 2 (chế độ Ảnh).
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleFallbackRetakeFront}
                    className="shrink-0 min-h-[32px] px-2.5 rounded-lg border border-sky-300 bg-white hover:bg-sky-100 text-xs font-medium text-sky-800 cursor-pointer"
                  >
                    Đổi ảnh 1
                  </button>
                </div>
              )}

              {cameraFallbackActive && (
                <p className="text-[11px] text-slate-500">
                  Khi chọn ảnh dự phòng, chỉ hỗ trợ ảnh tĩnh <strong>JPG, PNG, WebP</strong> — không chọn quay video.
                </p>
              )}

              {isTest && pendingUploadFront && (
                <p className="text-xs text-sky-700">
                  Đã nhận ảnh mặt trước ({pendingUploadFront.name}). Chọn thêm ảnh góc xoay để chạy AI.
                </p>
              )}
            </div>
          </div>
        )}

        {/* Zalo In-App Browser Controls: ALWAYS shown when opened inside Zalo */}
        {browserEnv.isZalo && (
          <div
            role="status"
            className={`rounded-xl border px-4 py-3 text-sm space-y-2.5 ${
              cameraFallbackActive || zaloCameraWarning || Boolean(cameraError)
                ? 'border-amber-300 bg-amber-50 text-amber-950'
                : 'border-sky-200 bg-sky-50 text-sky-950'
            }`}
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  cameraFallbackActive || zaloCameraWarning || Boolean(cameraError)
                    ? 'text-amber-600'
                    : 'text-sky-600'
                }`}
              />
              <div className="space-y-1 min-w-0">
                <p className="font-semibold">
                  Phát hiện trình duyệt Zalo — nên mở bằng {browserEnv.recommendedBrowser}
                </p>
                <p className="text-xs leading-relaxed opacity-90">
                  Camera trong Zalo có thể tự đổi chế độ quay phim hoặc zoom làm lệch khung căn. Hãy mở bằng Chrome / Safari để chụp ảnh tĩnh trực tiếp ổn định nhất.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleOpenInExternalBrowser()}
                className="min-h-[36px] px-3.5 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer touch-manipulation"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>Mở bằng Chrome / Safari</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyShareLink()}
                className="min-h-[36px] px-3 rounded-lg border border-sky-300 bg-white hover:bg-sky-50 text-sky-800 text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer touch-manipulation"
              >
                {copiedShareLink ? (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Đã sao chép</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Sao chép link</span>
                  </>
                )}
              </button>
            </div>
            {zaloOpenHint && (
              <p className="text-[11px] leading-relaxed opacity-90">
                {zaloOpenHint}
              </p>
            )}
          </div>
        )}

        {cameraError && (
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {cameraError}
          </div>
        )}

        {submitError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
            {submitError}
          </div>
        )}

        {uploadError && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900">
            {uploadError}
          </div>
        )}
      </section>
    </div>
  );
}
