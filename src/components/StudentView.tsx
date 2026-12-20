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
  AlertTriangle,
  Camera,
  CheckCircle2,
  Clock,
  Lock,
  RefreshCw,
  RotateCw,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  evaluateDuplicateAgainstSession,
  evaluateLiveScanFrame,
  extractBottleFeaturesFromFile,
  extractBottleFeaturesFromVideo,
  extractLiveFrameWithContour,
  formatColorSummary,
  hammingDistanceHex,
  type CylinderGuide,
  type LiveScanHint,
} from '../lib/bottleFeatures';
import {
  getDemoClasses,
  getDemoSettings,
  getDemoSubmissions,
  insertDemoSubmission,
} from '../lib/demoStore';
import {
  fetchAppSettings,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  evaluateSessionWindow,
  formatSessionLabel,
  getVietnamClock,
} from '../lib/time';
import {
  DEFAULT_APP_SETTINGS,
  type AppMode,
  type AppSettings,
  type BottleFeatures,
  type CaptureSource,
  type SchoolClass,
  type SessionType,
  type Submission,
  type SubmissionStatus,
} from '../types';

const LAST_CLASS_KEY_LIVE = 'eco-bottle-last-class-id';
const LAST_CLASS_KEY_TEST = 'eco-bottle-last-class-id-demo';
const REQUIRED_FRONT_FRAMES = 4; // ~1.3s steady upright hold for Step 1
const PAUSE_AFTER_STEP1_MS = 1200; // calm ~1.2s rest before starting Step 2
const REQUIRED_ROTATE_FRAMES = 3; // ~1.0s steady confirmation for Step 2
const SCAN_INTERVAL_MS = 320;
const MANUAL_FALLBACK_DELAY_MS = 2000;
const COOLDOWN_SECONDS_LIVE = 8;
const COOLDOWN_SECONDS_TEST = 2;
const ROTATION_MIN_DIFF = 7; // require genuine turn, ignore subtle hand jitter
const MANUAL_ROTATION_MIN_DIFF = 4; // relaxed bit change for manual Step 2 confirmation
const ROTATION_MAX_DIFF = 48; // allow wider angle shifts when rotating mugs/bottles
const STATIC_REMIND_TICKS = 8; // ~2.5s without turning -> prompt user to rotate

type LivenessPhase = 'front' | 'pause' | 'rotate' | 'verified';

interface SubmitOutcome {
  submissionId: string;
  isTest: boolean;
  status: SubmissionStatus;
  className: string;
  workDate: string;
  session: SessionType;
  points: number;
  features: BottleFeatures;
  isDuplicateFlag: boolean;
  isOverQuotaFlag: boolean;
  sessionTotalAfter: number;
  maxStudents: number;
}

interface RejectedAttempt {
  verdict: 'empty_frame' | 'plain_plastic_cup';
  title: string;
  reason: string;
  hintMessage: string;
}

interface StudentViewProps {
  mode: AppMode;
}

/**
 * Draw a crisp, rounded upright cylinder (circular rim & base ellipses + straight vertical walls
 * + optional side handle arc for mugs) fitted to the real detected bottle/mug pixels.
 * Clears the canvas completely when no valid upright bottle/mug is present.
 */
function drawLiveCylinder(
  canvas: HTMLCanvasElement | null,
  cylinder: CylinderGuide | null,
  phase: LivenessPhase
) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(rect.width * dpr);
  const targetH = Math.round(rect.height * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);

  if (!cylinder) return;

  const stroke =
    phase === 'verified'
      ? '#34d399'
      : phase === 'rotate'
      ? '#38bdf8'
      : '#facc15';
  const fill =
    phase === 'verified'
      ? 'rgba(52, 211, 153, 0.16)'
      : phase === 'rotate'
      ? 'rgba(56, 189, 248, 0.15)'
      : 'rgba(250, 204, 21, 0.13)';

  const x = cylinder.x * rect.width;
  const y = cylinder.y * rect.height;
  const w = cylinder.w * rect.width;
  const h = cylinder.h * rect.height;
  const rx = w / 2;
  const cx = x + rx;
  const ry = Math.max(8, Math.min(rx * 0.34, h * 0.085));
  const topY = y + ry;
  const botY = y + h - ry;

  ctx.save();
  ctx.lineWidth = 3;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = stroke;
  ctx.shadowColor = stroke;
  ctx.shadowBlur = 10;

  // Draw optional rounded mug handle arc(s) for 1-handle or 2-handle cups
  if (cylinder.handleSide) {
    const hTop = cylinder.handleTop * rect.height;
    const hH = cylinder.handleHeight * rect.height;
    const hMidY = hTop + hH / 2;
    const hRx = Math.max(12, Math.min(28, w * 0.24));
    const hRy = Math.max(16, hH / 2);
    const sides: Array<'left' | 'right'> =
      cylinder.handleSide === 'both' ? ['left', 'right'] : [cylinder.handleSide];

    for (const side of sides) {
      const startX = side === 'right' ? x + w - 2 : x + 2;
      const dir = side === 'right' ? 1 : -1;

      ctx.beginPath();
      ctx.ellipse(
        startX,
        hMidY,
        hRx,
        hRy,
        0,
        dir === 1 ? -Math.PI / 2 : Math.PI / 2,
        dir === 1 ? Math.PI / 2 : -Math.PI / 2,
        false
      );
      ctx.stroke();

      // Inner handle cut-out loop line for unmistakable mug handle feel
      ctx.save();
      ctx.lineWidth = 1.6;
      ctx.globalAlpha = 0.7;
      ctx.beginPath();
      ctx.ellipse(
        startX,
        hMidY,
        Math.max(5, hRx - 8),
        Math.max(8, hRy - 8),
        0,
        dir === 1 ? -Math.PI / 2 : Math.PI / 2,
        dir === 1 ? Math.PI / 2 : -Math.PI / 2,
        false
      );
      ctx.stroke();
      ctx.restore();
    }
  }

  // Main upright cylinder silhouette (curved circular rim + straight vertical walls + circular base)
  ctx.beginPath();
  ctx.ellipse(cx, topY, rx, ry, 0, Math.PI, 0, false);
  ctx.lineTo(x + w, botY);
  ctx.ellipse(cx, botY, rx, ry, 0, 0, Math.PI, false);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();

  // Inner front lip arc of the circular top rim (3D cylinder cue)
  ctx.save();
  ctx.lineWidth = 2;
  ctx.globalAlpha = 0.75;
  ctx.beginPath();
  ctx.ellipse(cx, topY, rx, ry, 0, 0, Math.PI, false);
  ctx.stroke();
  ctx.restore();

  // Subtle tapered cap/lid ring cue for water bottles
  if (cylinder.topCapRatio < 0.85) {
    const capRx = Math.max(10, rx * Math.max(0.45, Math.min(0.75, cylinder.topCapRatio)));
    const capRy = Math.max(5, ry * 0.6);
    ctx.save();
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.ellipse(cx, topY - capRy * 0.35, capRx, capRy, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

export function StudentView({ mode }: StudentViewProps) {
  const isTest = mode === 'demo';
  const useRemote = isSupabaseConfigured && Boolean(supabase);
  const canOperate = useRemote || isTest;
  const lastClassKey = isTest ? LAST_CLASS_KEY_TEST : LAST_CLASS_KEY_LIVE;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stableCountRef = useRef<number>(0);
  const autoLockRef = useRef<boolean>(false);
  const phaseRef = useRef<LivenessPhase>('front');
  const dhashFrontRef = useRef<string | null>(null);
  const bodyHashFrontRef = useRef<string | null>(null);
  const frontFeaturesRef = useRef<BottleFeatures | null>(null);
  const manualStepRef = useRef<boolean>(false);
  const pauseUntilRef = useRef<number>(0);
  const rotateConfirmRef = useRef<number>(0);
  const staticTicksRef = useRef<number>(0);
  const lostObjectTicksRef = useRef<number>(0);

  const [clock, setClock] = useState(() => getVietnamClock());
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [loadingInit, setLoadingInit] = useState<boolean>(useRemote);
  const [initError, setInitError] = useState<string | null>(null);

  const [sessionCount, setSessionCount] = useState<number | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);

  // Live camera & 2-phase Liveness auto-scan state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [liveHint, setLiveHint] = useState<LiveScanHint | null>(null);
  const [livenessPhase, setLivenessPhase] = useState<LivenessPhase>('front');
  const [scanProgress, setScanProgress] = useState<number>(0);
  const [rotationPrompt, setRotationPrompt] = useState<string | null>(null);
  const [manualSameAngleWarn, setManualSameAngleWarn] = useState<boolean>(false);
  const [uploadDiagnostic, setUploadDiagnostic] = useState<LiveScanHint | null>(null);
  const [showManualFallback, setShowManualFallback] = useState<boolean>(isTest);
  const [cooldownLeft, setCooldownLeft] = useState<number>(0);

  // Drag state (Test mode only)
  const [isDragging, setIsDragging] = useState(false);

  const [processing, setProcessing] = useState(false);
  const [processingStage, setProcessingStage] = useState('');
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [rejectedAttempt, setRejectedAttempt] = useState<RejectedAttempt | null>(null);
  const [outcome, setOutcome] = useState<SubmitOutcome | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext('2d');
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
    stableCountRef.current = 0;
    autoLockRef.current = false;
    phaseRef.current = 'front';
    dhashFrontRef.current = null;
    bodyHashFrontRef.current = null;
    frontFeaturesRef.current = null;
    manualStepRef.current = false;
    rotateConfirmRef.current = 0;
    staticTicksRef.current = 0;
    lostObjectTicksRef.current = 0;
    setLivenessPhase('front');
    setScanProgress(0);
    setRotationPrompt(null);
    setManualSameAngleWarn(false);
    setLiveHint(null);
    setCameraOpen(false);
    setCameraReady(false);
    setCameraStarting(false);
    setShowManualFallback(isTest);
  }, [isTest]);

  // Countdown cooldown after a successful submission to prevent double-submits
  useEffect(() => {
    if (cooldownLeft <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownLeft((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownLeft]);

  // In Official mode, keep manual shutter tucked away for 5 seconds so auto-scan leads
  useEffect(() => {
    if (!cameraOpen || !cameraReady) return;
    if (isTest) {
      setShowManualFallback(true);
      return;
    }
    setShowManualFallback(false);
    const timer = window.setTimeout(() => {
      setShowManualFallback(true);
    }, MANUAL_FALLBACK_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [cameraOpen, cameraReady, isTest]);

  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  useEffect(() => {
    if (!cameraOpen || !streamRef.current || !videoRef.current) return;
    const videoEl = videoRef.current;
    videoEl.srcObject = streamRef.current;
    videoEl.play().catch(() => {
      // Autoplay handled by user gesture
    });
  }, [cameraOpen]);

  // Live Vietnam clock tick
  useEffect(() => {
    const timer = window.setInterval(() => {
      setClock(getVietnamClock());
    }, 1000);
    return () => window.clearInterval(timer);
  }, []);

  const windowState = useMemo(
    () => evaluateSessionWindow(clock, settings),
    [clock, settings]
  );

  // Official mode strictly obeys morning/afternoon windows; Test mode is open anytime
  const effectiveSession: SessionType | null = isTest
    ? windowState.activeSession ?? (clock.minutesOfDay < 12 * 60 ? 'morning' : 'afternoon')
    : windowState.activeSession;

  const selectedClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? null,
    [classes, selectedClassId]
  );

  const applySavedClass = useCallback(
    (loaded: SchoolClass[]) => {
      if (loaded.length === 0) return;
      const savedId = (() => {
        try {
          return localStorage.getItem(lastClassKey) ?? '';
        } catch {
          return '';
        }
      })();
      const match = loaded.find((c) => c.id === savedId);
      setSelectedClassId((prev) => {
        if (prev && loaded.some((c) => c.id === prev)) return prev;
        return match ? match.id : loaded[0].id;
      });
    },
    [lastClassKey]
  );

  const loadInitialData = useCallback(async () => {
    if (!useRemote) {
      setLoadingInit(false);
      setInitError(null);
      if (isTest) {
        setSettings(getDemoSettings());
        const demoClasses = getDemoClasses();
        setClasses(demoClasses);
        applySavedClass(demoClasses);
      } else {
        setClasses([]);
      }
      return;
    }

    if (!supabase) {
      setLoadingInit(false);
      return;
    }

    setLoadingInit(true);
    setInitError(null);

    try {
      const [settingsRes, classesRes] = await Promise.all([
        fetchAppSettings({ includePin: false }),
        supabase
          .from('classes')
          .select('id,name,max_students')
          .order('name', { ascending: true }),
      ]);

      if (settingsRes.error) {
        throw new Error('Chưa tải được khung giờ thi đua. Vui lòng thử lại sau ít phút.');
      }
      if (classesRes.error) {
        throw new Error('Chưa tải được danh sách lớp. Vui lòng thử lại sau ít phút.');
      }

      if (settingsRes.data) {
        setSettings((prev) => ({ ...prev, ...settingsRes.data }));
      }

      const loadedClasses = (classesRes.data ?? []) as SchoolClass[];
      setClasses(loadedClasses);
      applySavedClass(loadedClasses);
    } catch (err) {
      setInitError(
        err instanceof Error
          ? err.message
          : 'Không thể kết nối máy chủ. Vui lòng kiểm tra mạng và thử lại.'
      );
    } finally {
      setLoadingInit(false);
    }
  }, [useRemote, isTest, applySavedClass]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    if (!useRemote) return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        loadInitialData();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [useRemote, loadInitialData]);

  useEffect(() => {
    if (!selectedClassId) return;
    try {
      localStorage.setItem(lastClassKey, selectedClassId);
    } catch {
      // Ignore storage failures
    }
  }, [selectedClassId, lastClassKey]);

  const refreshSessionCount = useCallback(
    async (classId: string, workDate: string, session: SessionType | null) => {
      if (!classId || !session) {
        setSessionCount(null);
        return;
      }

      if (!useRemote) {
        if (isTest) {
          // Only count approved & pending toward quota (exclude rejected)
          const count = getDemoSubmissions({ classId, workDate, session }).filter(
            (row) => row.status !== 'rejected'
          ).length;
          setSessionCount(count);
        } else {
          setSessionCount(null);
        }
        return;
      }

      if (!supabase) {
        setSessionCount(null);
        return;
      }

      setLoadingCount(true);
      try {
        const { data, error } = await supabase
          .from('submissions')
          .select('id,features,status')
          .eq('class_id', classId)
          .eq('work_date', workDate)
          .eq('session', session);

        if (!error && data) {
          const filteredCount = (
            data as Pick<Submission, 'id' | 'features' | 'status'>[]
          ).filter(
            (row) =>
              Boolean(row.features?.is_test) === isTest && row.status !== 'rejected'
          ).length;
          setSessionCount(filteredCount);
        }
      } finally {
        setLoadingCount(false);
      }
    },
    [useRemote, isTest]
  );

  useEffect(() => {
    refreshSessionCount(selectedClassId, clock.workDate, effectiveSession);
  }, [selectedClassId, clock.workDate, effectiveSession, refreshSessionCount]);

  const canCapture =
    canOperate &&
    !loadingInit &&
    !processing &&
    Boolean(selectedClass) &&
    effectiveSession !== null;

  const processExtractedFeatures = useCallback(
    async (
      extracted: BottleFeatures,
      captureSource: CaptureSource,
      livenessVerified: boolean
    ): Promise<boolean> => {
      if (!selectedClass || !canOperate) return false;

      let activeSettings = !useRemote && isTest ? getDemoSettings() : settings;
      if (useRemote && supabase) {
        const latestRes = await fetchAppSettings({ includePin: false });
        if (!latestRes.error && latestRes.data) {
          activeSettings = { ...settings, ...latestRes.data };
          setSettings(activeSettings);
        }
      } else if (isTest) {
        setSettings(activeSettings);
      }

      const nowClock = getVietnamClock();
      const nowWindow = evaluateSessionWindow(nowClock, activeSettings);
      const activeSession: SessionType | null = isTest
        ? nowWindow.activeSession ?? (nowClock.minutesOfDay < 12 * 60 ? 'morning' : 'afternoon')
        : nowWindow.activeSession;

      if (!activeSession) {
        setSubmitError('Đã ngoài khung giờ mở chụp nên lượt gửi này đã bị khóa.');
        return false;
      }

      const diag = evaluateLiveScanFrame(extracted);

      // Hard block: empty frame is NEVER accepted in either mode
      if (extracted.object_verdict === 'empty_frame') {
        setRejectedAttempt({
          verdict: 'empty_frame',
          title: 'Khung hình trống',
          reason:
            extracted.reject_reason ||
            'Chưa thấy vật thể rõ ràng — hãy đưa bình hoặc ca nước vào giữa khung',
          hintMessage: diag.message,
        });
        return false;
      }

      // Plain plastic cup: BLOCK in Official mode, WARN & allow in Test mode
      if (extracted.object_verdict === 'plain_plastic_cup' && !isTest) {
        setRejectedAttempt({
          verdict: 'plain_plastic_cup',
          title: 'Không chấp nhận ly nhựa trơn',
          reason:
            extracted.reject_reason ||
            'Không chấp nhận ly nhựa trơn/không quai, vui lòng dùng bình nước hoặc ca có quai.',
          hintMessage: diag.message,
        });
        return false;
      }

      const existingReasons = extracted.review_reasons ?? [];
      const testCupLabel = 'Từ chối ở bản chính: Nghi ly nhựa trơn';
      const mergedReasons =
        extracted.object_verdict === 'plain_plastic_cup' && isTest
          ? existingReasons.includes(testCupLabel)
            ? existingReasons
            : [testCupLabel, ...existingReasons]
          : existingReasons;

      const features: BottleFeatures = {
        ...extracted,
        is_test: isTest,
        capture_source: isTest ? captureSource : 'camera_stream',
        liveness_verified: livenessVerified,
        needs_manual_review:
          extracted.object_verdict === 'plain_plastic_cup'
            ? true
            : extracted.needs_manual_review,
        review_reasons: mergedReasons,
      };

      setProcessingStage('Đang kiểm tra lượt trùng trong ca...');
      let existingRows: Pick<Submission, 'id' | 'features' | 'status'>[] = [];

      if (useRemote && supabase) {
        const existingRes = await supabase
          .from('submissions')
          .select('id,features,status')
          .eq('class_id', selectedClass.id)
          .eq('work_date', nowClock.workDate)
          .eq('session', activeSession);

        if (existingRes.error) {
          throw new Error('Không thể kiểm tra lượt nộp hiện có. Vui lòng thử lại.');
        }

        existingRows = ((existingRes.data ?? []) as Pick<
          Submission,
          'id' | 'features' | 'status'
        >[]).filter((row) => Boolean(row.features?.is_test) === isTest);
      } else if (isTest) {
        existingRows = getDemoSubmissions({
          classId: selectedClass.id,
          workDate: nowClock.workDate,
          session: activeSession,
        });
      }

      const existingRowsActive = existingRows.filter((row) => row.status !== 'rejected');

      const dupResult = evaluateDuplicateAgainstSession(
        features,
        existingRowsActive,
        activeSettings.dup_threshold
      );

      // Quota counts ONLY approved + pending entries (never rejected or test entries)
      const totalAfter = existingRowsActive.length + 1;
      const isOverQuotaFlag = totalAfter > selectedClass.max_students;

      // Auto-approve when confidence_score >= 70 AND zero warnings
      const hasAnyWarning =
        dupResult.isDuplicate ||
        isOverQuotaFlag ||
        features.object_verdict === 'plain_plastic_cup' ||
        features.object_verdict === 'empty_frame' ||
        (features.review_reasons ?? []).length > 0;
      const confidenceScore = features.confidence_score ?? 0;
      const initialStatus: SubmissionStatus =
        !hasAnyWarning && confidenceScore >= 70 ? 'approved' : 'pending';

      const finalFeatures: BottleFeatures = {
        ...features,
        auto_approved: initialStatus === 'approved',
        needs_manual_review: initialStatus !== 'approved',
      };

      let insertedId = '';
      if (useRemote && supabase) {
        setProcessingStage('Đang gửi kết quả ghi nhận...');
        const insertRes = await supabase
          .from('submissions')
          .insert({
            class_id: selectedClass.id,
            work_date: nowClock.workDate,
            session: activeSession,
            features: finalFeatures,
            is_duplicate_flag: dupResult.isDuplicate,
            is_over_quota_flag: isOverQuotaFlag,
            status: initialStatus,
          })
          .select('id')
          .limit(1);

        if (insertRes.error) {
          throw new Error('Không thể lưu lượt ghi nhận lúc này. Vui lòng thử lại.');
        }
        insertedId = (insertRes.data?.[0]?.id as string | undefined) ?? '';
      } else {
        setProcessingStage('Đang lưu lượt chụp thử trên máy...');
        const created = insertDemoSubmission({
          class_id: selectedClass.id,
          work_date: nowClock.workDate,
          session: activeSession,
          features: finalFeatures,
          is_duplicate_flag: dupResult.isDuplicate,
          is_over_quota_flag: isOverQuotaFlag,
          status: initialStatus,
        });
        insertedId = created.id;
      }

      setSessionCount(totalAfter);
      setCooldownLeft(isTest ? COOLDOWN_SECONDS_TEST : COOLDOWN_SECONDS_LIVE);
      setOutcome({
        submissionId: insertedId,
        isTest,
        status: initialStatus,
        className: selectedClass.name,
        workDate: nowClock.workDate,
        session: activeSession,
        points: activeSettings.points_per_cup,
        features: finalFeatures,
        isDuplicateFlag: dupResult.isDuplicate,
        isOverQuotaFlag,
        sessionTotalAfter: totalAfter,
        maxStudents: selectedClass.max_students,
      });
      // Immediately bring the confirmation card into view at the top of the page
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return true;
    },
    [selectedClass, canOperate, useRemote, isTest, settings]
  );

  const handleOpenCamera = async () => {
    if (!canCapture || cooldownLeft > 0) return;
    setCameraError(null);
    setSubmitError(null);
    setRejectedAttempt(null);
    setUploadDiagnostic(null);
    setOutcome(null);
    stableCountRef.current = 0;
    autoLockRef.current = false;
    phaseRef.current = 'front';
    dhashFrontRef.current = null;
    bodyHashFrontRef.current = null;
    frontFeaturesRef.current = null;
    manualStepRef.current = false;
    rotateConfirmRef.current = 0;
    staticTicksRef.current = 0;
    lostObjectTicksRef.current = 0;
    setLivenessPhase('front');
    setScanProgress(0);
    setRotationPrompt(null);
    setManualSameAngleWarn(false);
    setLiveHint(null);

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        'Thiết bị hoặc trình duyệt này chưa hỗ trợ mở camera trực tiếp. Hãy mở bằng Chrome hoặc Safari trên điện thoại có camera.'
      );
      return;
    }

    setCameraStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 1280 },
        },
        audio: false,
      });
      streamRef.current = stream;
      setCameraReady(false);
      setCameraOpen(true);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setCameraError(
          'Trình duyệt chưa được cấp quyền camera. Hãy nhấn vào biểu tượng ổ khóa / cài đặt cạnh thanh địa chỉ, bật quyền "Máy ảnh (Camera)" rồi bấm "Thử mở lại camera".'
        );
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setCameraError(
          'Không tìm thấy camera trên thiết bị này. Vui lòng dùng điện thoại có camera sau để quét bình/ca nước.'
        );
      } else if (name === 'NotReadableError' || name === 'TrackStartError') {
        setCameraError(
          'Camera đang bận ở một ứng dụng hoặc thẻ khác. Hãy đóng các ứng dụng đang dùng camera rồi thử lại.'
        );
      } else {
        setCameraError(
          'Không thể mở camera lúc này. Vui lòng kiểm tra quyền truy cập máy ảnh và thử lại.'
        );
      }
    } finally {
      setCameraStarting(false);
    }
  };

  // 2-Phase Liveness Auto-Scan Loop:
  // Phase 1 (Front): lock dhash_front (0% -> 50%)
  // Phase 2 (Rotate): verify natural object rotation vs static photo (50% -> 100%)
  useEffect(() => {
    if (!cameraOpen || !cameraReady || processing) return;

    const timer = window.setInterval(async () => {
      if (autoLockRef.current || !videoRef.current || !cameraReady) return;
      const videoEl = videoRef.current;
      if (videoEl.readyState < 2 || !videoEl.videoWidth) return;

      try {
        const rect = videoEl.getBoundingClientRect();
        const { features: frameFeatures, cylinder } = extractLiveFrameWithContour(
          videoEl,
          rect.width,
          rect.height
        );
        drawLiveCylinder(overlayCanvasRef.current, cylinder, phaseRef.current);
        const hint = evaluateLiveScanFrame(frameFeatures);
        setLiveHint(hint);

        if (phaseRef.current === 'front') {
          if (hint.canAutoCapture && cylinder) {
            stableCountRef.current += 1;
            const pct = Math.min(
              50,
              Math.round((stableCountRef.current / REQUIRED_FRONT_FRAMES) * 50)
            );
            setScanProgress(pct);

            if (stableCountRef.current >= REQUIRED_FRONT_FRAMES) {
              // Lock front view and rest ~1.2s calmly before starting Step 2 rotation tracking
              dhashFrontRef.current = frameFeatures.dhash_64 ?? frameFeatures.dhash;
              bodyHashFrontRef.current =
                frameFeatures.dhash_body ?? frameFeatures.dhash_64 ?? frameFeatures.dhash;
              frontFeaturesRef.current = frameFeatures;
              manualStepRef.current = false;
              pauseUntilRef.current = Date.now() + PAUSE_AFTER_STEP1_MS;
              phaseRef.current = 'pause';
              rotateConfirmRef.current = 0;
              staticTicksRef.current = 0;
              lostObjectTicksRef.current = 0;
              setLivenessPhase('pause');
              setScanProgress(50);
              setManualSameAngleWarn(false);
              setRotationPrompt('Đã khóa mặt trước! Nghỉ 1 giây rồi xoay nhẹ bình/ca...');
            }
          } else {
            stableCountRef.current = 0;
            setScanProgress(0);
          }
          return;
        }

        if (phaseRef.current === 'pause') {
          if (Date.now() >= pauseUntilRef.current) {
            phaseRef.current = 'rotate';
            setLivenessPhase('rotate');
            setRotationPrompt('Bước 2/2: Xoay nhẹ bình/ca sang trái hoặc phải (~1/3 vòng)');
          }
          return;
        }

        if (phaseRef.current === 'rotate') {
          if (frameFeatures.object_verdict === 'empty_frame') {
            // Do not auto-reset Step 1 while the user is actively holding a manual 2-step capture
            if (!manualStepRef.current) {
              lostObjectTicksRef.current += 1;
              if (lostObjectTicksRef.current >= 6) {
                phaseRef.current = 'front';
                stableCountRef.current = 0;
                dhashFrontRef.current = null;
                bodyHashFrontRef.current = null;
                frontFeaturesRef.current = null;
                rotateConfirmRef.current = 0;
                staticTicksRef.current = 0;
                setLivenessPhase('front');
                setScanProgress(0);
                setRotationPrompt(null);
                setManualSameAngleWarn(false);
              }
            }
            return;
          }

          lostObjectTicksRef.current = 0;

          if (!hint.canAutoCapture || manualStepRef.current) {
            return;
          }

          const frontFull = dhashFrontRef.current ?? '';
          const frontBody = bodyHashFrontRef.current ?? frontFull;
          const curFull = frameFeatures.dhash_64 ?? frameFeatures.dhash;
          const curBody = frameFeatures.dhash_body ?? curFull;

          const distFull = hammingDistanceHex(frontFull, curFull);
          const distBody = hammingDistanceHex(frontBody, curBody);
          const maxChange = Math.max(distFull, distBody);

          if (maxChange >= ROTATION_MIN_DIFF && distFull <= ROTATION_MAX_DIFF) {
            staticTicksRef.current = 0;
            rotateConfirmRef.current += 1;
            const stepPct = Math.min(
              100,
              50 + Math.round((rotateConfirmRef.current / REQUIRED_ROTATE_FRAMES) * 50)
            );
            setScanProgress(stepPct);
            setRotationPrompt('Rất tốt! Giữ thêm một nhịp để hoàn tất...');

            if (rotateConfirmRef.current >= REQUIRED_ROTATE_FRAMES) {
              phaseRef.current = 'verified';
              setLivenessPhase('verified');
              setScanProgress(100);
              autoLockRef.current = true;
              setProcessing(true);
              setSubmitError(null);
              setRejectedAttempt(null);
              setProcessingStage('Đã xác nhận xoay vật thật — đang gửi ghi nhận...');
              try {
                const saved = await processExtractedFeatures(
                  frameFeatures,
                  'camera_stream',
                  true
                );
                stopCamera();
                if (!saved) {
                  autoLockRef.current = false;
                }
              } catch (err) {
                stopCamera();
                setSubmitError(
                  err instanceof Error ? err.message : 'Không thể gửi lượt quét lúc này.'
                );
              } finally {
                setProcessing(false);
                setProcessingStage('');
              }
            }
          } else if (maxChange < ROTATION_MIN_DIFF) {
            staticTicksRef.current += 1;
            rotateConfirmRef.current = 0;
            setScanProgress(50);
            if (staticTicksRef.current >= STATIC_REMIND_TICKS) {
              setRotationPrompt('Hãy xoay nhẹ ca/bình để xác nhận vật thật');
            }
          } else {
            // Sudden huge scene swap — update front reference gently instead of accepting
            dhashFrontRef.current = curFull;
            bodyHashFrontRef.current = curBody;
            rotateConfirmRef.current = 0;
            setScanProgress(50);
            setRotationPrompt('Giữ cùng một bình/ca và xoay nhẹ sang bên');
          }
        }
      } catch {
        // Ignore transient unready frames
      }
    }, SCAN_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [cameraOpen, cameraReady, processing, processExtractedFeatures, stopCamera]);

  const handleRestartManualStep1 = () => {
    phaseRef.current = 'front';
    stableCountRef.current = 0;
    dhashFrontRef.current = null;
    bodyHashFrontRef.current = null;
    frontFeaturesRef.current = null;
    manualStepRef.current = false;
    rotateConfirmRef.current = 0;
    staticTicksRef.current = 0;
    lostObjectTicksRef.current = 0;
    setLivenessPhase('front');
    setScanProgress(0);
    setRotationPrompt(null);
    setManualSameAngleWarn(false);
    setSubmitError(null);
    setRejectedAttempt(null);
  };

  // True 2-step manual shutter flow:
  // Step 1 locks the front angle and prompts user to rotate.
  // Step 2 captures the rotated angle and verifies angle change before submitting.
  const handleManualCapture = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraReady || processing || autoLockRef.current) return;

    setSubmitError(null);
    setRejectedAttempt(null);

    try {
      const rect = videoEl.getBoundingClientRect();
      const extracted = extractBottleFeaturesFromVideo(videoEl, rect.width, rect.height);

      // Step 1: Capture front view and transition cleanly to Step 2 (rotate)
      if (phaseRef.current === 'front') {
        if (extracted.object_verdict === 'empty_frame' && !isTest) {
          setRotationPrompt(
            'Chưa thấy bình/ca rõ trong viền bo tròn — đặt gọn vào giữa rồi bấm Chụp bước 1'
          );
          return;
        }
        dhashFrontRef.current = extracted.dhash_64 ?? extracted.dhash;
        bodyHashFrontRef.current =
          extracted.dhash_body ?? extracted.dhash_64 ?? extracted.dhash;
        frontFeaturesRef.current = extracted;
        manualStepRef.current = true;
        phaseRef.current = 'rotate';
        setLivenessPhase('rotate');
        setScanProgress(50);
        setManualSameAngleWarn(false);
        setRotationPrompt(
          'Đã chụp bước 1! Hãy xoay nhẹ bình/ca sang trái hoặc phải (~1/3 vòng) rồi bấm Chụp bước 2'
        );
        return;
      }

      // Step 2: Capture rotated view and compare against Step 1
      const frontFull = dhashFrontRef.current ?? '';
      const frontBody = bodyHashFrontRef.current ?? frontFull;
      const curFull = extracted.dhash_64 ?? extracted.dhash;
      const curBody = extracted.dhash_body ?? curFull;
      const distFull = hammingDistanceHex(frontFull, curFull);
      const distBody = hammingDistanceHex(frontBody, curBody);
      const maxChange = Math.max(distFull, distBody);

      if (maxChange < MANUAL_ROTATION_MIN_DIFF) {
        setManualSameAngleWarn(true);
        setRotationPrompt(
          'Góc chụp gần giống bước 1 — hãy xoay bình/ca sang bên một chút rồi bấm Chụp bước 2'
        );
        return;
      }

      phaseRef.current = 'verified';
      setLivenessPhase('verified');
      setScanProgress(100);
      autoLockRef.current = true;
      setProcessing(true);
      setOutcome(null);
      setProcessingStage('Đã ghi nhận 2 góc — đang gửi kết quả...');

      const livenessOk = distFull <= ROTATION_MAX_DIFF;
      const targetFeatures =
        extracted.object_verdict === 'empty_frame' && frontFeaturesRef.current
          ? frontFeaturesRef.current
          : extracted;
      stopCamera();
      await processExtractedFeatures(targetFeatures, 'camera_stream', livenessOk);
    } catch (err) {
      stopCamera();
      setSubmitError(
        err instanceof Error ? err.message : 'Có lỗi khi chụp ảnh từ camera. Vui lòng thử lại.'
      );
    } finally {
      setProcessing(false);
      setProcessingStage('');
    }
  };

  // Fallback submit if user genuinely couldn't pass manual rotation diff (sent to pending review)
  const handleForceSubmitUnverified = async () => {
    const front = frontFeaturesRef.current;
    if (!front || processing || autoLockRef.current) return;
    autoLockRef.current = true;
    setProcessing(true);
    setSubmitError(null);
    setOutcome(null);
    setProcessingStage('Đang gửi lượt chụp chờ thầy cô duyệt...');
    try {
      stopCamera();
      await processExtractedFeatures(front, 'camera_stream', false);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Có lỗi khi gửi lượt chụp. Vui lòng thử lại.'
      );
    } finally {
      setProcessing(false);
      setProcessingStage('');
    }
  };

  // Test-mode only file handler (NEVER executed in Official mode; liveness_verified = false)
  const handleUploadedFile = useCallback(
    async (file: File) => {
      if (!isTest) {
        setSubmitError('Bản chính thức chỉ nhận ảnh quét trực tiếp từ camera.');
        return;
      }
      if (!canCapture) return;
      if (!file.type.startsWith('image/')) {
        setSubmitError('Tệp vừa chọn không phải hình ảnh hợp lệ.');
        return;
      }

      stopCamera();
      setProcessing(true);
      setSubmitError(null);
      setRejectedAttempt(null);
      setOutcome(null);
      setCameraError(null);
      setUploadDiagnostic(null);

      try {
        setProcessingStage('Đang phân tích ảnh mẫu trên máy...');
        const extracted = await extractBottleFeaturesFromFile(file);
        const hint = evaluateLiveScanFrame(extracted);
        setUploadDiagnostic(hint);
        await processExtractedFeatures(extracted, 'file_upload', false);
      } catch (err) {
        setSubmitError(
          err instanceof Error ? err.message : 'Có lỗi xảy ra khi xử lý ảnh. Vui lòng thử lại.'
        );
      } finally {
        setProcessing(false);
        setProcessingStage('');
      }
    },
    [isTest, canCapture, stopCamera, processExtractedFeatures]
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) {
      handleUploadedFile(file);
    }
  };

  // Block clipboard paste in Official mode, allow in Test mode
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items;
      if (!items) return;
      let imageFile: File | null = null;
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.startsWith('image/')) {
          imageFile = items[i].getAsFile();
          break;
        }
      }
      if (!imageFile) return;

      event.preventDefault();
      if (!isTest) {
        setRejectedAttempt(null);
        setSubmitError(
          'Bản chính thức chỉ chấp nhận quét trực tiếp từ camera sau, không hỗ trợ dán ảnh.'
        );
        return;
      }
      handleUploadedFile(imageFile);
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isTest, handleUploadedFile]);

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    if (isTest && canCapture) setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault();
    setIsDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (!file) return;

    if (!isTest) {
      setRejectedAttempt(null);
      setSubmitError(
        'Bản chính thức chỉ chấp nhận quét trực tiếp từ camera sau, không hỗ trợ kéo-thả ảnh.'
      );
      return;
    }
    handleUploadedFile(file);
  };

  const quotaReached =
    selectedClass !== null &&
    sessionCount !== null &&
    sessionCount >= selectedClass.max_students;

  const isScanWarning =
    liveHint?.state === 'empty' || liveHint?.state === 'cup_warning';

  return (
    <div
      className="space-y-6"
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* Confirmation card placed prominently at the TOP of the page */}
      {outcome && (
        <OutcomeCard
          outcome={outcome}
          cooldownLeft={cooldownLeft}
          onScanNext={handleOpenCamera}
          onClose={() => setOutcome(null)}
        />
      )}

      {!useRemote && !isTest && (
        <div
          role="status"
          className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-3.5 text-sm text-amber-950 dark:text-amber-200"
        >
          Hệ thống chưa sẵn sàng ghi nhận chính thức. Bạn có thể chuyển sang{' '}
          <strong>Bản thử nghiệm</strong> ở cuối trang để quét thử bình nước.
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
        {/* Main live scan card */}
        <section
          className={`lg:col-span-7 rounded-2xl border bg-white dark:bg-slate-900 p-5 sm:p-8 flex flex-col justify-between gap-6 transition-colors ${
            isDragging && isTest
              ? 'border-amber-500 ring-2 ring-amber-400/50'
              : 'border-slate-200 dark:border-slate-800'
          }`}
        >
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs font-medium text-slate-500 dark:text-slate-400">
              <span className="tabular-nums">Ngày {clock.displayDate}</span>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300">
                {clock.timeText}
              </span>
            </div>

            <div className="space-y-2">
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-100 [text-wrap:balance]">
                {isTest ? 'Quét thử bình / ca nước' : 'Quét ghi nhận bình / ca nước'}
              </h1>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400 leading-relaxed max-w-xl">
                Đưa bình nước, bình giữ nhiệt hoặc ca có quai vào khung quét để tự động ghi nhận. Ảnh được phân tích ngay trên máy và không lưu ảnh gốc lên hệ thống.
              </p>
            </div>

            <div
              className={`rounded-xl border px-4 py-3.5 text-sm flex items-start gap-3 ${
                effectiveSession
                  ? isTest
                    ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-950/30 text-amber-950 dark:text-amber-100'
                    : 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-950 dark:text-emerald-100'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300'
              }`}
            >
              {effectiveSession ? (
                <Clock
                  className={`w-4 h-4 shrink-0 mt-0.5 ${
                    isTest
                      ? 'text-amber-700 dark:text-amber-400'
                      : 'text-emerald-700 dark:text-emerald-400'
                  }`}
                />
              ) : (
                <Lock className="w-4 h-4 shrink-0 mt-0.5 text-slate-500 dark:text-slate-400" />
              )}
              <div className="space-y-0.5">
                <p className="font-semibold">
                  {isTest && effectiveSession
                    ? `Đang mở thử nghiệm tự do (${formatSessionLabel(effectiveSession)})`
                    : windowState.statusMessage}
                </p>
                <p className="text-xs opacity-85">
                  {isTest
                    ? 'Hỗ trợ quét trực tiếp và tải ảnh mẫu kèm câu gợi ý chẩn đoán.'
                    : windowState.nextWindowLabel}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-5">
            {initError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/70 dark:bg-red-950/30 p-4 text-sm text-red-900 dark:text-red-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <span>{initError}</span>
                <button
                  type="button"
                  onClick={loadInitialData}
                  className="min-h-[40px] px-3.5 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-xs font-medium hover:bg-red-100 dark:hover:bg-red-900/40 shrink-0 cursor-pointer"
                >
                  Thử lại
                </button>
              </div>
            )}

            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor="class-select"
                  className="text-sm font-medium text-slate-800 dark:text-slate-200"
                >
                  Bước 1: Chọn lớp của bạn
                </label>
                {canOperate && (
                  <button
                    type="button"
                    onClick={loadInitialData}
                    disabled={loadingInit}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 dark:text-slate-400 hover:text-emerald-700 dark:hover:text-emerald-400 transition-colors cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${loadingInit ? 'animate-spin' : ''}`} />
                    <span>Làm mới</span>
                  </button>
                )}
              </div>

              <select
                id="class-select"
                value={selectedClassId}
                onChange={(e) => {
                  setSelectedClassId(e.target.value);
                  setOutcome(null);
                  setRejectedAttempt(null);
                  setUploadDiagnostic(null);
                  setSubmitError(null);
                }}
                disabled={!canOperate || loadingInit || classes.length === 0 || processing}
                className="w-full min-h-[48px] px-3.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 text-base font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 disabled:opacity-60 disabled:cursor-not-allowed"
              >
                {loadingInit && <option value="">Đang tải danh sách lớp...</option>}
                {!loadingInit && classes.length === 0 && (
                  <option value="">
                    {canOperate ? 'Chưa có lớp nào trong hệ thống' : 'Hệ thống chưa sẵn sàng'}
                  </option>
                )}
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    Lớp {cls.name} (sĩ số {cls.max_students})
                  </option>
                ))}
              </select>

              {selectedClass && effectiveSession && (
                <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400 pt-1">
                  <span>
                    {isTest ? 'Số lượt chụp thử' : 'Số lượt đã gửi'}{' '}
                    {formatSessionLabel(effectiveSession).toLowerCase()} · lớp{' '}
                    <strong className="text-slate-900 dark:text-slate-200">{selectedClass.name}</strong>
                  </span>
                  <span
                    className={`font-mono font-medium tabular-nums ${
                      quotaReached && !isTest
                        ? 'text-amber-700 dark:text-amber-400'
                        : 'text-slate-900 dark:text-slate-100'
                    }`}
                  >
                    {loadingCount || sessionCount === null
                      ? '—'
                      : `${sessionCount} / ${selectedClass.max_students}`}
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-3">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                Bước 2: {isTest ? 'Quét trực tiếp hoặc tải ảnh thử' : 'Quét trực tiếp bằng camera sau'}
              </p>

              {/* FaceID-style live scanner */}
              {cameraOpen ? (
                <div className="space-y-3">
                  <div className="relative overflow-hidden rounded-2xl border border-slate-300 dark:border-slate-700 bg-slate-950 aspect-[3/4] sm:aspect-[4/3] max-h-[440px] mx-auto w-full">
                    <video
                      ref={videoRef}
                      playsInline
                      muted
                      autoPlay
                      onLoadedMetadata={() => setCameraReady(true)}
                      className="w-full h-full object-cover"
                    />

                    {/* Real-time contour canvas traced directly around the actual bottle/mug */}
                    <canvas
                      ref={overlayCanvasRef}
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 w-full h-full"
                    />

                    {/* Minimal status chip + subtle progress bar (no fake static bottle outline) */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-between p-3.5"
                    >
                      <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-black/65 text-white text-xs font-medium backdrop-blur-xs">
                        {livenessPhase === 'verified' ? (
                          'Đã xác nhận 2 góc!'
                        ) : livenessPhase === 'pause' ? (
                          'Đã khóa bước 1 — nghỉ 1 giây...'
                        ) : livenessPhase === 'rotate' ? (
                          <>
                            <RotateCw className="w-3.5 h-3.5 text-sky-300" />
                            <span>Bước 2/2: Xoay nhẹ sang trái/phải</span>
                          </>
                        ) : (
                          'Bước 1/2: Hướng camera vào bình/ca'
                        )}
                      </span>

                      <div className="w-40 h-1.5 rounded-full bg-black/45 overflow-hidden">
                        <div
                          className={`h-full transition-all duration-300 ${
                            livenessPhase === 'verified'
                              ? 'bg-emerald-400'
                              : livenessPhase === 'rotate'
                              ? 'bg-sky-400'
                              : 'bg-amber-300'
                          }`}
                          style={{ width: `${scanProgress}%` }}
                        />
                      </div>
                    </div>

                    {!cameraReady && (
                      <div className="absolute inset-0 flex items-center justify-center bg-slate-950/70 text-white text-sm">
                        Đang khởi động camera sau...
                      </div>
                    )}
                  </div>

                  {/* Single-line real-time guidance right below the scan frame */}
                  <div
                    role="status"
                    aria-live="polite"
                    className={`rounded-xl border px-3.5 py-2.5 text-sm font-medium text-center transition-colors ${
                      livenessPhase === 'verified'
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                        : livenessPhase === 'pause'
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200'
                        : livenessPhase === 'rotate'
                        ? manualSameAngleWarn
                          ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200'
                          : 'border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/40 text-sky-900 dark:text-sky-200'
                        : isScanWarning
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {(livenessPhase === 'rotate' || livenessPhase === 'pause') && rotationPrompt
                      ? rotationPrompt
                      : liveHint?.message ?? 'Hướng camera vào bình hoặc ca nước đứng thẳng'}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {showManualFallback || livenessPhase === 'rotate' ? (
                      <button
                        type="button"
                        onClick={handleManualCapture}
                        disabled={!cameraReady || processing}
                        className={`sm:col-span-2 min-h-[46px] px-4 py-2.5 rounded-xl text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                          livenessPhase === 'rotate'
                            ? 'bg-sky-600 hover:bg-sky-700 text-white'
                            : 'border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100'
                        }`}
                      >
                        {livenessPhase === 'rotate' ? (
                          <RotateCw className="w-4 h-4 shrink-0" />
                        ) : (
                          <Camera className="w-4 h-4 shrink-0" />
                        )}
                        <span>
                          {processing
                            ? 'Đang ghi nhận...'
                            : livenessPhase === 'rotate'
                            ? 'Chụp bước 2 (góc xoay)'
                            : 'Chụp bước 1 (mặt trước)'}
                        </span>
                      </button>
                    ) : (
                      <div className="sm:col-span-2 min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-600 dark:text-slate-400 text-xs font-medium flex items-center justify-center">
                        Đang tự động quét mặt trước...
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={stopCamera}
                      disabled={processing}
                      className="min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 text-sm font-medium inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <X className="w-4 h-4" />
                      <span>Đóng</span>
                    </button>
                  </div>

                  {livenessPhase === 'rotate' && (
                    <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs">
                      <button
                        type="button"
                        onClick={handleRestartManualStep1}
                        disabled={processing}
                        className="text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200 underline underline-offset-2 cursor-pointer"
                      >
                        Chụp lại bước 1
                      </button>
                      {manualSameAngleWarn && (
                        <button
                          type="button"
                          onClick={handleForceSubmitUnverified}
                          disabled={processing}
                          className="text-amber-700 dark:text-amber-400 hover:text-amber-900 dark:hover:text-amber-300 font-medium underline underline-offset-2 cursor-pointer"
                        >
                          Gửi luôn (chờ thầy cô duyệt)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={handleOpenCamera}
                    disabled={!canCapture || cameraStarting || cooldownLeft > 0}
                    className={`w-full min-h-[54px] px-6 py-3.5 rounded-xl font-semibold text-base flex items-center justify-center gap-2.5 transition-all select-none ${
                      canCapture && !cameraStarting && cooldownLeft === 0
                        ? isTest
                          ? 'bg-amber-600 hover:bg-amber-700 active:scale-[0.99] text-white cursor-pointer'
                          : 'bg-emerald-600 hover:bg-emerald-700 active:scale-[0.99] text-white cursor-pointer'
                        : 'bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    {processing || cameraStarting ? (
                      <>
                        <RefreshCw className="w-5 h-5 animate-spin shrink-0" />
                        <span>{cameraStarting ? 'Đang mở camera...' : 'Đang xử lý...'}</span>
                      </>
                    ) : cooldownLeft > 0 ? (
                      <>
                        <Clock className="w-5 h-5 shrink-0" />
                        <span className="tabular-nums">
                          Vui lòng chờ {cooldownLeft}s trước khi quét tiếp
                        </span>
                      </>
                    ) : effectiveSession ? (
                      <>
                        <Camera className="w-5 h-5 shrink-0" />
                        <span>
                          {isTest ? 'Mở camera quét thử' : 'Bắt đầu quét bình / ca nước'}
                        </span>
                      </>
                    ) : (
                      <>
                        <Lock className="w-5 h-5 shrink-0" />
                        <span>Đã khóa ngoài giờ chụp</span>
                      </>
                    )}
                  </button>

                  {/* Upload from device/gallery strictly rendered in Test mode ONLY */}
                  {isTest && (
                    <>
                      <input
                        ref={fileInputRef}
                        id="test-file-upload-input"
                        type="file"
                        accept="image/*"
                        onChange={handleFileInputChange}
                        disabled={!canCapture}
                        className="sr-only"
                      />
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        disabled={!canCapture}
                        className="w-full min-h-[46px] px-5 py-2.5 rounded-xl border border-amber-400 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/30 hover:bg-amber-100/80 dark:hover:bg-amber-950/50 text-amber-950 dark:text-amber-200 font-medium text-sm flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <Upload className="w-4 h-4 shrink-0" />
                        <span>Tải ảnh lên từ máy / thư viện</span>
                      </button>
                      <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
                        Ở Bản thử nghiệm, bạn cũng có thể kéo-thả hoặc dán ảnh (Ctrl+V) vào khung này.
                      </p>
                      {uploadDiagnostic && !rejectedAttempt && !outcome && (
                        <p className="text-xs text-center font-medium text-amber-900 dark:text-amber-300">
                          Gợi ý góc chụp: {uploadDiagnostic.message}
                        </p>
                      )}
                    </>
                  )}
                </div>
              )}

              {cameraError && (
                <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50/90 dark:bg-amber-950/40 p-4 text-sm text-amber-950 dark:text-amber-200 space-y-2.5">
                  <p className="font-semibold">Chưa mở được camera</p>
                  <p className="leading-relaxed">{cameraError}</p>
                  {canCapture && (
                    <button
                      type="button"
                      onClick={handleOpenCamera}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-amber-400 dark:border-amber-700 bg-white/80 dark:bg-slate-900 text-xs font-semibold text-amber-950 dark:text-amber-200 hover:bg-white cursor-pointer"
                    >
                      Thử mở lại camera
                    </button>
                  )}
                </div>
              )}

              {processingStage && (
                <p className="text-xs text-center text-emerald-700 dark:text-emerald-400 font-medium">
                  {processingStage}
                </p>
              )}

              {quotaReached && effectiveSession && !isTest && !outcome && (
                <p className="text-xs text-amber-800 dark:text-amber-300 flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Lớp đã đạt {selectedClass?.max_students} lượt trong ca này. Nếu tiếp tục gửi, lượt này sẽ được đánh dấu vượt sĩ số để thầy cô xem xét.
                  </span>
                </p>
              )}
            </div>

            {rejectedAttempt && (
              <div
                role="alert"
                className="rounded-xl border border-red-300 dark:border-red-900/70 bg-red-50/85 dark:bg-red-950/35 p-4 text-sm text-red-950 dark:text-red-200 space-y-1.5"
              >
                <div className="flex items-center gap-2 font-semibold">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-red-700 dark:text-red-400" />
                  <span>{rejectedAttempt.title}</span>
                </div>
                <p>{rejectedAttempt.reason}</p>
                <p className="text-xs opacity-85">Gợi ý: {rejectedAttempt.hintMessage}</p>
              </div>
            )}

            {submitError && (
              <div className="rounded-xl border border-red-200 dark:border-red-900/70 bg-red-50/80 dark:bg-red-950/30 p-4 text-sm text-red-900 dark:text-red-200">
                {submitError}
              </div>
            )}
          </div>
        </section>

        {/* Right info column */}
        <aside className="lg:col-span-5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-5 sm:p-6 flex flex-col justify-between gap-6">
          <div className="space-y-5">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Quy định ghi nhận
            </h2>
            <dl className="divide-y divide-slate-200 dark:divide-slate-800 text-sm">
              <div className="flex items-center justify-between py-3">
                <dt className="text-slate-600 dark:text-slate-400">Ca sáng</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  {settings.morning_start.slice(0, 5)} – {settings.morning_end.slice(0, 5)}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-slate-600 dark:text-slate-400">Ca chiều</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  {settings.afternoon_start.slice(0, 5)} – {settings.afternoon_end.slice(0, 5)}
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-slate-600 dark:text-slate-400">Vật dụng hợp lệ</dt>
                <dd className="text-right text-slate-800 dark:text-slate-200 text-xs font-medium">
                  Bình nước, bình giữ nhiệt, ca có quai
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-slate-600 dark:text-slate-400">Không chấp nhận</dt>
                <dd className="text-right text-red-700 dark:text-red-400 text-xs font-medium">
                  Khung trống, ly nhựa trơn không quai
                </dd>
              </div>
              <div className="flex items-center justify-between py-3">
                <dt className="text-slate-600 dark:text-slate-400">Điểm mỗi lượt duyệt</dt>
                <dd className="font-mono font-medium tabular-nums text-slate-900 dark:text-slate-100">
                  +{settings.points_per_cup} điểm
                </dd>
              </div>
            </dl>
          </div>

          <div className="pt-4 border-t border-slate-200 dark:border-slate-800 space-y-2 text-sm text-slate-600 dark:text-slate-400">
            <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
              <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Quyền riêng tư học sinh</span>
            </div>
            <p className="leading-relaxed">
              Ảnh được phân tích ngay trên máy và không lưu ảnh gốc lên hệ thống. Ở Bản chính thức, hệ thống chỉ nhận ảnh quét trực tiếp từ camera sau để đảm bảo công bằng thi đua.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}

function OutcomeCard({
  outcome,
  cooldownLeft,
  onScanNext,
  onClose,
}: {
  outcome: SubmitOutcome;
  cooldownLeft: number;
  onScanNext: () => void;
  onClose: () => void;
}) {
  const f = outcome.features;
  const primaryHex = f.color_primary_hex ?? f.dominant_color_hex ?? '#94a3b8';
  const colorText = formatColorSummary(f);
  const shapeText = f.shape_tags && f.shape_tags.length > 0 ? f.shape_tags.join(' · ') : '';
  const detailText =
    f.detail_tags && f.detail_tags.length > 0 ? f.detail_tags.join(' · ') : '';
  const scoreText =
    typeof f.confidence_score === 'number' ? `Độ tin cậy ${f.confidence_score}%` : '';

  const compactSummary = [colorText, shapeText, detailText, scoreText]
    .filter(Boolean)
    .join(' · ');

  const warnings: string[] = [];
  if (f.object_verdict === 'plain_plastic_cup') {
    warnings.push('Từ chối ở bản chính: Nghi ly nhựa trơn');
  }
  if (f.screen_suspected) warnings.push('Nghi chụp màn hình');
  if (outcome.isDuplicateFlag) warnings.push('Nghi trùng với lượt đã gửi trong ca');
  if (outcome.isOverQuotaFlag) {
    warnings.push(`Vượt sĩ số (${outcome.sessionTotalAfter}/${outcome.maxStudents})`);
  }

  return (
    <section
      aria-live="polite"
      className={`rounded-2xl border p-5 sm:p-6 space-y-4 ${
        outcome.isTest
          ? 'border-amber-300 dark:border-amber-800/70 bg-amber-50/85 dark:bg-amber-950/30'
          : 'border-emerald-300 dark:border-emerald-900/70 bg-emerald-50/85 dark:bg-emerald-950/30'
      }`}
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="space-y-1">
          <div
            className={`flex items-center gap-2 font-bold text-lg sm:text-xl ${
              outcome.isTest
                ? 'text-amber-900 dark:text-amber-300'
                : 'text-emerald-800 dark:text-emerald-300'
            }`}
          >
            <CheckCircle2 className="w-6 h-6 shrink-0" />
            <span>
              {outcome.isTest
                ? 'Đã ghi nhận thử (không tính điểm chính thức)'
                : 'Lượt thi đua của bạn đã được gửi'}
            </span>
          </div>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            Đã xác nhận mang theo ca/bình · Lớp <strong>{outcome.className}</strong> ·{' '}
            {formatSessionLabel(outcome.session)} ·{' '}
            <strong>
              {outcome.status === 'approved' ? 'Đã tự động duyệt' : 'Chờ duyệt'}
            </strong>
            {f.capture_source === 'file_upload' ? ' · Ảnh tải thử' : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onScanNext}
            disabled={cooldownLeft > 0}
            className={`min-h-[42px] px-4 py-2 rounded-xl text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
              outcome.isTest
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-emerald-600 hover:bg-emerald-700'
            }`}
          >
            <Camera className="w-4 h-4" />
            <span className="tabular-nums">
              {cooldownLeft > 0 ? `Chờ ${cooldownLeft}s...` : 'Quét lượt tiếp theo'}
            </span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] px-3 py-2 rounded-xl border border-slate-300 dark:border-slate-700 bg-white/80 dark:bg-slate-900/80 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
          >
            Đóng
          </button>
        </div>
      </div>

      {/* Compact single-line friendly feature summary */}
      <div className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 pt-3 border-t border-black/10 dark:border-white/10">
        <span
          aria-hidden="true"
          className="w-3 h-3 rounded-xs border border-black/15 dark:border-white/20 shrink-0"
          style={{ backgroundColor: primaryHex }}
        />
        <span className="truncate">{compactSummary || 'Bình / ca nước hợp lệ'}</span>
      </div>

      {warnings.length > 0 && (
        <div className="rounded-xl border border-amber-300 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs font-medium text-amber-950 dark:text-amber-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{warnings.join(' · ')}</span>
        </div>
      )}
    </section>
  );
}
