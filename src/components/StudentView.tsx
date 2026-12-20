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
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  evaluateDuplicateAgainstSession,
  evaluateLiveScanFrame,
  extractBottleFeaturesFromFile,
  extractBottleFeaturesFromVideo,
  formatColorSummary,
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
} from '../types';

const LAST_CLASS_KEY_LIVE = 'eco-bottle-last-class-id';
const LAST_CLASS_KEY_TEST = 'eco-bottle-last-class-id-demo';
const REQUIRED_STABLE_FRAMES = 3;
const SCAN_INTERVAL_MS = 400;

interface SubmitOutcome {
  submissionId: string;
  isTest: boolean;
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

export function StudentView({ mode }: StudentViewProps) {
  const isTest = mode === 'demo';
  const useRemote = isSupabaseConfigured && Boolean(supabase);
  const canOperate = useRemote || isTest;
  const lastClassKey = isTest ? LAST_CLASS_KEY_TEST : LAST_CLASS_KEY_LIVE;

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const stableCountRef = useRef<number>(0);
  const autoLockRef = useRef<boolean>(false);

  const [clock, setClock] = useState(() => getVietnamClock());
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [loadingInit, setLoadingInit] = useState<boolean>(useRemote);
  const [initError, setInitError] = useState<string | null>(null);

  const [sessionCount, setSessionCount] = useState<number | null>(null);
  const [loadingCount, setLoadingCount] = useState(false);

  // Live camera & FaceID-style auto-scan state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [liveHint, setLiveHint] = useState<LiveScanHint | null>(null);
  const [stableProgress, setStableProgress] = useState<number>(0);
  const [uploadDiagnostic, setUploadDiagnostic] = useState<LiveScanHint | null>(null);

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
    stableCountRef.current = 0;
    autoLockRef.current = false;
    setStableProgress(0);
    setLiveHint(null);
    setCameraOpen(false);
    setCameraReady(false);
    setCameraStarting(false);
  }, []);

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
          const count = getDemoSubmissions({ classId, workDate, session }).length;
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
          .select('id,features')
          .eq('class_id', classId)
          .eq('work_date', workDate)
          .eq('session', session);

        if (!error && data) {
          const filteredCount = (data as Pick<Submission, 'id' | 'features'>[]).filter(
            (row) => Boolean(row.features?.is_test) === isTest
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
    async (extracted: BottleFeatures, captureSource: CaptureSource): Promise<boolean> => {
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
            'Không phát hiện bình hoặc ca nước trong khung hình, vui lòng chụp lại gần hơn.',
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

      const dupResult = evaluateDuplicateAgainstSession(
        features,
        existingRows,
        activeSettings.dup_threshold
      );

      const totalAfter = existingRows.length + 1;
      const isOverQuotaFlag = totalAfter > selectedClass.max_students;

      let insertedId = '';
      if (useRemote && supabase) {
        setProcessingStage('Đang gửi kết quả ghi nhận...');
        const insertRes = await supabase
          .from('submissions')
          .insert({
            class_id: selectedClass.id,
            work_date: nowClock.workDate,
            session: activeSession,
            features,
            is_duplicate_flag: dupResult.isDuplicate,
            is_over_quota_flag: isOverQuotaFlag,
            status: 'pending',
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
          features,
          is_duplicate_flag: dupResult.isDuplicate,
          is_over_quota_flag: isOverQuotaFlag,
        });
        insertedId = created.id;
      }

      setSessionCount(totalAfter);
      setOutcome({
        submissionId: insertedId,
        isTest,
        className: selectedClass.name,
        workDate: nowClock.workDate,
        session: activeSession,
        points: activeSettings.points_per_cup,
        features,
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
    if (!canCapture) return;
    setCameraError(null);
    setSubmitError(null);
    setRejectedAttempt(null);
    setUploadDiagnostic(null);
    setOutcome(null);
    stableCountRef.current = 0;
    autoLockRef.current = false;
    setStableProgress(0);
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

  // FaceID-style live auto-scan loop (~400ms interval, immediately discards frame buffer)
  useEffect(() => {
    if (!cameraOpen || !cameraReady || processing) return;

    const timer = window.setInterval(async () => {
      if (autoLockRef.current || !videoRef.current || !cameraReady) return;
      const videoEl = videoRef.current;
      if (videoEl.readyState < 2 || !videoEl.videoWidth) return;

      try {
        const frameFeatures = extractBottleFeaturesFromVideo(videoEl);
        const hint = evaluateLiveScanFrame(frameFeatures);
        setLiveHint(hint);

        if (hint.canAutoCapture) {
          stableCountRef.current += 1;
          setStableProgress(Math.min(REQUIRED_STABLE_FRAMES, stableCountRef.current));

          if (stableCountRef.current >= REQUIRED_STABLE_FRAMES) {
            autoLockRef.current = true;
            setProcessing(true);
            setSubmitError(null);
            setRejectedAttempt(null);
            setProcessingStage('Đã khóa khung hình ổn định — đang gửi ghi nhận...');
            try {
              const saved = await processExtractedFeatures(frameFeatures, 'camera_stream');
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
        } else {
          stableCountRef.current = 0;
          setStableProgress(0);
        }
      } catch {
        // Ignore transient unready frames
      }
    }, SCAN_INTERVAL_MS);

    return () => window.clearInterval(timer);
  }, [cameraOpen, cameraReady, processing, processExtractedFeatures, stopCamera]);

  // Manual fallback shutter button
  const handleManualCapture = async () => {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraReady || processing || autoLockRef.current) return;

    autoLockRef.current = true;
    setProcessing(true);
    setSubmitError(null);
    setRejectedAttempt(null);
    setOutcome(null);
    setProcessingStage('Đang phân tích hình ảnh từ camera...');

    try {
      const extracted = extractBottleFeaturesFromVideo(videoEl);
      stopCamera();
      await processExtractedFeatures(extracted, 'camera_stream');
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

  // Test-mode only file handler (NEVER executed in Official mode)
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
        await processExtractedFeatures(extracted, 'file_upload');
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

  const isScanReady = liveHint?.state === 'ready';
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

                    {/* FaceID-style scan ring overlay */}
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center p-5 gap-3"
                    >
                      <span className="px-3 py-1 rounded-full bg-black/55 text-white text-xs font-medium backdrop-blur-xs">
                        Đưa bình hoặc ca nước vào trong khung quét
                      </span>

                      <div
                        className={`h-[70%] aspect-[3/4] max-w-[78%] rounded-[42%] transition-all duration-200 ${
                          isScanReady
                            ? 'border-[3.5px] border-solid border-emerald-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.42)]'
                            : isScanWarning
                            ? 'border-[3px] border-dashed border-amber-400 shadow-[0_0_0_9999px_rgba(2,6,23,0.48)]'
                            : 'border-[3px] border-dashed border-white/85 shadow-[0_0_0_9999px_rgba(2,6,23,0.48)]'
                        }`}
                      />

                      {/* Stability bar when frame is valid */}
                      {isScanReady && (
                        <div className="w-36 h-1.5 rounded-full bg-white/30 overflow-hidden">
                          <div
                            className="h-full bg-emerald-400 transition-all duration-200"
                            style={{
                              width: `${Math.round((stableProgress / REQUIRED_STABLE_FRAMES) * 100)}%`,
                            }}
                          />
                        </div>
                      )}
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
                      isScanReady
                        ? 'border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-900 dark:text-emerald-200'
                        : isScanWarning
                        ? 'border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-950 dark:text-amber-200'
                        : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {liveHint?.message ?? 'Đưa bình hoặc ca nước vào trong khung quét'}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <button
                      type="button"
                      onClick={handleManualCapture}
                      disabled={!cameraReady || processing}
                      className="sm:col-span-2 min-h-[46px] px-4 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-900 dark:text-slate-100 text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
                    >
                      <Camera className="w-4 h-4 shrink-0" />
                      <span>{processing ? 'Đang ghi nhận...' : 'Chụp thủ công'}</span>
                    </button>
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
                </div>
              ) : (
                <div className="space-y-2.5">
                  <button
                    type="button"
                    onClick={handleOpenCamera}
                    disabled={!canCapture || cameraStarting}
                    className={`w-full min-h-[54px] px-6 py-3.5 rounded-xl font-semibold text-base flex items-center justify-center gap-2.5 transition-all select-none ${
                      canCapture && !cameraStarting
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
  onScanNext,
  onClose,
}: {
  outcome: SubmitOutcome;
  onScanNext: () => void;
  onClose: () => void;
}) {
  const f = outcome.features;
  const primaryHex = f.color_primary_hex ?? f.dominant_color_hex ?? '#94a3b8';
  const colorText = formatColorSummary(f);
  const shapeText = f.shape_tags && f.shape_tags.length > 0 ? f.shape_tags.join(' · ') : '';
  const detailText =
    f.detail_tags && f.detail_tags.length > 0 ? f.detail_tags.join(' · ') : '';

  const compactSummary = [colorText, shapeText, detailText].filter(Boolean).join(' · ');

  const warnings: string[] = [];
  if (f.object_verdict === 'plain_plastic_cup') {
    warnings.push('Từ chối ở bản chính: Nghi ly nhựa trơn');
  }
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
            {formatSessionLabel(outcome.session)}
            {f.capture_source === 'file_upload' ? ' · Ảnh tải thử' : ''}
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onScanNext}
            className={`min-h-[42px] px-4 py-2 rounded-xl text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer ${
              outcome.isTest
                ? 'bg-amber-600 hover:bg-amber-700'
                : 'bg-emerald-600 hover:bg-emerald-700'
            }`}
          >
            <Camera className="w-4 h-4" />
            <span>Quét lượt tiếp theo</span>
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
