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
  CheckCircle2,
  Clock,
  Loader2,
  RefreshCw,
  RotateCw,
  Upload,
  XCircle,
} from 'lucide-react';
import { APP_CONFIG } from '../config';
import {
  disposeCanvas,
  fileToModelCanvas,
  loadAiModel,
  predictTwoFrames,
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
  type SecondaryFeatureResult,
} from '../lib/bottleSignature';
import {
  captureGuideFrameCanvas,
  hammingDistanceHex,
  runFramePreCheck,
  type FrameIssueCode,
} from '../lib/frameCheck';
import {
  fetchAppSettings,
  isSupabaseConfigured,
  supabase,
} from '../lib/supabase';
import {
  evaluateClassShift,
  formatSessionLabel,
  getAllowedSessionForClass,
  getVietnamClock,
  GRADE_SHIFTS_STORAGE_KEY,
  loadGradeShiftMap,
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
  margin: number;
  scores: { binh_ca_nhan: number; khong_hop_le: number };
  bodyBaseRatio?: number;
  zoneColors?: {
    top: string;
    middle: string;
    bottom: string;
  };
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
  margin?: number;
  scores?: { binh_ca_nhan: number; khong_hop_le: number };
}

interface StudentViewProps {
  mode: AppMode;
}

export function StudentView({ mode }: StudentViewProps) {
  const isTest = mode === 'demo';
  const useRemote = !isTest && isSupabaseConfigured && Boolean(supabase);

  const [settings, setSettings] = useState<AppSettings>(DEFAULT_APP_SETTINGS);
  const [gradeShifts, setGradeShifts] = useState<GradeShiftMap>(() => loadGradeShiftMap());
  const [classes, setClasses] = useState<SchoolClass[]>([]);
  const [selectedClassId, setSelectedClassId] = useState<string>('');
  const [loadingInit, setLoadingInit] = useState(true);
  const [initError, setInitError] = useState<string | null>(null);
  const [clock, setClock] = useState(() => getVietnamClock());

  // AI Model loading state (only runs prediction in Phase 2 after user taps Capture)
  const [modelStatus, setModelStatus] = useState<ModelLoadStatus>('idle');
  const [modelError, setModelError] = useState<string | null>(null);

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Phase 1 lightweight object-in-frame indicator state (no auto-capture!)
  const [phase, setPhase] = useState<CapturePhase>('align_front');
  const [frameCode, setFrameCode] = useState<FrameIssueCode>('empty');
  const [frameMessage, setFrameMessage] = useState('Đưa bình vào trong khung hình');
  const [captureNotice, setCaptureNotice] = useState<string | null>(null);

  // Captured discrete snapshots
  const frontCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const frontDHashRef = useRef<string | null>(null);
  const [frontCapturedPreview, setFrontCapturedPreview] = useState<string | null>(null);
  const prevSigRef = useRef<Float32Array | null>(null);
  const frozenTicksRef = useRef(0);

  // Sandbox optional 2-photo upload (completely absent/blocked in Production)
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingUploadFront, setPendingUploadFront] = useState<File | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Outcomes & state
  const [processing, setProcessing] = useState(false);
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

  // Keep grade shift preferences synced when Admin updates them
  useEffect(() => {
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
  }, []);

  // Cooldown timer
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const id = window.setTimeout(() => setCooldownSec((prev) => Math.max(0, prev - 1)), 1000);
    return () => window.clearTimeout(id);
  }, [cooldownSec]);

  // Preload Teachable Machine model in background so Phase 2 is fast
  const startLoadModel = useCallback(() => {
    setModelError(null);
    loadAiModel((status, err) => {
      setModelStatus(status);
      if (err) setModelError(err);
    }).catch(() => {
      // Error state handled via callback
    });
  }, []);

  useEffect(() => {
    startLoadModel();
  }, [startLoadModel]);

  // Load settings & classes
  useEffect(() => {
    let active = true;
    const loadInit = async () => {
      setLoadingInit(true);
      setInitError(null);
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
          if (!active) return;
          setSettings(demoSettings);
          setClasses(demoClasses);
          if (savedId && demoClasses.some((c) => c.id === savedId)) {
            setSelectedClassId(savedId);
          } else if (demoClasses.length > 0) {
            setSelectedClassId(demoClasses[0].id);
          }
          return;
        }

        if (!supabase) {
          throw new Error('Chưa cấu hình kết nối Supabase cho Bản chính thức.');
        }

        const [settingsRes, classesRes] = await Promise.all([
          fetchAppSettings({ includePin: false }),
          supabase
            .from('classes')
            .select('id,name,max_students')
            .order('name', { ascending: true }),
        ]);

        if (!active) return;
        if (settingsRes.data) {
          setSettings({ ...DEFAULT_APP_SETTINGS, ...settingsRes.data });
        }
        if (classesRes.error) {
          throw new Error('Không thể tải danh sách lớp từ hệ thống.');
        }
        const rows = (classesRes.data ?? []) as SchoolClass[];
        setClasses(rows);
        if (savedId && rows.some((c) => c.id === savedId)) {
          setSelectedClassId(savedId);
        } else if (rows.length > 0) {
          setSelectedClassId(rows[0].id);
        }
      } catch (err) {
        if (!active) return;
        setInitError(
          err instanceof Error ? err.message : 'Không thể tải dữ liệu lớp học.'
        );
      } finally {
        if (active) setLoadingInit(false);
      }
    };
    void loadInit();
    return () => {
      active = false;
    };
  }, [isTest, useRemote]);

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
    disposeCanvas(frontCanvasRef.current);
    frontCanvasRef.current = null;
    frontDHashRef.current = null;
    setFrontCapturedPreview(null);
    prevSigRef.current = null;
    frozenTicksRef.current = 0;
    setPendingUploadFront(null);
    setCaptureNotice(null);
    setFrameCode('empty');
    setFrameMessage('Đưa bình vào trong khung hình');
    setPhase('align_front');
  }, []);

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
    setCameraReady(false);
    setCameraOpen(false);
  }, []);

  useEffect(() => {
    return () => {
      stopCamera();
      clearSnapshots();
    };
  }, [stopCamera, clearSnapshots]);

  const openCamera = useCallback(async () => {
    setCameraError(null);
    setSubmitError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);
    setUploadError(null);

    if (!selectedClass) {
      setSubmitError('Vui lòng chọn lớp trước khi mở camera.');
      return;
    }

    if (!isTest && !shiftEval.isAllowedNow) {
      setSubmitError(shiftEval.reason ?? 'Hiện chưa đúng ca học của lớp.');
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Trình duyệt không hỗ trợ mở camera trực tiếp. Hãy dùng Chrome hoặc Safari bản mới và cấp quyền camera.'
      );
      return;
    }

    clearSnapshots();
    setCameraOpen(true);
    setCameraReady(false);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 960 },
          height: { ideal: 1280 },
        },
        audio: false,
      });
      streamRef.current = stream;
      const videoEl = videoRef.current;
      if (videoEl) {
        videoEl.srcObject = stream;
        await videoEl.play();
        setCameraReady(true);
      }
    } catch {
      setCameraOpen(false);
      setCameraReady(false);
      setCameraError(
        'Không thể mở camera. Vui lòng cấp quyền camera trong cài đặt trình duyệt rồi bấm thử lại.'
      );
    }
  }, [selectedClass, isTest, shiftEval, clearSnapshots]);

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
      if (!selectedClass) return;
      setPhase('analyzing');
      setProcessing(true);
      setCaptureNotice(null);

      let prediction: AiPredictionResult;
      let secondary: SecondaryFeatureResult;
      try {
        // Compute local-only 3-zone color signature & body/base ratio BEFORE disposing canvases
        secondary = extractBottleSecondaryFeatures(frontCanvas);
        prediction = await predictTwoFrames(frontCanvas, rotateCanvas);
      } catch (err) {
        disposeCanvas(frontCanvas);
        disposeCanvas(rotateCanvas);
        frontCanvasRef.current = null;
        setFrontCapturedPreview(null);
        setProcessing(false);
        stopCamera();
        setRejectedOutcome({
          title: 'Chưa thể chạy AI',
          reason:
            err instanceof Error
              ? err.message
              : 'Lỗi tải hoặc chạy mô hình AI. Vui lòng thử lại.',
        });
        return;
      } finally {
        // STRICT PRIVACY: immediately wipe pixel buffers after inference
        disposeCanvas(frontCanvas);
        disposeCanvas(rotateCanvas);
        frontCanvasRef.current = null;
        setFrontCapturedPreview(null);
      }

      const outOfShiftSandbox = isTest && !shiftEval.isAllowedNow;
      const effectiveSession: SessionType =
        shiftEval.activeSession ?? getAllowedSessionForClass(selectedClass.name, gradeShifts);
      const minPct = Math.round(APP_CONFIG.AI_MIN_CONFIDENCE * 100);
      const minMarginPct = Math.round(APP_CONFIG.AI_MIN_MARGIN * 100);
      const validPct = Math.round(prediction.scores.binh_ca_nhan * 100);
      const invalidPct = Math.round(prediction.scores.khong_hop_le * 100);
      const marginPct = Math.round(prediction.margin * 100);

      if (!isTest && !shiftEval.isAllowedNow) {
        setProcessing(false);
        stopCamera();
        setRejectedOutcome({
          title: 'Ngoài ca ghi nhận',
          reason: shiftEval.reason ?? 'Hiện chưa đúng ca học của lớp.',
          confidence: prediction.confidence,
          margin: prediction.margin,
          scores: prediction.scores,
        });
        return;
      }

      // Strict AI 2-class auto-approval: binh_ca_nhan >= 70% AND (binh_ca_nhan - khong_hop_le) >= 25%
      if (!prediction.isValid) {
        setProcessing(false);
        stopCamera();
        let reason: string;
        if (prediction.rejectReason === 'invalid_label') {
          reason = `AI nhận diện không hợp lệ (${invalidPct}%). Hãy đặt bình/ca cá nhân rõ nét vào giữa khung rồi chụp lại.`;
        } else if (prediction.rejectReason === 'low_margin') {
          reason = `Chênh lệch 2 nhãn chưa đạt ${minMarginPct}% (hiện tại: ${marginPct}%). Hãy đặt bình rõ ràng vào vùng trung tâm và chụp lại.`;
        } else {
          reason = `Điểm bình cá nhân chưa đạt ${minPct}% (hiện tại: ${validPct}%). Hãy chọn nơi đủ sáng, đặt bình vào giữa khung rồi chụp lại.`;
        }
        setRejectedOutcome({
          title: 'Chưa đạt yêu cầu',
          reason,
          confidence: prediction.confidence,
          margin: prediction.margin,
          scores: prediction.scores,
        });
        return;
      }

      if (APP_CONFIG.SECONDARY_CHECK.enabled && !secondary.passed) {
        setProcessing(false);
        stopCamera();
        setRejectedOutcome({
          title: 'Chưa đạt kiểm tra phụ',
          reason:
            secondary.reason ??
            'Đặc trưng ảnh chưa rõ nét. Hãy đặt bình ngay giữa khung và chụp lại.',
          confidence: prediction.confidence,
          margin: prediction.margin,
          scores: prediction.scores,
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
              setProcessing(false);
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
          margin: prediction.margin,
          scores: prediction.scores,
          bodyBaseRatio: secondary.bodyToBaseRatio,
          zoneColors: {
            top: toRgb(secondary.signature.top),
            middle: toRgb(secondary.signature.middle),
            bottom: toRgb(secondary.signature.bottom),
          },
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
      } finally {
        setProcessing(false);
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
      stopCamera,
      refreshClassTodayCount,
    ]
  );

  // User clicks Shutter Button:
  // Step 1 -> captures front view cleanly
  // Step 2 -> captures rotated view cleanly -> immediately triggers Phase 2 AI once
  const handleShutterClick = () => {
    const videoEl = videoRef.current;
    if (!videoEl || !cameraReady || processing) return;

    const rect = videoEl.getBoundingClientRect();
    const check = runFramePreCheck(videoEl, rect.width, rect.height, prevSigRef.current, 0);
    setFrameCode(check.code);
    setFrameMessage(check.message);

    if (check.code === 'frozen') {
      setCaptureNotice(check.message);
      return;
    }

    setCaptureNotice(null);

    if (phase === 'align_front') {
      try {
        const frontCanvas = captureGuideFrameCanvas(videoEl, rect.width, rect.height);
        disposeCanvas(frontCanvasRef.current);
        frontCanvasRef.current = frontCanvas;
        frontDHashRef.current = check.dhash;
        // Tiny ephemeral preview thumbnail held in memory only until Phase 2 ends
        setFrontCapturedPreview(frontCanvas.toDataURL('image/jpeg', 0.6));
        setPhase('align_rotate');
      } catch {
        setCaptureNotice('Chưa chụp được ảnh mặt trước, hãy thử lại.');
      }
      return;
    }

    if (phase === 'align_rotate') {
      const frontCanvas = frontCanvasRef.current;
      const frontHash = frontDHashRef.current;
      if (!frontCanvas || !frontHash) {
        setPhase('align_front');
        return;
      }

      const diff = hammingDistanceHex(frontHash, check.dhash);
      if (diff < APP_CONFIG.SCAN_GUIDE.rotationMinDiff) {
        setCaptureNotice('Góc chụp còn quá giống ảnh 1 — hãy xoay nhẹ bình khoảng 1/3 vòng rồi bấm chụp lại.');
        return;
      }

      try {
        const rotateCanvas = captureGuideFrameCanvas(videoEl, rect.width, rect.height);
        void runAiOnCapturedPair(frontCanvas, rotateCanvas, 'camera_stream', frontHash, check.dhash);
      } catch {
        setCaptureNotice('Chưa chụp được ảnh góc xoay, hãy thử lại.');
      }
    }
  };

  const handleRetakeFront = () => {
    disposeCanvas(frontCanvasRef.current);
    frontCanvasRef.current = null;
    frontDHashRef.current = null;
    setFrontCapturedPreview(null);
    setCaptureNotice(null);
    setPhase('align_front');
  };

  // Sandbox-only 2-photo upload test
  const processUploadedFile = async (file: File) => {
    if (!isTest || !selectedClass || modelStatus !== 'ready' || processing) return;
    setUploadError(null);
    setRejectedOutcome(null);
    setApprovedOutcome(null);

    if (!file.type.startsWith('image/')) {
      setUploadError('Vui lòng chọn tệp hình ảnh hợp lệ.');
      return;
    }

    if (!pendingUploadFront) {
      setPendingUploadFront(file);
      return;
    }

    setProcessing(true);
    try {
      const [c1, c2] = await Promise.all([
        fileToModelCanvas(pendingUploadFront),
        fileToModelCanvas(file),
      ]);
      setPendingUploadFront(null);
      await runAiOnCapturedPair(c1, c2, 'file_upload', 'upload-front', 'upload-rotate');
    } catch (err) {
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

  const canStartCamera =
    Boolean(selectedClass) &&
    cooldownSec === 0 &&
    modelStatus === 'ready' &&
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

      {/* AI Model Load Status Banner */}
      {modelStatus === 'loading' && (
        <div className="rounded-xl border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-900 flex items-center gap-2.5">
          <Loader2 className="w-4 h-4 shrink-0 animate-spin text-sky-600" />
          <span>Đang tải mô hình AI... (chỉ mất vài giây ở lần đầu)</span>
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
            Ngưỡng AI {Math.round(APP_CONFIG.AI_MIN_CONFIDENCE * 100)}%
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

            <div className="pt-3 border-t border-sky-200/70 flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600">
              <span className="tabular-nums">
                Bình cá nhân: {Math.round(approvedOutcome.scores.binh_ca_nhan * 100)}% · Không hợp lệ:{' '}
                {Math.round(approvedOutcome.scores.khong_hop_le * 100)}% · Chênh lệch:{' '}
                {Math.round(approvedOutcome.margin * 100)}%
              </span>
              <button
                type="button"
                onClick={handleScanAgain}
                disabled={cooldownSec > 0}
                className="min-h-[40px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-medium inline-flex items-center gap-2 transition-colors disabled:opacity-60 cursor-pointer"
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
                {rejectedOutcome.scores && (
                  <p className="text-xs text-rose-800/80 tabular-nums pt-0.5">
                    Bình cá nhân: {Math.round(rejectedOutcome.scores.binh_ca_nhan * 100)}% · Không hợp lệ:{' '}
                    {Math.round(rejectedOutcome.scores.khong_hop_le * 100)}%
                    {typeof rejectedOutcome.margin === 'number' &&
                      ` · Chênh lệch: ${Math.round(rejectedOutcome.margin * 100)}%`}
                  </p>
                )}
              </div>
            </div>
            <div className="flex justify-end">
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
            <div className="relative w-full aspect-[3/4] max-h-[460px] rounded-2xl overflow-hidden bg-slate-900 border border-slate-300">
              <video
                ref={videoRef}
                playsInline
                muted
                autoPlay
                className="w-full h-full object-cover"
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
                  : phase === 'align_rotate' && isFrameReady
                  ? 'Đã vào vùng trung tâm — Xoay nhẹ bình rồi bấm Chụp ảnh 2'
                  : frameMessage}
              </span>
            </div>

              {captureNotice && (
                <p className="text-xs font-medium text-rose-600 px-1">
                  {captureNotice}
                </p>
              )}

              {/* Discrete Capture Controls — always clickable when camera is ready */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={handleShutterClick}
                  disabled={!cameraReady || processing || phase === 'analyzing'}
                  className="flex-1 min-h-[46px] px-4 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>
                    {phase === 'align_rotate'
                      ? 'Chụp ảnh 2 (góc xoay)'
                      : 'Chụp ảnh 1 (mặt trước)'}
                  </span>
                </button>

              {phase === 'align_rotate' && !processing && (
                <button
                  type="button"
                  onClick={handleRetakeFront}
                  className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-sm font-medium whitespace-nowrap cursor-pointer"
                >
                  Chụp lại ảnh 1
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  stopCamera();
                  clearSnapshots();
                }}
                disabled={processing}
                className="min-h-[46px] px-3.5 rounded-xl border border-slate-300 bg-white text-slate-700 hover:bg-slate-100 text-sm font-medium whitespace-nowrap cursor-pointer"
              >
                Đóng
              </button>
            </div>
          </div>
        )}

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
                      : modelStatus === 'loading'
                      ? 'Đang tải mô hình AI...'
                      : 'Mở camera chụp ảnh'}
                  </span>
                </button>

                {/* Sandbox ONLY: optional 2-photo upload test */}
                {isTest && (
                  <>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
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

              {isTest && pendingUploadFront && (
                <p className="text-xs text-sky-700">
                  Đã nhận ảnh mặt trước ({pendingUploadFront.name}). Chọn thêm ảnh góc xoay để chạy AI.
                </p>
              )}
            </div>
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
