import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type SetStateAction,
} from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Camera,
  Check,
  CheckCircle2,
  Compass,
  ImagePlus,
  Loader2,
  RotateCw,
  Ruler,
  Scan,
  Trash2,
  Upload,
  Video,
  VideoOff,
  X,
} from 'lucide-react';
import type {
  LightingPreset,
  RoomReplicaScene,
  RoomWallSlotId,
  WallCaptureOrientation,
  WallCornerQuad,
} from '../types/pole';
import { isDarkLighting } from '../utils/poleConfig';
import {
  buildFourWallRoomReplica,
  detectCornerQuadAndAspectFromDataUrl,
  estimateFourWallDimensions,
  rotateWallSlotsClockwise,
  swapWallSlots,
  WALL_SLOT_META,
  WALL_SLOT_ORDER,
} from '../utils/fourWallReconstructor';
import {
  computeDefaultDepthQuad,
  evaluateRoomAlignmentSummary,
  evaluateWallAlignmentQuality,
  type WallAlignmentGrade,
} from '../utils/cvCornerWarp';
import {
  extractCompassReading,
  getIdealSlotHeadingDeg,
  getTurnGuidanceForTargetSlot,
  headingToWallSlot,
  needsIOSCompassPermission,
  normalizeHeadingDeg,
  requestCompassPermission,
  toWallCaptureOrientation,
  type CompassReading,
  type DeviceOrientationEventLike,
} from '../utils/compassSensor';

type CornerKey = 'tl' | 'tr' | 'br' | 'bl';
type DragHandleTarget = { kind: 'wall' | 'depth'; key: CornerKey };
const CORNER_KEYS: CornerKey[] = ['tl', 'tr', 'br', 'bl'];
const CORNER_LABELS: Record<CornerKey, { full: string; tag: string; depthFull: string; depthTag: string }> = {
  tl: { full: 'Top-Left corner', tag: 'TL', depthFull: 'Top-Left depth', depthTag: 'D-TL' },
  tr: { full: 'Top-Right corner', tag: 'TR', depthFull: 'Top-Right depth', depthTag: 'D-TR' },
  br: { full: 'Bottom-Right corner', tag: 'BR', depthFull: 'Bottom-Right depth', depthTag: 'D-BR' },
  bl: { full: 'Bottom-Left corner', tag: 'BL', depthFull: 'Bottom-Left depth', depthTag: 'D-BL' },
};

function getGradeBadgeClasses(grade: WallAlignmentGrade, isDark: boolean): string {
  if (grade === 'excellent') {
    return isDark
      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-300'
      : 'bg-emerald-50 border-emerald-300 text-emerald-700';
  }
  if (grade === 'good') {
    return isDark
      ? 'bg-teal-500/18 border-teal-400/45 text-teal-200'
      : 'bg-teal-50 border-teal-300 text-teal-700';
  }
  if (grade === 'fair') {
    return isDark
      ? 'bg-amber-500/18 border-amber-400/45 text-amber-200'
      : 'bg-amber-50 border-amber-300 text-amber-800';
  }
  return isDark
    ? 'bg-rose-500/18 border-rose-400/45 text-rose-200'
    : 'bg-rose-50 border-rose-300 text-rose-700';
}

function getGradeStrokeHex(grade: WallAlignmentGrade): string {
  if (grade === 'excellent') return '#34d399';
  if (grade === 'good') return '#2dd4bf';
  if (grade === 'fair') return '#fbbf24';
  return '#fb7185';
}

function buildQuadOuterMaskPath(q: WallCornerQuad): string {
  const tlx = (q.tl.u * 100).toFixed(2);
  const tly = (q.tl.v * 100).toFixed(2);
  const trx = (q.tr.u * 100).toFixed(2);
  const tryy = (q.tr.v * 100).toFixed(2);
  const brx = (q.br.u * 100).toFixed(2);
  const bry = (q.br.v * 100).toFixed(2);
  const blx = (q.bl.u * 100).toFixed(2);
  const bly = (q.bl.v * 100).toFixed(2);
  return `M0,0 H100 V100 H0 Z M${tlx},${tly} L${trx},${tryy} L${brx},${bry} L${blx},${bly} Z`;
}

function lerpPt(
  a: { u: number; v: number },
  b: { u: number; v: number },
  t: number
): { x: number; y: number } {
  return {
    x: (a.u + (b.u - a.u) * t) * 100,
    y: (a.v + (b.v - a.v) * t) * 100,
  };
}

interface RoomCaptureModalProps {
  open: boolean;
  lighting: LightingPreset;
  ceilingHeightCm: number;
  photos: Record<RoomWallSlotId, string | null>;
  onChangePhotos: Dispatch<SetStateAction<Record<RoomWallSlotId, string | null>>>;
  orientations: Record<RoomWallSlotId, WallCaptureOrientation | null>;
  onChangeOrientations: Dispatch<
    SetStateAction<Record<RoomWallSlotId, WallCaptureOrientation | null>>
  >;
  cornerQuads: Record<RoomWallSlotId, WallCornerQuad | null>;
  onChangeCornerQuads: Dispatch<SetStateAction<Record<RoomWallSlotId, WallCornerQuad | null>>>;
  onClose: () => void;
  onGenerateRoom: (scene: RoomReplicaScene) => void;
}

export function RoomCaptureModal({
  open,
  lighting,
  ceilingHeightCm,
  photos,
  onChangePhotos,
  orientations,
  onChangeOrientations,
  cornerQuads,
  onChangeCornerQuads,
  onClose,
  onGenerateRoom,
}: RoomCaptureModalProps) {
  // 1st slot is 'back' internally (rendered straight ahead in 3D as "Front Facing")
  const [activeSlot, setActiveSlot] = useState<RoomWallSlotId>('back');
  const [inputMode, setInputMode] = useState<'camera' | 'preview'>('camera');
  const [cameraReady, setCameraReady] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [swapSource, setSwapSource] = useState<RoomWallSlotId | null>(null);
  const [isGenerating, setIsGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const [draggingHandle, setDraggingHandle] = useState<DragHandleTarget | null>(null);
  const [isDetectingCorners, setIsDetectingCorners] = useState(false);
  const [wallAspects, setWallAspects] = useState<Partial<Record<RoomWallSlotId, number>>>({});

  // Phone Compass & Tilt Sensor State
  const [compassReading, setCompassReading] = useState<CompassReading | null>(null);
  const [compassPermission, setCompassPermission] = useState<
    'idle' | 'needs-permission' | 'granted' | 'denied'
  >('idle');
  const [referenceHeadingDeg, setReferenceHeadingDeg] = useState<number | null>(null);
  const [autoSelectByCompass, setAutoSelectByCompass] = useState(true);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const singleUploadRef = useRef<HTMLInputElement | null>(null);
  const batchUploadRef = useRef<HTMLInputElement | null>(null);
  const previewImgRef = useRef<HTMLImageElement | null>(null);
  const liveCompassRef = useRef<CompassReading | null>(null);
  const manualSlotSelectUntilRef = useRef<number>(0);

  // Refs for smooth, zero-stale-closure window-level corner pin dragging
  const activeSlotRef = useRef<RoomWallSlotId>(activeSlot);
  const cornerQuadsRef = useRef(cornerQuads);
  activeSlotRef.current = activeSlot;
  cornerQuadsRef.current = cornerQuads;

  const isDark = isDarkLighting(lighting);

  const capturedCount = WALL_SLOT_ORDER.filter((slot) => Boolean(photos[slot])).length;
  const allCaptured = capturedCount === 4;
  const activePhoto = photos[activeSlot];
  const activeQuad = cornerQuads[activeSlot];
  const activeMeta = WALL_SLOT_META[activeSlot];

  const activeQuality = useMemo(
    () => (activeQuad ? evaluateWallAlignmentQuality(activeQuad) : null),
    [activeQuad]
  );

  const roomAlignment = useMemo(
    () => evaluateRoomAlignmentSummary(cornerQuads),
    [cornerQuads]
  );

  const liveEstimatedDims = useMemo(() => {
    if (capturedCount === 0) return null;
    return estimateFourWallDimensions(wallAspects, ceilingHeightCm, cornerQuads);
  }, [capturedCount, wallAspects, ceilingHeightCm, cornerQuads]);

  const compassMatch =
    compassReading && referenceHeadingDeg !== null
      ? headingToWallSlot(compassReading.headingDeg, referenceHeadingDeg)
      : null;

  const targetTurnGuidance =
    compassReading && referenceHeadingDeg !== null
      ? getTurnGuidanceForTargetSlot(compassReading.headingDeg, referenceHeadingDeg, activeSlot)
      : null;

  const runCvCornerDetection = useCallback(
    async (slot: RoomWallSlotId, dataUrl: string) => {
      try {
        setIsDetectingCorners(true);
        const { quad, aspectRatio } = await detectCornerQuadAndAspectFromDataUrl(dataUrl);
        onChangeCornerQuads((prev) => ({ ...prev, [slot]: quad }));
        setWallAspects((prev) => ({ ...prev, [slot]: aspectRatio }));
      } catch {
        // Fallback handled inside buildFourWallRoomReplica
      } finally {
        setIsDetectingCorners(false);
      }
    },
    [onChangeCornerQuads]
  );

  // Automatically detect corners & image aspects for any loaded wall photo
  useEffect(() => {
    if (!open) return;
    for (const slot of WALL_SLOT_ORDER) {
      const url = photos[slot];
      if (url && (!cornerQuads[slot] || wallAspects[slot] === undefined)) {
        void runCvCornerDetection(slot, url);
      }
    }
  }, [open, photos, cornerQuads, wallAspects, runCvCornerDetection]);

  // Smooth window-level pointer tracking so ALL 4 green wall dots AND ALL 4 cyan depth dots move freely
  useEffect(() => {
    if (!draggingHandle) return;

    const handleWindowPointerMove = (e: PointerEvent) => {
      const imgEl = previewImgRef.current;
      const slot = activeSlotRef.current;
      const quad = cornerQuadsRef.current[slot];
      if (!imgEl || !quad) return;

      const rect = imgEl.getBoundingClientRect();
      if (rect.width < 12 || rect.height < 12) return;

      e.preventDefault();

      const rawU = (e.clientX - rect.left) / rect.width;
      const rawV = (e.clientY - rect.top) / rect.height;

      if (draggingHandle.kind === 'wall') {
        let u = Math.max(0.01, Math.min(0.99, rawU));
        let v = Math.max(0.01, Math.min(0.99, rawV));

        // Keep wall corners strictly ordered so the homography quad never self-intersects
        if (draggingHandle.key === 'tl') {
          u = Math.min(u, quad.tr.u - 0.16);
          v = Math.min(v, quad.bl.v - 0.16);
        } else if (draggingHandle.key === 'tr') {
          u = Math.max(u, quad.tl.u + 0.16);
          v = Math.min(v, quad.br.v - 0.16);
        } else if (draggingHandle.key === 'br') {
          u = Math.max(u, quad.bl.u + 0.16);
          v = Math.max(v, quad.tr.v + 0.16);
        } else if (draggingHandle.key === 'bl') {
          u = Math.min(u, quad.br.u - 0.16);
          v = Math.max(v, quad.tl.v + 0.16);
        }

        const updated: WallCornerQuad = {
          ...quad,
          [draggingHandle.key]: { u: Number(u.toFixed(4)), v: Number(v.toFixed(4)) },
          depthQuad: quad.depthQuad ?? computeDefaultDepthQuad(quad),
          source: 'user-adjusted',
        };
        onChangeCornerQuads((prev) => ({ ...prev, [slot]: updated }));
      } else {
        // Depth dots can be pulled outward into the padded margin (-0.12..1.12) for deep corridors
        // or inward toward the green wall corners for shallower rooms.
        const currentDepth = quad.depthQuad ?? computeDefaultDepthQuad(quad);
        let u = Math.max(-0.12, Math.min(1.12, rawU));
        let v = Math.max(-0.12, Math.min(1.12, rawV));

        if (draggingHandle.key === 'tl') {
          u = Math.min(u, currentDepth.tr.u - 0.12);
          v = Math.min(v, currentDepth.bl.v - 0.12);
        } else if (draggingHandle.key === 'tr') {
          u = Math.max(u, currentDepth.tl.u + 0.12);
          v = Math.min(v, currentDepth.br.v - 0.12);
        } else if (draggingHandle.key === 'br') {
          u = Math.max(u, currentDepth.bl.u + 0.12);
          v = Math.max(v, currentDepth.tr.v + 0.12);
        } else if (draggingHandle.key === 'bl') {
          u = Math.min(u, currentDepth.br.u - 0.12);
          v = Math.max(v, currentDepth.tl.v + 0.12);
        }

        const updated: WallCornerQuad = {
          ...quad,
          depthQuad: {
            ...currentDepth,
            [draggingHandle.key]: { u: Number(u.toFixed(4)), v: Number(v.toFixed(4)) },
          },
          source: 'user-adjusted',
        };
        onChangeCornerQuads((prev) => ({ ...prev, [slot]: updated }));
      }
    };

    const handleWindowPointerEnd = () => {
      setDraggingHandle(null);
    };

    window.addEventListener('pointermove', handleWindowPointerMove, { passive: false });
    window.addEventListener('pointerup', handleWindowPointerEnd);
    window.addEventListener('pointercancel', handleWindowPointerEnd);
    return () => {
      window.removeEventListener('pointermove', handleWindowPointerMove);
      window.removeEventListener('pointerup', handleWindowPointerEnd);
      window.removeEventListener('pointercancel', handleWindowPointerEnd);
    };
  }, [draggingHandle, onChangeCornerQuads]);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraError('Live camera unavailable on this device. Upload photos of your 4 walls instead.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCameraReady(true);
    } catch {
      setCameraError('Camera access unavailable. Use Upload Photo to add each wall.');
    }
  }, [stopCamera]);

  // Live phone compass & tilt orientation listener (iOS webkitCompassHeading + Android deviceorientationabsolute)
  useEffect(() => {
    if (!open) {
      liveCompassRef.current = null;
      setCompassReading(null);
      return;
    }

    if (needsIOSCompassPermission() && compassPermission === 'idle') {
      setCompassPermission('needs-permission');
      return;
    }
    if (compassPermission === 'needs-permission' || compassPermission === 'denied') {
      return;
    }

    let lastEmit = 0;
    const handleOrientation = (e: Event) => {
      const now = performance.now();
      if (now - lastEmit < 75) return;
      const ev = e as unknown as DeviceOrientationEventLike;
      const screenAngle =
        typeof window !== 'undefined' && window.screen?.orientation?.angle
          ? window.screen.orientation.angle
          : 0;
      const reading = extractCompassReading(ev, screenAngle);
      if (!reading) return;
      lastEmit = now;
      liveCompassRef.current = reading;
      setCompassReading(reading);
    };

    window.addEventListener('deviceorientationabsolute', handleOrientation, true);
    window.addEventListener('deviceorientation', handleOrientation, true);
    return () => {
      window.removeEventListener('deviceorientationabsolute', handleOrientation, true);
      window.removeEventListener('deviceorientation', handleOrientation, true);
    };
  }, [open, compassPermission]);

  // Auto-select wall slot as user turns around the room once reference heading is locked
  useEffect(() => {
    if (
      !open ||
      !autoSelectByCompass ||
      !compassMatch ||
      inputMode !== 'camera' ||
      swapSource !== null
    ) {
      return;
    }
    if (Date.now() < manualSlotSelectUntilRef.current) return;
    if (Math.abs(compassMatch.offsetFromIdealDeg) <= 30 && compassMatch.slot !== activeSlot) {
      setActiveSlot(compassMatch.slot);
    }
  }, [open, autoSelectByCompass, compassMatch, inputMode, swapSource, activeSlot]);

  const handleEnableIOSCompass = async () => {
    const res = await requestCompassPermission();
    setCompassPermission(res === 'granted' ? 'granted' : 'denied');
  };

  const handleLockReferenceHeading = () => {
    if (!compassReading) return;
    const refDeg = normalizeHeadingDeg(
      compassReading.headingDeg - getIdealSlotHeadingDeg(activeSlot)
    );
    setReferenceHeadingDeg(refDeg);
  };

  // Manage camera stream lifecycle strictly while modal is open & in camera mode
  useEffect(() => {
    if (!open) {
      stopCamera();
      setSwapSource(null);
      setDraggingHandle(null);
      setGenError(null);
      return;
    }
    if (inputMode === 'camera') {
      void startCamera();
    } else {
      stopCamera();
    }
    return () => {
      stopCamera();
    };
  }, [open, inputMode, startCamera, stopCamera]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isGenerating) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, isGenerating, onClose]);

  const advanceToNextEmptySlot = useCallback(
    (nextPhotos: Record<RoomWallSlotId, string | null>, fromSlot: RoomWallSlotId) => {
      const startIdx = WALL_SLOT_ORDER.indexOf(fromSlot);
      for (let step = 1; step <= WALL_SLOT_ORDER.length; step++) {
        const candidate = WALL_SLOT_ORDER[(startIdx + step) % WALL_SLOT_ORDER.length];
        if (!nextPhotos[candidate]) {
          setActiveSlot(candidate);
          return;
        }
      }
    },
    []
  );

  const handleCaptureFromCamera = () => {
    const video = videoRef.current;
    if (!video || !cameraReady || video.videoWidth < 16 || video.videoHeight < 16) return;

    const maxDim = 1024;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    const w = Math.max(120, Math.round(video.videoWidth * scale));
    const h = Math.max(120, Math.round(video.videoHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.88);

    const liveHeading = liveCompassRef.current;
    const capturedOrientation = toWallCaptureOrientation(liveHeading);

    if (liveHeading && referenceHeadingDeg === null) {
      setReferenceHeadingDeg(
        normalizeHeadingDeg(liveHeading.headingDeg - getIdealSlotHeadingDeg(activeSlot))
      );
    }

    const slotCaptured = activeSlot;
    const next = { ...photos, [slotCaptured]: dataUrl };
    onChangePhotos(next);
    onChangeOrientations((prev) => ({ ...prev, [slotCaptured]: capturedOrientation }));
    void runCvCornerDetection(slotCaptured, dataUrl);
    setGenError(null);
    manualSlotSelectUntilRef.current = Date.now() + 1400;
    advanceToNextEmptySlot(next, slotCaptured);
  };

  const readFileAsDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') resolve(reader.result);
        else reject(new Error('Could not read image file'));
      };
      reader.onerror = () => reject(new Error('Failed to load selected image'));
      reader.readAsDataURL(file);
    });

  const handleSingleWallFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      const slotUploaded = activeSlot;
      const dataUrl = await readFileAsDataUrl(files[0]);
      const next = { ...photos, [slotUploaded]: dataUrl };
      onChangePhotos(next);
      onChangeOrientations((prev) => ({ ...prev, [slotUploaded]: null }));
      onChangeCornerQuads((prev) => ({ ...prev, [slotUploaded]: null }));
      setInputMode('preview');
      setGenError(null);
      await runCvCornerDetection(slotUploaded, dataUrl);
    } catch {
      setGenError('Could not read that image. Please try another photo.');
    } finally {
      e.target.value = '';
    }
  };

  const handleBatchUploadChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []).slice(0, 4);
    if (files.length === 0) return;
    try {
      const urls = await Promise.all(files.map(readFileAsDataUrl));
      const next: Record<RoomWallSlotId, string | null> = { ...photos };
      const nextOrient: Record<RoomWallSlotId, WallCaptureOrientation | null> = { ...orientations };
      const nextQuads: Record<RoomWallSlotId, WallCornerQuad | null> = { ...cornerQuads };
      const updatedSlots: { slot: RoomWallSlotId; url: string }[] = [];

      if (urls.length === 4) {
        // Exact requested order: 1. Front Facing -> 2. Back Wall -> 3. Left Side -> 4. Right Side
        WALL_SLOT_ORDER.forEach((slot, idx) => {
          next[slot] = urls[idx];
          nextOrient[slot] = null;
          nextQuads[slot] = null;
          updatedSlots.push({ slot, url: urls[idx] });
        });
      } else {
        const startIdx = WALL_SLOT_ORDER.indexOf(activeSlot);
        const orderedSlots = [
          ...WALL_SLOT_ORDER.slice(startIdx),
          ...WALL_SLOT_ORDER.slice(0, startIdx),
        ];
        const emptyFirst = [
          ...orderedSlots.filter((s) => !next[s]),
          ...orderedSlots.filter((s) => Boolean(next[s])),
        ];
        urls.forEach((url, idx) => {
          const targetSlot = emptyFirst[idx];
          if (targetSlot) {
            next[targetSlot] = url;
            nextOrient[targetSlot] = null;
            nextQuads[targetSlot] = null;
            updatedSlots.push({ slot: targetSlot, url });
          }
        });
      }

      onChangePhotos(next);
      onChangeOrientations(nextOrient);
      onChangeCornerQuads(nextQuads);
      setInputMode('preview');
      setGenError(null);
      if (updatedSlots.length > 0) {
        setActiveSlot(updatedSlots[0].slot);
      }

      // Run fast CV corner detection across all uploaded wall photos in parallel
      setIsDetectingCorners(true);
      const detectedPairs = await Promise.all(
        updatedSlots.map(async ({ slot, url }) => {
          try {
            const res = await detectCornerQuadAndAspectFromDataUrl(url);
            return [slot, res] as const;
          } catch {
            return [slot, null] as const;
          }
        })
      );
      onChangeCornerQuads((prev) => {
        const merged = { ...prev };
        for (const [slot, res] of detectedPairs) {
          if (res) merged[slot] = res.quad;
        }
        return merged;
      });
      setWallAspects((prev) => {
        const merged = { ...prev };
        for (const [slot, res] of detectedPairs) {
          if (res) merged[slot] = res.aspectRatio;
        }
        return merged;
      });
      setIsDetectingCorners(false);
    } catch {
      setIsDetectingCorners(false);
      setGenError('Could not load one or more selected images.');
    } finally {
      e.target.value = '';
    }
  };

  const handlePinPointerDown =
    (kind: 'wall' | 'depth', ck: CornerKey) => (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      e.stopPropagation();
      setDraggingHandle({ kind, key: ck });
    };

  const handleResetActiveDepth = () => {
    const q = cornerQuads[activeSlot];
    if (!q) return;
    onChangeCornerQuads((prev) => ({
      ...prev,
      [activeSlot]: {
        ...q,
        depthQuad: computeDefaultDepthQuad(q),
      },
    }));
  };

  const handleSlotClick = (slot: RoomWallSlotId) => {
    manualSlotSelectUntilRef.current = Date.now() + 2500;
    if (swapSource) {
      if (swapSource === slot) {
        setSwapSource(null);
        return;
      }
      const fromSlot = swapSource;
      onChangePhotos((prev) => swapWallSlots(prev, fromSlot, slot));
      onChangeOrientations((prev) => swapWallSlots(prev, fromSlot, slot));
      onChangeCornerQuads((prev) => swapWallSlots(prev, fromSlot, slot));
      setWallAspects((prev) => {
        const next = { ...prev };
        const tmp = next[fromSlot];
        next[fromSlot] = next[slot];
        next[slot] = tmp;
        return next;
      });
      setSwapSource(null);
      setActiveSlot(slot);
      return;
    }
    setActiveSlot(slot);
    if (photos[slot]) {
      setInputMode('preview');
    } else {
      setInputMode('camera');
    }
  };

  const handleRotateAll = () => {
    setSwapSource(null);
    onChangePhotos((prev) => rotateWallSlotsClockwise(prev));
    onChangeOrientations((prev) => rotateWallSlotsClockwise(prev));
    onChangeCornerQuads((prev) => rotateWallSlotsClockwise(prev));
  };

  const handleClearWall = (slot: RoomWallSlotId) => {
    onChangePhotos((prev) => ({ ...prev, [slot]: null }));
    onChangeOrientations((prev) => ({ ...prev, [slot]: null }));
    onChangeCornerQuads((prev) => ({ ...prev, [slot]: null }));
    setWallAspects((prev) => {
      const next = { ...prev };
      delete next[slot];
      return next;
    });
    if (swapSource === slot) setSwapSource(null);
    if (activeSlot === slot) setInputMode('camera');
  };

  const handleGenerate = async () => {
    if (!allCaptured || isGenerating) return;
    setIsGenerating(true);
    setGenError(null);
    try {
      const completePhotos: Record<RoomWallSlotId, string> = {
        back: photos.back!,
        right: photos.right!,
        front: photos.front!,
        left: photos.left!,
      };
      const replica = await buildFourWallRoomReplica(completePhotos, ceilingHeightCm, {
        orientations,
        cornerQuads,
      });
      stopCamera();
      onGenerateRoom(replica);
    } catch {
      setGenError(
        'Failed to generate 3D seamless room. Please check your 4 wall photos and try again.'
      );
    } finally {
      setIsGenerating(false);
    }
  };

  if (!open) return null;

  const panelGlass = isDark
    ? 'bg-[#10131e]/92 border-white/15 text-zinc-100 shadow-[0_28px_72px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)]'
    : 'bg-white/92 border-stone-900/12 text-stone-900 shadow-[0_24px_64px_rgba(15,23,42,0.22),inset_0_1px_0_rgba(255,255,255,0.9)]';

  const mutedText = isDark ? 'text-zinc-400' : 'text-stone-500';
  const dividerClass = isDark ? 'border-white/10' : 'border-stone-900/10';
  const btnIdle = isDark
    ? 'bg-white/[0.06] hover:bg-white/[0.14] border-white/14 text-zinc-100'
    : 'bg-white/80 hover:bg-white border-stone-900/12 text-stone-800';
  const btnActive = isDark
    ? 'bg-violet-500/35 border-violet-300/65 text-white'
    : 'bg-violet-700 text-white border-violet-700';

  const liveCompassArrowDeg =
    compassReading && referenceHeadingDeg !== null
      ? normalizeHeadingDeg(compassReading.headingDeg - referenceHeadingDeg)
      : compassReading
        ? compassReading.headingDeg
        : null;

  const activeStrokeHex = activeQuality ? getGradeStrokeHex(activeQuality.grade) : '#34d399';
  const activeDepthQuad = activeQuad ? activeQuad.depthQuad ?? computeDefaultDepthQuad(activeQuad) : null;
  const activeDepthAxisLabel = activeSlot === 'back' || activeSlot === 'front' ? 'Room Depth' : 'Room Width';

  // Compute proportional top-down Room Plan preview box reflecting exact calculated W x D ratio
  const planDims = (() => {
    const w = liveEstimatedDims?.roomWidthM ?? 3.6;
    const d = liveEstimatedDims?.roomDepthM ?? 3.6;
    const maxDim = Math.max(w, d, 0.1);
    const maxPx = 104;
    const minPx = 56;
    const boxW = Math.round(Math.max(minPx, (w / maxDim) * maxPx));
    const boxH = Math.round(Math.max(minPx, (d / maxDim) * maxPx));
    return { boxW, boxH, w, d };
  })();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-black/55 backdrop-blur-md animate-dock-panel"
      role="dialog"
      aria-modal="true"
      aria-label="Capture Your Room — 4 Wall Photos"
      data-testid="room-capture-modal"
    >
      <div
        className={`w-full max-w-[820px] max-h-[95dvh] flex flex-col rounded-2xl border backdrop-blur-2xl backdrop-saturate-150 overflow-hidden ${panelGlass}`}
      >
        {/* Header */}
        <div className={`px-3.5 sm:px-5 py-2.5 sm:py-3 border-b flex items-center justify-between gap-3 ${dividerClass}`}>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
                Capture Your Room
              </h2>
              <span
                className={`px-2 py-0.5 rounded-full font-mono text-[10.5px] font-bold tabular-nums border ${
                  allCaptured
                    ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-400'
                    : isDark
                      ? 'bg-white/8 border-white/12 text-zinc-300'
                      : 'bg-stone-100 border-stone-300 text-stone-700'
                }`}
                data-testid="capture-wall-counter"
              >
                {capturedCount}/4 Walls
              </span>
              {roomAlignment.evaluatedCount > 0 && (
                <span
                  className={`px-2 py-0.5 rounded-full font-mono text-[10px] font-bold tabular-nums border inline-flex items-center gap-1 ${getGradeBadgeClasses(
                    roomAlignment.grade,
                    isDark
                  )}`}
                  data-testid="room-alignment-summary"
                >
                  {roomAlignment.grade === 'excellent' || roomAlignment.grade === 'good' ? (
                    <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                  ) : (
                    <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                  )}
                  <span>
                    {roomAlignment.label} · {roomAlignment.overallPct}%
                  </span>
                </span>
              )}
              {compassReading && (
                <span
                  className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full font-mono text-[10px] font-semibold bg-violet-500/15 border border-violet-400/35 text-violet-400"
                  data-testid="compass-live-badge"
                >
                  <Compass className="w-3 h-3" aria-hidden="true" />
                  <span>{Math.round(compassReading.headingDeg)}°</span>
                </span>
              )}
            </div>
            <p className={`text-[11px] truncate ${mutedText}`}>
              Order: 1 Front Facing → 2 Back Wall → 3 Left Side → 4 Right Side. Drag green dots for wall corners &amp; cyan dots for room depth.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={isGenerating}
            aria-label="Close Capture Your Room"
            data-testid="close-room-capture"
            className={`p-1.5 rounded-xl border shrink-0 transition-colors ${btnIdle}`}
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 min-h-0 overflow-y-auto p-3.5 sm:p-4 space-y-3">
          {/* Active Wall Workspace + Mini Room Plan */}
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_190px] gap-3 items-stretch">
            {/* Left Column: Unobstructed Header Bar -> Pure Corner Stage -> Action Bar */}
            <div
              className={`rounded-xl border overflow-hidden flex flex-col ${
                isDark ? 'border-white/14 bg-[#0a0d15]' : 'border-stone-900/12 bg-stone-950'
              }`}
            >
              {/* Top Bar (Outside Photo Canvas so TL/TR Green Pins Are NEVER Blocked) */}
              <div className="px-3 py-2 bg-black/75 border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-white">
                <div className="min-w-0 flex items-center gap-2">
                  <span className="px-1.5 py-0.5 rounded-md bg-violet-600 text-[10px] font-bold font-mono shrink-0">
                    #{activeMeta.stepNumber}
                  </span>
                  <span className="text-xs font-bold shrink-0">{activeMeta.title}</span>
                  {inputMode === 'preview' && activeQuality && activeQuad ? (
                    <span
                      className={`px-2 py-0.5 rounded-full border text-[10px] font-mono font-bold inline-flex items-center gap-1 ${getGradeBadgeClasses(
                        activeQuality.grade,
                        true
                      )}`}
                      data-testid="cv-lock-badge"
                    >
                      <span>
                        {activeQuad.source === 'user-adjusted'
                          ? `Aligned ${activeQuality.scorePct}%`
                          : `${activeQuality.label} ${activeQuality.scorePct}%`}
                      </span>
                    </span>
                  ) : (
                    <span className="text-[10.5px] text-zinc-300 hidden md:inline truncate">
                      · {activeMeta.hint}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  {inputMode === 'preview' && activePhoto && (
                    <>
                      <button
                        type="button"
                        onClick={handleResetActiveDepth}
                        data-testid="reset-depth-dots-btn"
                        title="Reset cyan depth dots to automatic perspective rays"
                        className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-sky-400/40 text-sky-200 text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <span>Reset Depth</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void runCvCornerDetection(activeSlot, activePhoto)}
                        disabled={isDetectingCorners}
                        data-testid="auto-cv-corners-btn"
                        title="Re-run automatic CV corner detection on this wall"
                        className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-emerald-400/40 text-emerald-200 text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                      >
                        <Scan className="w-3 h-3" aria-hidden="true" />
                        <span>Auto CV</span>
                      </button>
                    </>
                  )}
                  {activePhoto && (
                    <button
                      type="button"
                      onClick={() => setInputMode((m) => (m === 'camera' ? 'preview' : 'camera'))}
                      data-testid="toggle-capture-camera-mode"
                      className="px-2 py-1 rounded-lg bg-white/10 hover:bg-white/20 border border-white/18 text-white text-[10.5px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap"
                    >
                      {inputMode === 'camera' ? (
                        <>
                          <Check className="w-3 h-3 text-emerald-400" aria-hidden="true" />
                          <span>Corners</span>
                        </>
                      ) : (
                        <>
                          <Video className="w-3 h-3 text-violet-300" aria-hidden="true" />
                          <span>Camera</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </div>

              {/* Pre-Processing Wall Alignment Quality + Depth Legend Strip */}
              {inputMode === 'preview' && activePhoto && activeQuality && (
                <div
                  className="px-3 py-1.5 bg-white/[0.04] border-b border-white/10 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-zinc-200"
                  data-testid="wall-alignment-feedback"
                  data-alignment-grade={activeQuality.grade}
                  data-alignment-score={activeQuality.scorePct}
                >
                  <div className="flex flex-wrap items-center gap-2.5 min-w-0">
                    <span className="inline-flex items-center gap-1 text-emerald-300 font-semibold">
                      <span className="w-2 h-2 rounded-full bg-emerald-400 inline-block" />
                      Wall Corners
                    </span>
                    <span className="inline-flex items-center gap-1 text-sky-300 font-semibold">
                      <span className="w-2 h-2 rounded-full bg-sky-400 inline-block" />
                      Depth Dots ({activeDepthAxisLabel})
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0 font-mono text-[10px] text-zinc-400">
                    <span>Tilt {activeQuality.tiltDeg}°</span>
                    <span>·</span>
                    <span>Wall {activeQuality.coveragePct}%</span>
                  </div>
                </div>
              )}

              {/* Pure Unobstructed Photo / Camera Stage (Generous padding keeps outer cyan depth pins 100% grabbable!) */}
              <div className="relative flex-1 min-h-[246px] sm:min-h-[282px] p-7 sm:p-8 flex items-center justify-center bg-[#090c14] overflow-visible">
                {inputMode === 'preview' && activePhoto ? (
                  <div
                    className="relative inline-flex max-w-full items-center justify-center select-none touch-none"
                    data-testid="cv-corner-stage"
                  >
                    <img
                      ref={previewImgRef}
                      src={activePhoto}
                      alt={`${activeMeta.title} captured view`}
                      draggable={false}
                      className="block max-w-full max-h-[238px] sm:max-h-[264px] w-auto h-auto object-contain pointer-events-none select-none rounded-sm"
                    />

                    {/* Visual Corner Highlight Overlay + Cyan Perspective Depth Rays + 8 Freely Draggable Pins */}
                    {activeQuad && activeDepthQuad && (
                      <div
                        className="absolute inset-0 z-20 pointer-events-none"
                        data-testid="cv-corner-overlay"
                        data-cv-source={activeQuad.source}
                        data-cv-confidence={Math.round(activeQuad.confidence * 100)}
                      >
                        <svg
                          className="absolute inset-0 w-full h-full overflow-visible"
                          viewBox="0 0 100 100"
                          preserveAspectRatio="none"
                          aria-hidden="true"
                        >
                          {/* Subtle darkened vignette OUTSIDE the detected wall quad */}
                          <path
                            d={buildQuadOuterMaskPath(activeQuad)}
                            fill="rgba(5, 8, 16, 0.42)"
                            fillRule="evenodd"
                          />

                          {/* Outer Cyan Depth Frame (connects DTL -> DTR -> DBR -> DBL) */}
                          <polygon
                            points={`${activeDepthQuad.tl.u * 100},${activeDepthQuad.tl.v * 100} ${activeDepthQuad.tr.u * 100},${activeDepthQuad.tr.v * 100} ${activeDepthQuad.br.u * 100},${activeDepthQuad.br.v * 100} ${activeDepthQuad.bl.u * 100},${activeDepthQuad.bl.v * 100}`}
                            fill="none"
                            stroke="#38bdf8"
                            strokeOpacity="0.48"
                            strokeWidth="1.25"
                            strokeDasharray="3 2.5"
                            vectorEffect="non-scaling-stroke"
                          />

                          {/* 4 Cyan Perspective Depth Rays radiating from Wall Corners -> Depth Dots */}
                          {CORNER_KEYS.map((ck) => (
                            <line
                              key={`ray-${ck}`}
                              x1={activeQuad[ck].u * 100}
                              y1={activeQuad[ck].v * 100}
                              x2={activeDepthQuad[ck].u * 100}
                              y2={activeDepthQuad[ck].v * 100}
                              stroke="#38bdf8"
                              strokeOpacity="0.88"
                              strokeWidth="1.8"
                              strokeDasharray="3.5 2"
                              vectorEffect="non-scaling-stroke"
                            />
                          ))}

                          {/* Subtle 3x3 internal perspective alignment grid lines */}
                          {[1 / 3, 2 / 3].map((t) => {
                            const topP = lerpPt(activeQuad.tl, activeQuad.tr, t);
                            const botP = lerpPt(activeQuad.bl, activeQuad.br, t);
                            const leftP = lerpPt(activeQuad.tl, activeQuad.bl, t);
                            const rightP = lerpPt(activeQuad.tr, activeQuad.br, t);
                            return (
                              <g key={t}>
                                <line
                                  x1={topP.x}
                                  y1={topP.y}
                                  x2={botP.x}
                                  y2={botP.y}
                                  stroke={activeStrokeHex}
                                  strokeOpacity="0.34"
                                  strokeWidth="0.32"
                                  vectorEffect="non-scaling-stroke"
                                />
                                <line
                                  x1={leftP.x}
                                  y1={leftP.y}
                                  x2={rightP.x}
                                  y2={rightP.y}
                                  stroke={activeStrokeHex}
                                  strokeOpacity="0.34"
                                  strokeWidth="0.32"
                                  vectorEffect="non-scaling-stroke"
                                />
                              </g>
                            );
                          })}

                          {/* Primary Wall Corner Polygon Highlight */}
                          <polygon
                            points={`${activeQuad.tl.u * 100},${activeQuad.tl.v * 100} ${activeQuad.tr.u * 100},${activeQuad.tr.v * 100} ${activeQuad.br.u * 100},${activeQuad.br.v * 100} ${activeQuad.bl.u * 100},${activeQuad.bl.v * 100}`}
                            fill="rgba(52, 211, 153, 0.08)"
                            stroke={activeStrokeHex}
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                          />
                        </svg>

                        {/* 4 Large Touch-Friendly Freely Draggable Cyan Depth Dots (D-TL, D-TR, D-BR, D-BL) */}
                        {CORNER_KEYS.map((ck) => {
                          const pt = activeDepthQuad[ck];
                          const isDragging =
                            draggingHandle?.kind === 'depth' && draggingHandle.key === ck;
                          const labelPos =
                            ck === 'tl'
                              ? '-top-3.5 -left-1'
                              : ck === 'tr'
                                ? '-top-3.5 -right-1'
                                : ck === 'br'
                                  ? '-bottom-3.5 -right-1'
                                  : '-bottom-3.5 -left-1';
                          return (
                            <button
                              key={`depth-${ck}`}
                              type="button"
                              onPointerDown={handlePinPointerDown('depth', ck)}
                              aria-label={`Drag ${CORNER_LABELS[ck].depthFull} dot of ${activeMeta.title}`}
                              data-testid={`cv-depth-pin-${ck}`}
                              data-u={pt.u.toFixed(4)}
                              data-v={pt.v.toFixed(4)}
                              style={{
                                left: `${(pt.u * 100).toFixed(2)}%`,
                                top: `${(pt.v * 100).toFixed(2)}%`,
                              }}
                              className="absolute -translate-x-1/2 -translate-y-1/2 z-30 pointer-events-auto touch-none select-none w-11 h-11 flex items-center justify-center cursor-grab active:cursor-grabbing focus:outline-none group"
                            >
                              <span
                                className={`w-4.5 h-4.5 rounded-full border-2 flex items-center justify-center transition-transform shadow-[0_2px_10px_rgba(0,0,0,0.85)] ${
                                  isDragging
                                    ? 'border-white bg-sky-400 scale-125 ring-4 ring-sky-400/45'
                                    : 'border-sky-300 bg-[#071521]/90 group-hover:scale-115 group-hover:ring-2 group-hover:ring-sky-400/50'
                                }`}
                              >
                                <span
                                  className={`w-1.5 h-1.5 rounded-full ${
                                    isDragging ? 'bg-black' : 'bg-sky-300'
                                  }`}
                                />
                              </span>
                              <span
                                className={`absolute ${labelPos} px-1 py-0.2 rounded bg-sky-950/90 text-[7.5px] font-mono font-bold text-sky-200 border border-sky-400/45 pointer-events-none leading-tight`}
                              >
                                {CORNER_LABELS[ck].depthTag}
                              </span>
                            </button>
                          );
                        })}

                        {/* 4 Large Touch-Friendly Freely Draggable Green Wall Corner Dots (TL, TR, BR, BL) */}
                        {CORNER_KEYS.map((ck) => {
                          const pt = activeQuad[ck];
                          const isDragging =
                            draggingHandle?.kind === 'wall' && draggingHandle.key === ck;
                          const labelPos =
                            ck === 'tl'
                              ? 'top-7 left-1/2 -translate-x-1/2'
                              : ck === 'tr'
                                ? 'top-7 left-1/2 -translate-x-1/2'
                                : ck === 'br'
                                  ? 'bottom-7 left-1/2 -translate-x-1/2'
                                  : 'bottom-7 left-1/2 -translate-x-1/2';
                          return (
                            <button
                              key={`wall-${ck}`}
                              type="button"
                              onPointerDown={handlePinPointerDown('wall', ck)}
                              aria-label={`Drag ${CORNER_LABELS[ck].full} of ${activeMeta.title}`}
                              data-testid={`cv-corner-pin-${ck}`}
                              data-u={pt.u.toFixed(4)}
                              data-v={pt.v.toFixed(4)}
                              style={{
                                left: `${(pt.u * 100).toFixed(2)}%`,
                                top: `${(pt.v * 100).toFixed(2)}%`,
                              }}
                              className="absolute -translate-x-1/2 -translate-y-1/2 z-40 pointer-events-auto touch-none select-none w-11 h-11 flex items-center justify-center cursor-grab active:cursor-grabbing focus:outline-none group"
                            >
                              <span
                                className={`w-5 h-5 rounded-full border-2 flex items-center justify-center transition-transform shadow-[0_2px_10px_rgba(0,0,0,0.85)] ${
                                  isDragging
                                    ? 'border-white bg-emerald-400 scale-125 ring-4 ring-emerald-400/45'
                                    : 'border-emerald-300 bg-black/85 group-hover:scale-115 group-hover:ring-2 group-hover:ring-emerald-400/50'
                                }`}
                              >
                                <span
                                  className={`w-2 h-2 rounded-full ${
                                    isDragging ? 'bg-black' : 'bg-emerald-400'
                                  }`}
                                />
                              </span>
                              <span
                                className={`absolute ${labelPos} px-1 py-0.2 rounded bg-black/85 text-[8px] font-mono font-bold text-emerald-300 border border-emerald-400/35 pointer-events-none leading-tight`}
                              >
                                {CORNER_LABELS[ck].tag}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="relative w-full h-full min-h-[220px] rounded-lg overflow-hidden bg-black/60 flex items-center justify-center">
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className={`w-full h-full max-h-[270px] object-cover ${cameraReady ? 'opacity-100' : 'opacity-0'}`}
                    />
                    {cameraReady && (
                      <div className="pointer-events-none absolute inset-0">
                        <div className="absolute inset-x-6 top-[16%] border-t border-dashed border-white/45" />
                        <div className="absolute inset-x-6 bottom-[12%] border-b border-dashed border-white/30" />
                        <div className="absolute inset-y-6 left-[12%] border-l border-white/25" />
                        <div className="absolute inset-y-6 right-[12%] border-r border-white/25" />
                        {targetTurnGuidance && (
                          <div className="absolute left-1/2 top-3 -translate-x-1/2 px-2.5 py-0.5 rounded-full bg-black/75 backdrop-blur-md border border-white/15 text-[10.5px] font-semibold text-white flex items-center gap-1.5">
                            <Compass
                              className={`w-3 h-3 ${targetTurnGuidance.aligned ? 'text-emerald-400' : 'text-violet-300'}`}
                              aria-hidden="true"
                            />
                            <span>{targetTurnGuidance.label}</span>
                          </div>
                        )}
                      </div>
                    )}
                    {!cameraReady && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 p-4 text-center">
                        {cameraError ? (
                          <>
                            <VideoOff className="w-7 h-7 text-zinc-400" aria-hidden="true" />
                            <p className="text-xs text-zinc-300 max-w-xs">{cameraError}</p>
                          </>
                        ) : (
                          <>
                            <Loader2 className="w-6 h-6 text-violet-400 animate-spin" aria-hidden="true" />
                            <p className="text-xs text-zinc-300">Opening camera for {activeMeta.title}…</p>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => singleUploadRef.current?.click()}
                          className="px-3 py-1.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
                        >
                          <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                          <span>Upload {activeMeta.title} Photo</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom Action Bar (Outside Photo Canvas so BL/BR Green Pins Are NEVER Blocked) */}
              <div className="px-3 py-2 bg-black/75 border-t border-white/10 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => singleUploadRef.current?.click()}
                  data-testid="upload-single-wall-btn"
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/18 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <Upload className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>{activePhoto ? 'Replace Photo' : 'Upload Photo'}</span>
                </button>

                {inputMode === 'camera' && cameraReady ? (
                  <button
                    type="button"
                    onClick={handleCaptureFromCamera}
                    data-testid="shutter-capture-wall-btn"
                    className="px-4 py-1.5 rounded-lg bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-[0_6px_20px_rgba(124,58,237,0.45)] transition-all active:scale-95"
                  >
                    <Camera className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Capture #{activeMeta.stepNumber} {activeMeta.shortLabel}</span>
                  </button>
                ) : (
                  <span className="hidden sm:inline-flex items-center gap-1.5 text-[10.5px] font-medium">
                    {draggingHandle ? (
                      <span className={draggingHandle.kind === 'depth' ? 'text-sky-300' : 'text-emerald-300'}>
                        Moving{' '}
                        {draggingHandle.kind === 'depth'
                          ? CORNER_LABELS[draggingHandle.key].depthFull
                          : CORNER_LABELS[draggingHandle.key].full}
                        …
                      </span>
                    ) : (
                      <span className="text-zinc-300">
                        <strong className="text-emerald-300">Green</strong> = corners ·{' '}
                        <strong className="text-sky-300">Cyan</strong> = {activeDepthAxisLabel.toLowerCase()}
                      </span>
                    )}
                  </span>
                )}

                <button
                  type="button"
                  onClick={() => batchUploadRef.current?.click()}
                  data-testid="upload-batch-walls-btn"
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 border border-white/18 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 transition-colors"
                >
                  <ImagePlus className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Upload 4</span>
                </button>
              </div>
            </div>

            {/* Right Sidebar: Top-Down Room Plan (1 Front -> 2 Back -> 3 L -> 4 R) + Live Calculated Dimensions */}
            <div
              className={`rounded-xl border p-3 flex flex-row sm:flex-col items-center justify-between gap-2.5 ${
                isDark ? 'bg-white/[0.04] border-white/10' : 'bg-stone-50/90 border-stone-900/10'
              }`}
            >
              {/* Top-Down Proportional 4-Wall Room Diagram (reflects exact calculated non-square W x D) */}
              <div className="flex flex-col items-center gap-1.5">
                <span className={`text-[10px] font-semibold uppercase tracking-wider ${mutedText}`}>
                  Room Plan
                </span>
                <div className="w-[116px] h-[112px] flex items-center justify-center">
                  <div
                    className="relative flex items-center justify-center transition-all duration-200"
                    style={{ width: `${planDims.boxW}px`, height: `${planDims.boxH}px` }}
                    data-testid="room-plan-footprint"
                  >
                    <div
                      className={`relative w-7 h-7 rounded-full border border-dashed flex items-center justify-center text-[8px] font-mono ${
                        isDark ? 'border-white/25 text-zinc-400' : 'border-stone-400 text-stone-500'
                      }`}
                    >
                      {liveCompassArrowDeg !== null ? (
                        <div
                          className="w-full h-full flex items-start justify-center transition-transform duration-100"
                          style={{ transform: `rotate(${liveCompassArrowDeg}deg)` }}
                          aria-hidden="true"
                        >
                          <span className="w-1.5 h-1.5 rounded-full bg-violet-500 -mt-0.5 shadow-[0_0_6px_rgba(139,92,246,0.9)]" />
                        </div>
                      ) : (
                        <span>Pole</span>
                      )}
                    </div>

                    {/* 1. Front Facing Wall (Top / Ahead of camera) */}
                    <button
                      type="button"
                      onClick={() => handleSlotClick('back')}
                      className={`absolute top-0 left-3.5 right-3.5 h-4 rounded text-[8.5px] font-bold truncate transition-all ${
                        activeSlot === 'back'
                          ? 'bg-violet-600 text-white ring-2 ring-violet-400/50'
                          : photos.back
                            ? 'bg-emerald-500/85 text-white'
                            : isDark
                              ? 'bg-white/12 text-zinc-300'
                              : 'bg-stone-200 text-stone-700'
                      }`}
                    >
                      1 F
                    </button>

                    {/* 2. Back Wall (Bottom / Behind camera) */}
                    <button
                      type="button"
                      onClick={() => handleSlotClick('front')}
                      className={`absolute bottom-0 left-3.5 right-3.5 h-4 rounded text-[8.5px] font-bold truncate transition-all ${
                        activeSlot === 'front'
                          ? 'bg-violet-600 text-white ring-2 ring-violet-400/50'
                          : photos.front
                            ? 'bg-emerald-500/85 text-white'
                            : isDark
                              ? 'bg-white/12 text-zinc-300'
                              : 'bg-stone-200 text-stone-700'
                      }`}
                    >
                      2 B
                    </button>

                    {/* 3. Left Side Wall */}
                    <button
                      type="button"
                      onClick={() => handleSlotClick('left')}
                      className={`absolute left-0 top-4.5 bottom-4.5 w-4 rounded text-[8px] font-bold flex items-center justify-center transition-all ${
                        activeSlot === 'left'
                          ? 'bg-violet-600 text-white ring-2 ring-violet-400/50'
                          : photos.left
                            ? 'bg-emerald-500/85 text-white'
                            : isDark
                              ? 'bg-white/12 text-zinc-300'
                              : 'bg-stone-200 text-stone-700'
                      }`}
                    >
                      L
                    </button>

                    {/* 4. Right Side Wall */}
                    <button
                      type="button"
                      onClick={() => handleSlotClick('right')}
                      className={`absolute right-0 top-4.5 bottom-4.5 w-4 rounded text-[8px] font-bold flex items-center justify-center transition-all ${
                        activeSlot === 'right'
                          ? 'bg-violet-600 text-white ring-2 ring-violet-400/50'
                          : photos.right
                            ? 'bg-emerald-500/85 text-white'
                            : isDark
                              ? 'bg-white/12 text-zinc-300'
                              : 'bg-stone-200 text-stone-700'
                      }`}
                    >
                      R
                    </button>
                  </div>
                </div>
              </div>

              {/* Live Calculated Room Dimensions from Photos + Depth Dots */}
              {liveEstimatedDims && (
                <div
                  className={`w-full rounded-lg border px-2.5 py-2 text-center ${
                    isDark
                      ? 'bg-violet-500/10 border-violet-400/30 text-zinc-100'
                      : 'bg-violet-50/90 border-violet-200 text-stone-800'
                  }`}
                  data-testid="live-calculated-dims"
                  data-room-width-m={liveEstimatedDims.roomWidthM.toFixed(2)}
                  data-room-depth-m={liveEstimatedDims.roomDepthM.toFixed(2)}
                  data-room-height-cm={liveEstimatedDims.ceilingHeightCm}
                >
                  <div className="flex items-center justify-center gap-1 text-[9.5px] font-semibold uppercase tracking-wider text-violet-400">
                    <Ruler className="w-3 h-3" aria-hidden="true" />
                    <span>Auto Room Size</span>
                  </div>
                  <div className="mt-0.5 font-mono text-[11px] font-bold tabular-nums">
                    {liveEstimatedDims.roomWidthM.toFixed(2)}m × {liveEstimatedDims.roomDepthM.toFixed(2)}m
                  </div>
                  <div className={`font-mono text-[9.5px] tabular-nums ${mutedText}`}>
                    W × D · H {(liveEstimatedDims.ceilingHeightCm / 100).toFixed(2)}m (
                    {Math.floor(liveEstimatedDims.ceilingHeightCm / 30.48)}&apos;
                    {Math.round((liveEstimatedDims.ceilingHeightCm % 30.48) / 2.54)}&quot;)
                  </div>
                </div>
              )}

              {/* Compass + Mistake-Proof Reorder Controls */}
              <div className="flex flex-col gap-1.5 w-full max-w-[172px]">
                {compassPermission === 'needs-permission' ? (
                  <button
                    type="button"
                    onClick={handleEnableIOSCompass}
                    data-testid="enable-compass-btn"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-violet-500/50 bg-violet-600/15 hover:bg-violet-600/25 text-[10.5px] font-semibold inline-flex items-center justify-center gap-1.5 text-violet-500 transition-colors"
                  >
                    <Compass className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                    <span>Enable Compass</span>
                  </button>
                ) : compassReading ? (
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => setAutoSelectByCompass((v) => !v)}
                      data-testid="toggle-compass-auto-btn"
                      aria-pressed={autoSelectByCompass}
                      title="Automatically pick the wall slot using your phone compass"
                      className={`flex-1 px-2 py-1 rounded-lg border text-[10px] font-semibold inline-flex items-center justify-center gap-1 transition-colors ${
                        autoSelectByCompass ? btnActive : btnIdle
                      }`}
                    >
                      <Compass className="w-3 h-3 shrink-0" aria-hidden="true" />
                      <span>{Math.round(compassReading.headingDeg)}° Auto</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleLockReferenceHeading}
                      title={`Set current heading as ${activeMeta.title}`}
                      className={`px-1.5 py-1 rounded-lg border text-[10px] font-semibold transition-colors ${btnIdle}`}
                    >
                      0°
                    </button>
                  </div>
                ) : (
                  <div
                    className={`px-2 py-1 rounded-lg border text-[9.5px] flex items-center justify-center gap-1 ${
                      isDark
                        ? 'border-white/10 bg-white/[0.03] text-zinc-400'
                        : 'border-stone-200 bg-white/60 text-stone-500'
                    }`}
                    data-testid="compass-standby-pill"
                  >
                    <Compass className="w-3 h-3 shrink-0 opacity-75" aria-hidden="true" />
                    <span className="truncate">Phone Compass Ready</span>
                  </div>
                )}

                <button
                  type="button"
                  onClick={() => setSwapSource((prev) => (prev ? null : activeSlot))}
                  disabled={capturedCount < 1}
                  data-testid="swap-walls-btn"
                  className={`w-full px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 ${
                    swapSource ? btnActive : btnIdle
                  }`}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{swapSource ? 'Pick 2nd Wall…' : 'Swap Walls'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleRotateAll}
                  disabled={capturedCount < 1}
                  data-testid="rotate-walls-btn"
                  title="Shift all 4 wall photos 90° clockwise"
                  className={`w-full px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors disabled:opacity-40 ${btnIdle}`}
                >
                  <RotateCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>Rotate 90°</span>
                </button>
              </div>
            </div>
          </div>

          {swapSource && (
            <div className="px-3 py-1.5 rounded-xl bg-violet-500/18 border border-violet-400/40 text-xs font-medium flex items-center justify-between gap-2">
              <span>
                Tap any wall below to swap it with <strong>{WALL_SLOT_META[swapSource].title}</strong>.
              </span>
              <button
                type="button"
                onClick={() => setSwapSource(null)}
                className="text-[11px] underline opacity-80 hover:opacity-100"
              >
                Cancel
              </button>
            </div>
          )}

          {/* 4-Wall Thumbnail Strip with Mini Corner-Detection Overlays & Alignment Feedback */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" data-testid="wall-slots-grid">
            {WALL_SLOT_ORDER.map((slot, idx) => {
              const meta = WALL_SLOT_META[slot];
              const url = photos[slot];
              const quad = cornerQuads[slot];
              const quality = quad ? evaluateWallAlignmentQuality(quad) : null;
              const strokeHex = quality ? getGradeStrokeHex(quality.grade) : '#34d399';
              const isSelected = activeSlot === slot;
              const isSwapOrigin = swapSource === slot;
              return (
                <div
                  key={slot}
                  data-testid={`wall-slot-${slot}`}
                  data-step-order={idx + 1}
                  data-filled={url ? 'true' : 'false'}
                  className={`relative rounded-xl border overflow-hidden transition-all ${
                    isSwapOrigin
                      ? 'border-amber-400 ring-2 ring-amber-400/45'
                      : isSelected
                        ? 'border-violet-500 ring-2 ring-violet-500/35'
                        : isDark
                          ? 'border-white/12 bg-white/[0.04]'
                          : 'border-stone-900/12 bg-stone-100/75'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => handleSlotClick(slot)}
                    className="w-full text-left block"
                  >
                    <div className="aspect-[16/10] w-full bg-[#090c14] relative flex items-center justify-center overflow-hidden">
                      {url ? (
                        <div className="relative inline-flex max-w-full max-h-full items-center justify-center">
                          <img
                            src={url}
                            alt={meta.title}
                            className="block max-w-full max-h-full w-auto h-auto object-contain"
                          />
                          {/* Mini Pre-Processing Corner Highlight Overlay on Every Thumbnail */}
                          {quad && (
                            <svg
                              className="absolute inset-0 w-full h-full pointer-events-none"
                              viewBox="0 0 100 100"
                              preserveAspectRatio="none"
                              aria-hidden="true"
                              data-testid={`thumb-corner-overlay-${slot}`}
                            >
                              <path
                                d={buildQuadOuterMaskPath(quad)}
                                fill="rgba(5, 8, 16, 0.36)"
                                fillRule="evenodd"
                              />
                              <polygon
                                points={`${quad.tl.u * 100},${quad.tl.v * 100} ${quad.tr.u * 100},${quad.tr.v * 100} ${quad.br.u * 100},${quad.br.v * 100} ${quad.bl.u * 100},${quad.bl.v * 100}`}
                                fill="none"
                                stroke={strokeHex}
                                strokeWidth="1.5"
                                vectorEffect="non-scaling-stroke"
                              />
                              {CORNER_KEYS.map((ck) => (
                                <circle
                                  key={ck}
                                  cx={quad[ck].u * 100}
                                  cy={quad[ck].v * 100}
                                  r="3.2"
                                  fill={strokeHex}
                                  stroke="#000"
                                  strokeWidth="1"
                                />
                              ))}
                            </svg>
                          )}
                        </div>
                      ) : (
                        <div className="flex flex-col items-center gap-1 text-zinc-400">
                          <Camera className="w-4 h-4 opacity-70" aria-hidden="true" />
                          <span className="text-[10px] font-medium">
                            {idx + 1}. {meta.shortLabel}
                          </span>
                        </div>
                      )}
                      <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[9px] font-mono font-bold text-white border border-white/15">
                        {idx + 1}
                      </span>
                    </div>
                    <div className="px-2 py-1.5 flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold truncate">{meta.title}</span>
                      <span
                        className={`text-[9.5px] font-mono font-semibold shrink-0 ${
                          quality
                            ? quality.grade === 'excellent' || quality.grade === 'good'
                              ? 'text-emerald-500'
                              : quality.grade === 'fair'
                                ? 'text-amber-500'
                                : 'text-rose-500'
                            : mutedText
                        }`}
                      >
                        {url ? (quality ? `${quality.scorePct}%` : 'Scan…') : 'Empty'}
                      </span>
                    </div>
                  </button>

                  {url && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleClearWall(slot);
                      }}
                      aria-label={`Remove ${meta.title} photo`}
                      title={`Remove ${meta.title}`}
                      className="absolute top-1.5 right-1.5 p-1 rounded-md bg-black/65 hover:bg-rose-600 text-white transition-colors"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {genError && (
            <p className="text-xs text-rose-400 font-medium px-1">{genError}</p>
          )}
        </div>

        {/* Hidden File Inputs */}
        <input
          ref={singleUploadRef}
          type="file"
          accept="image/*"
          onChange={handleSingleWallFileChange}
          data-testid="single-wall-file-input"
          className="hidden"
        />
        <input
          ref={batchUploadRef}
          type="file"
          accept="image/*"
          multiple
          onChange={handleBatchUploadChange}
          data-testid="batch-wall-file-input"
          className="hidden"
        />

        {/* Footer CTA Bar */}
        <div
          className={`px-3.5 sm:px-5 py-3 border-t flex flex-wrap items-center justify-between gap-2.5 ${dividerClass}`}
        >
          <span className={`text-[11px] ${mutedText}`}>
            {allCaptured
              ? `All 4 walls aligned (${roomAlignment.overallPct}%) — room height & width auto-calculated.`
              : `Upload ${4 - capturedCount} more ${4 - capturedCount === 1 ? 'wall' : 'walls'} (1 Front → 2 Back → 3 Left → 4 Right).`}
          </span>

          <div className="flex items-center gap-2 ml-auto">
            <button
              type="button"
              onClick={onClose}
              disabled={isGenerating}
              className={`px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${btnIdle}`}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleGenerate}
              disabled={!allCaptured || isGenerating}
              data-testid="generate-4wall-room-btn"
              className={`px-4 py-1.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-all ${
                allCaptured && !isGenerating
                  ? 'bg-violet-600 hover:bg-violet-500 text-white shadow-[0_6px_20px_rgba(124,58,237,0.38)] active:scale-[0.98]'
                  : 'bg-violet-600/35 text-white/55 cursor-not-allowed'
              }`}
            >
              {isGenerating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                  <span>Warping & Merging Room…</span>
                </>
              ) : (
                <span>Generate 3D Room</span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
