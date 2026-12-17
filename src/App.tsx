import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnyWallSlotId,
  CameraFocusId,
  CameraMotionMode,
  DockTabId,
  HardwarePartId,
  ModalId,
  PoleClampResult,
  PoleContextMenuState,
  PoleFinishId,
  PoleInstance,
  PoleRigConfig,
  ReplicaRenderMode,
  RoomPoint2D,
  RoomReplicaScene,
  RoomShapePresetId,
  RoomWallViewMode,
  ViewportMode,
  WallCaptureOrientation,
  WallCornerQuad,
} from './types/pole';
import {
  ASSEMBLY_STEPS,
  canFitAdditionalPole,
  clampPoleHeightCm,
  clampPolePosition,
  createInitialPoles,
  DEFAULT_CONFIG,
  isDarkLighting,
  isHomeEnvironmentEligible,
  MAX_CEILING_HEIGHT_CM,
  MAX_ROOM_SIZE_M,
  MIN_CEILING_HEIGHT_CM,
  MIN_ROOM_SIZE_M,
  reconcilePolesForCeilingHeight,
  tryCreateNextPoleInstance,
} from './utils/poleConfig';
import {
  computePolygonBounds,
  findDeepestInteriorPoint,
  generateRoomPolygon,
  MAX_CUSTOM_WALLS,
  MIN_CUSTOM_WALLS,
  recenterPolygon,
  scalePolygonToDimensions,
} from './utils/roomPolygon';
import { generateXPoleQuote } from './data/xpoleCatalog';
import { soundFx } from './utils/soundFx';
import {
  calculateARMeasurement,
  DEFAULT_AR_MARKERS,
  type ARMarkerState,
  type ARMeasurementResult,
} from './utils/arMeasure';
import type { ARPoint3D } from './utils/arPointCloud';
import {
  buildMeasurementFromSurfaceCalibration,
  screenToFloorPoint3D,
  solveFloorSurfaceCalibration,
  type FloorPoint3D,
  type FloorTapPoint2D,
} from './utils/arSurfaceCalibration';
import type { ARScanPhase } from './three/arPointCloudMesh';
import { TopBar } from './components/TopBar';
import { PoleViewport3D, type PoleViewportHandle } from './components/PoleViewport3D';
import { InspectorCallout } from './components/InspectorCallout';
import { BottomControlDock } from './components/BottomControlDock';
import { ViewportModeBar } from './components/ViewportModeBar';
import { FloorPlanView } from './components/FloorPlanView';
import { PoleContextMenu } from './components/PoleContextMenu';
import { Modals } from './components/Modals';
import { ARMeasurementOverlay } from './components/ARMeasurementOverlay';
import { RoomCaptureModal } from './components/RoomCaptureModal';
import { InstallDemoVideoModal } from './components/InstallDemoVideoModal';
import { ToastNotice, type ToastNoticeItem, type ToastTone } from './components/ToastNotice';
import type { CadFormat } from './three/cadExporter';
import {
  clearGlbRoomCache,
  importGlbRoomFile,
  rotateGlbRoomScene,
} from './utils/glbRoomImport';

export default function App() {
  const [config, setConfig] = useState<PoleRigConfig>(DEFAULT_CONFIG);
  const [poles, setPoles] = useState<PoleInstance[]>(() => createInitialPoles());
  const [activePoleId, setActivePoleId] = useState<string>('pole-1');

  // Compare Mode, Floor Placement & Dynamic Camera State
  const [compareMode, setCompareMode] = useState(false);
  const [compareFinish, setCompareFinish] = useState<PoleFinishId>('stainless');
  const [moveMode, setMoveMode] = useState(false);
  const [lastClamp, setLastClamp] = useState<PoleClampResult | null>(null);
  const [cameraMotion, setCameraMotion] = useState<CameraMotionMode>('manual');

  const [activeTab, setActiveTab] = useState<DockTabId>('room');
  const [installDemoActive, setInstallDemoActive] = useState(false);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('3d');
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activeModal, setActiveModal] = useState<ModalId>('none');
  const [contextMenu, setContextMenu] = useState<PoleContextMenuState | null>(null);
  const [floorPlanResetZoomSignal, setFloorPlanResetZoomSignal] = useState(0);

  // Assembly & inspection state
  const [assemblyProgress, setAssemblyProgress] = useState(1.0);
  const [explodedFactor, setExplodedFactor] = useState(0.0);
  const [highlightFasteners, setHighlightFasteners] = useState(false);
  const [selectedPart, setSelectedPart] = useState<HardwarePartId | null>(null);
  const [playbackMode, setPlaybackMode] = useState<'idle' | 'assemble' | 'dismantle'>('idle');
  const [soundEnabled, setSoundEnabled] = useState(false);

  // Live Camera AR Pole Fit & Optional Room Calibration state
  const [arCameraActive, setArCameraActive] = useState(false);
  const [arStream, setArStream] = useState<MediaStream | null>(null);
  const [arCameraError, setArCameraError] = useState<string | null>(null);
  const [arMarkers, setArMarkers] = useState<ARMarkerState>(DEFAULT_AR_MARKERS);
  const [arScanPhase, setArScanPhase] = useState<ARScanPhase>('pole-ready');
  const [arFloorTaps, setArFloorTaps] = useState<FloorTapPoint2D[]>([]);
  const [arPointCloud, setArPointCloud] = useState<ARPoint3D[]>([]);
  const [arShowPointCloud, setArShowPointCloud] = useState(false);
  const [arUploadedPhotoUrl, setArUploadedPhotoUrl] = useState<string | null>(null);
  const [roomReplica, setRoomReplica] = useState<RoomReplicaScene | null>(null);
  const [showInferredObjects, setShowInferredObjects] = useState(true);
  const [replicaRenderMode, setReplicaRenderMode] = useState<ReplicaRenderMode>('wireframe');
  const [replicaWallViewMode, setReplicaWallViewMode] = useState<RoomWallViewMode>('full');
  const [showReplicaDimensions, setShowReplicaDimensions] = useState(false);
  const [isImportingGlb, setIsImportingGlb] = useState(false);
  const [glbImportError, setGlbImportError] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastNoticeItem | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastWarningToastAtRef = useRef<number>(0);
  const glbFileInputRef = useRef<HTMLInputElement | null>(null);

  const showToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const now = Date.now();
    if (tone === 'warning') {
      lastWarningToastAtRef.current = now;
    } else if (now - lastWarningToastAtRef.current < 400) {
      return;
    }
    setToast({ id: now + Math.random(), message, tone });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 3600);
  }, []);

  // Separate Lightweight Multi-Wall Room Capture State (supports 1..8 photos in 4..8 walled rooms)
  const [captureRoomOpen, setCaptureRoomOpen] = useState(false);
  const [capturedWallCount, setCapturedWallCount] = useState<number>(4);
  const [capturedWallPhotos, setCapturedWallPhotos] = useState<
    Partial<Record<AnyWallSlotId, string | null>>
  >({
    back: null,
    right: null,
    front: null,
    left: null,
  });
  const [capturedWallOrientations, setCapturedWallOrientations] = useState<
    Partial<Record<AnyWallSlotId, WallCaptureOrientation | null>>
  >({
    back: null,
    right: null,
    front: null,
    left: null,
  });
  const [capturedWallQuads, setCapturedWallQuads] = useState<
    Partial<Record<AnyWallSlotId, WallCornerQuad | null>>
  >({
    back: null,
    right: null,
    front: null,
    left: null,
  });

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const viewportRef = useRef<PoleViewportHandle | null>(null);

  const activePole = useMemo(
    () => poles.find((p) => p.id === activePoleId) ?? poles[0],
    [poles, activePoleId]
  );

  const arPartialFloorPoints = useMemo<FloorPoint3D[]>(() => {
    const out: FloorPoint3D[] = [];
    for (const tap of arFloorTaps) {
      const p3 = screenToFloorPoint3D(tap.u, tap.v, arMarkers, tap.id);
      if (p3) out.push(p3);
    }
    return out;
  }, [arFloorTaps, arMarkers]);

  const arSurfaceCalibration = useMemo(
    () => solveFloorSurfaceCalibration(arFloorTaps, arMarkers),
    [arFloorTaps, arMarkers]
  );

  const arMeasurement = useMemo(() => {
    if (arSurfaceCalibration?.valid) {
      return buildMeasurementFromSurfaceCalibration(
        arSurfaceCalibration,
        arMarkers,
        activePole.finish
      );
    }
    return calculateARMeasurement(arMarkers, activePole.finish);
  }, [arSurfaceCalibration, arMarkers, activePole.finish]);

  // Synced rig config representing the currently active pole for modals & CAD export
  const activeRigConfig = useMemo<PoleRigConfig>(
    () => ({
      ...config,
      finish: activePole.finish,
      powderTone: activePole.powderTone,
      diameterMm: activePole.diameterMm,
      poleHeightCm: activePole.heightCm,
      cushionPlacement: activePole.cushionPlacement,
      isSpinning: activePole.isSpinning,
      spinRpm: activePole.spinRpm,
    }),
    [config, activePole]
  );

  const quote = useMemo(
    () =>
      generateXPoleQuote(poles, {
        roomWidthM: config.roomWidthM,
        roomDepthM: config.roomDepthM,
        ceilingHeightCm: config.ceilingHeightCm,
        ceilingType: config.ceilingType,
        priceTier: config.priceTier,
      }),
    [
      poles,
      config.roomWidthM,
      config.roomDepthM,
      config.ceilingHeightCm,
      config.ceilingType,
      config.priceTier,
    ]
  );

  const activeObstacles = useMemo(
    () => (config.environment === 'replica' && roomReplica ? roomReplica.objects : []),
    [config.environment, roomReplica]
  );

  const canAddPole = useMemo(
    () =>
      canFitAdditionalPole(
        poles,
        config.roomWidthM,
        config.roomDepthM,
        config.mount,
        true,
        config.clearanceRadiusM,
        activeObstacles,
        config.environment === 'replica' ? undefined : config.roomPolygon
      ),
    [
      poles,
      config.roomWidthM,
      config.roomDepthM,
      config.mount,
      config.clearanceRadiusM,
      activeObstacles,
      config.environment,
      config.roomPolygon,
    ]
  );

  const activeStepIndex = Math.min(
    ASSEMBLY_STEPS.length - 1,
    Math.floor(
      assemblyProgress >= 0.999 ? ASSEMBLY_STEPS.length - 1 : assemblyProgress * ASSEMBLY_STEPS.length
    )
  );

  const handleChangeConfig = useCallback(
    (patch: Partial<PoleRigConfig>) => {
      soundFx.playDetent();
      setConfig((prev) => {
        const nextEnv = patch.environment ?? prev.environment;
        const isLockedReplicaEdit =
          prev.environment === 'replica' && patch.environment === undefined;

        const safePatch: Partial<PoleRigConfig> = isLockedReplicaEdit
          ? {
              ...patch,
              roomWidthM: undefined,
              roomDepthM: undefined,
              ceilingHeightCm: undefined,
            }
          : patch;

        const nextClearanceRadiusM = safePatch.clearanceRadiusM ?? prev.clearanceRadiusM;
        // Captured room replicas preserve exact measured dimensions (>= 1.5m), while studio rooms enforce MIN_ROOM_SIZE_M
        const minRoom = nextEnv === 'replica' ? 1.5 : MIN_ROOM_SIZE_M;
        const nextCeilingCm =
          safePatch.ceilingHeightCm !== undefined
            ? Math.max(
                MIN_CEILING_HEIGHT_CM,
                Math.min(MAX_CEILING_HEIGHT_CM, Math.round(safePatch.ceilingHeightCm))
              )
            : prev.ceilingHeightCm;
        const nextWidthM = Math.max(
          minRoom,
          Math.min(MAX_ROOM_SIZE_M, safePatch.roomWidthM ?? prev.roomWidthM)
        );
        const nextDepthM = Math.max(
          minRoom,
          Math.min(MAX_ROOM_SIZE_M, safePatch.roomDepthM ?? prev.roomDepthM)
        );

        let nextPolygon =
          safePatch.roomPolygon !== undefined ? safePatch.roomPolygon : prev.roomPolygon;
        if (
          safePatch.roomPolygon === undefined &&
          prev.roomPolygon &&
          prev.roomPolygon.length >= 4 &&
          (safePatch.roomWidthM !== undefined || safePatch.roomDepthM !== undefined)
        ) {
          nextPolygon = scalePolygonToDimensions(prev.roomPolygon, nextWidthM, nextDepthM);
        }

        const nextWallCount = safePatch.roomWallCount ?? prev.roomWallCount ?? 4;
        const candidateEnv = safePatch.environment ?? prev.environment;
        const homeAllowed = isHomeEnvironmentEligible(
          nextWidthM,
          nextDepthM,
          nextWallCount,
          candidateEnv === 'replica' ? undefined : nextPolygon
        );
        const resolvedEnv =
          candidateEnv === 'home' && !homeAllowed ? 'studio' : candidateEnv;

        if (candidateEnv === 'home' && !homeAllowed) {
          window.setTimeout(() => {
            showToast(
              'Switched to Studio view — Home view is for 4-wall rooms up to 25 ft.',
              'info'
            );
          }, 0);
        }

        const next: PoleRigConfig = {
          ...prev,
          ...safePatch,
          environment: resolvedEnv,
          ceilingHeightCm: nextCeilingCm,
          enforceMinClearance: true,
          clearanceRadiusM: nextClearanceRadiusM,
          roomWidthM: nextWidthM,
          roomDepthM: nextDepthM,
          roomPolygon: nextPolygon,
        };

        const needsRoomClamp =
          safePatch.roomWidthM !== undefined ||
          safePatch.roomDepthM !== undefined ||
          safePatch.roomPolygon !== undefined ||
          safePatch.clearanceRadiusM !== undefined ||
          safePatch.mount !== undefined ||
          safePatch.environment !== undefined;
        const needsCeilingSync =
          safePatch.ceilingHeightCm !== undefined && nextCeilingCm !== prev.ceilingHeightCm;

        if (needsRoomClamp || needsCeilingSync) {
          const nextObstacles =
            next.environment === 'replica' && roomReplica ? roomReplica.objects : [];
          setPoles((prevPoles) => {
            let updatedPoles = needsCeilingSync
              ? reconcilePolesForCeilingHeight(prevPoles, prev.ceilingHeightCm, nextCeilingCm)
              : prevPoles;

            if (needsRoomClamp) {
              const placed: PoleInstance[] = [];
              for (const p of updatedPoles) {
                const c = clampPolePosition(
                  p.x,
                  p.z,
                  next.roomWidthM,
                  next.roomDepthM,
                  next.mount,
                  placed,
                  true,
                  next.clearanceRadiusM,
                  nextObstacles,
                  next.environment === 'replica' ? undefined : next.roomPolygon
                );
                placed.push({ ...p, x: c.x, z: c.z });
              }
              updatedPoles = placed;
            }
            return updatedPoles;
          });
        }
        return next;
      });
    },
    [roomReplica, showToast]
  );

  const handleChangeRoomShape = useCallback(
    (preset: RoomShapePresetId, wallCount: number) => {
      soundFx.playDetent();
      const clampedWalls = Math.max(
        MIN_CUSTOM_WALLS,
        Math.min(MAX_CUSTOM_WALLS, Math.round(wallCount))
      );
      setConfig((prev) => {
        const isRect4 = preset === 'rect-4' && clampedWalls === 4;
        const generated = isRect4
          ? undefined
          : generateRoomPolygon(clampedWalls, prev.roomWidthM, prev.roomDepthM, preset);
        const homeAllowed = isHomeEnvironmentEligible(
          prev.roomWidthM,
          prev.roomDepthM,
          clampedWalls,
          generated
        );
        const baseEnv = prev.environment === 'replica' ? 'studio' : prev.environment;
        const nextEnv = baseEnv === 'home' && !homeAllowed ? 'studio' : baseEnv;
        if (baseEnv === 'home' && !homeAllowed) {
          window.setTimeout(() => {
            showToast(
              'Switched to Studio view — multi-wall rooms (5+ walls) use Studio view.',
              'info'
            );
          }, 0);
        }
        const next: PoleRigConfig = {
          ...prev,
          environment: nextEnv,
          roomWallCount: clampedWalls,
          roomShapePreset: isRect4 ? 'rect-4' : preset,
          roomPolygon: generated,
        };
        setPoles((prevPoles) => {
          const placed: PoleInstance[] = [];
          const deepAnchor = generated ? findDeepestInteriorPoint(generated) : null;
          for (let idx = 0; idx < prevPoles.length; idx++) {
            const p = prevPoles[idx];
            const seedX = prevPoles.length === 1 && deepAnchor ? deepAnchor.x : p.x;
            const seedZ = prevPoles.length === 1 && deepAnchor ? deepAnchor.z : p.z;
            const c = clampPolePosition(
              seedX,
              seedZ,
              next.roomWidthM,
              next.roomDepthM,
              next.mount,
              placed,
              true,
              next.clearanceRadiusM,
              [],
              next.roomPolygon
            );
            placed.push({ ...p, x: c.x, z: c.z });
          }
          return placed;
        });
        return next;
      });
    },
    [showToast]
  );

  const handleUpdateRoomPolygon = useCallback(
    (nextPoly: RoomPoint2D[], commitRecenter = false) => {
      if (nextPoly.length < MIN_CUSTOM_WALLS) return;
      let finalPoly = nextPoly;
      let shiftX = 0;
      let shiftZ = 0;

      if (commitRecenter) {
        const rec = recenterPolygon(nextPoly);
        finalPoly = rec.polygon;
        shiftX = rec.shiftX;
        shiftZ = rec.shiftZ;
      }

      const bounds = computePolygonBounds(finalPoly);
      const nextWidthM = Number(
        Math.max(MIN_ROOM_SIZE_M, Math.min(MAX_ROOM_SIZE_M, bounds.widthM)).toFixed(2)
      );
      const nextDepthM = Number(
        Math.max(MIN_ROOM_SIZE_M, Math.min(MAX_ROOM_SIZE_M, bounds.depthM)).toFixed(2)
      );

      setConfig((prev) => {
        const homeAllowed = isHomeEnvironmentEligible(
          nextWidthM,
          nextDepthM,
          finalPoly.length,
          finalPoly
        );
        const baseEnv = prev.environment === 'replica' ? 'studio' : prev.environment;
        const nextEnv = baseEnv === 'home' && !homeAllowed ? 'studio' : baseEnv;
        if (baseEnv === 'home' && !homeAllowed && commitRecenter) {
          window.setTimeout(() => {
            showToast(
              'Switched to Studio view — custom or large rooms use Studio view.',
              'info'
            );
          }, 0);
        }
        const next: PoleRigConfig = {
          ...prev,
          environment: nextEnv,
          roomWallCount: finalPoly.length,
          roomShapePreset: 'custom',
          roomPolygon: finalPoly,
          roomWidthM: nextWidthM,
          roomDepthM: nextDepthM,
        };

        if (commitRecenter) {
          setPoles((prevPoles) => {
            const placed: PoleInstance[] = [];
            for (const p of prevPoles) {
              const c = clampPolePosition(
                p.x + shiftX,
                p.z + shiftZ,
                next.roomWidthM,
                next.roomDepthM,
                next.mount,
                placed,
                true,
                next.clearanceRadiusM,
                [],
                finalPoly
              );
              placed.push({ ...p, x: c.x, z: c.z });
            }
            return placed;
          });
        }
        return next;
      });
    },
    [showToast]
  );

  const handleChangePoleById = useCallback(
    (poleId: string, patch: Partial<PoleInstance>) => {
      soundFx.playDetent();
      const lockPoleHeight = config.environment === 'replica' && Boolean(roomReplica);
      setPoles((prev) =>
        prev.map((p) => {
          if (p.id !== poleId) return p;
          const nextHeight =
            !lockPoleHeight && patch.heightCm !== undefined
              ? clampPoleHeightCm(patch.heightCm, config.ceilingHeightCm)
              : p.heightCm;
          return {
            ...p,
            ...patch,
            heightCm: nextHeight,
          };
        })
      );
    },
    [config.ceilingHeightCm, config.environment, roomReplica]
  );

  const handleChangeActivePole = useCallback(
    (patch: Partial<PoleInstance>) => {
      handleChangePoleById(activePole.id, patch);
    },
    [activePole.id, handleChangePoleById]
  );

  const handleApplyFinishToAll = useCallback((finish: PoleFinishId) => {
    soundFx.playDetent();
    setPoles((prev) => prev.map((p) => ({ ...p, finish })));
    setConfig((prev) => ({ ...prev, finish }));
  }, []);

  const handleAddPole = useCallback(
    (preferredPos?: { x: number; z: number }) => {
      const newPole = tryCreateNextPoleInstance(
        poles,
        config.roomWidthM,
        config.roomDepthM,
        true,
        config.ceilingHeightCm,
        config.mount,
        preferredPos,
        config.clearanceRadiusM,
        activeObstacles,
        config.environment === 'replica' ? undefined : config.roomPolygon
      );
      if (!newPole) {
        showToast(
          `Room is full at ${Math.round(config.clearanceRadiusM * 3.28084)} ft clearance — enlarge room to add another pole.`,
          'warning'
        );
        return;
      }
      soundFx.playMetalSeat();
      setCompareMode(false);
      setPoles((prev) => [...prev, newPole]);
      setActivePoleId(newPole.id);
      if (viewportMode === '3d') {
        setMoveMode(true);
        viewportRef.current?.focusCamera('full-rig');
      }
    },
    [
      poles,
      config.roomWidthM,
      config.roomDepthM,
      config.ceilingHeightCm,
      config.mount,
      config.clearanceRadiusM,
      config.environment,
      config.roomPolygon,
      activeObstacles,
      viewportMode,
      showToast,
    ]
  );

  const handleRemovePoleById = useCallback(
    (poleId: string) => {
      if (poles.length <= 1) {
        showToast('At least one pole is required in the room.', 'info');
        return;
      }
      soundFx.playDetent();
      setPoles((prev) => {
        if (prev.length <= 1) return prev;
        const remaining = prev.filter((p) => p.id !== poleId);
        const renamed = remaining.map((p, idx) => ({ ...p, label: `Pole ${idx + 1}` }));
        if (activePoleId === poleId) {
          setActivePoleId(renamed[0].id);
        }
        return renamed;
      });
    },
    [poles.length, activePoleId, showToast]
  );

  const handleRemoveActivePole = useCallback(() => {
    handleRemovePoleById(activePole.id);
  }, [activePole.id, handleRemovePoleById]);

  const handleMovePole = useCallback(
    (poleId: string, x: number, z: number, clamp: PoleClampResult) => {
      setLastClamp(clamp);
      setPoles((prev) => prev.map((p) => (p.id === poleId ? { ...p, x, z } : p)));
    },
    []
  );

  const handleCenterPoleById = useCallback(
    (poleId: string) => {
      soundFx.playDetent();
      setPoles((prev) => {
        const others = prev.filter((p) => p.id !== poleId);
        const c = clampPolePosition(
          0,
          0,
          config.roomWidthM,
          config.roomDepthM,
          config.mount,
          others,
          true,
          config.clearanceRadiusM,
          activeObstacles,
          config.environment === 'replica' ? undefined : config.roomPolygon
        );
        setLastClamp(c);
        return prev.map((p) => (p.id === poleId ? { ...p, x: c.x, z: c.z } : p));
      });
    },
    [
      config.mount,
      config.roomWidthM,
      config.roomDepthM,
      config.clearanceRadiusM,
      config.environment,
      config.roomPolygon,
      activeObstacles,
    ]
  );

  const handleCenterActivePole = useCallback(() => {
    handleCenterPoleById(activePole.id);
  }, [activePole.id, handleCenterPoleById]);

  const handleToggleCompareMode = useCallback(() => {
    soundFx.playDetent();
    setCompareMode((prev) => {
      const next = !prev;
      if (next) {
        setMoveMode(false);
        setInstallDemoActive(false);
        setPlaybackMode('idle');
        setAssemblyProgress(1.0);
        setExplodedFactor(0.0);
        setHighlightFasteners(false);
        setSelectedPart(null);
        // Ensure right comparison finish contrasts with left finish by default
        if (compareFinish === activePole.finish) {
          setCompareFinish(activePole.finish === 'chrome' ? 'brass' : 'chrome');
        }
        setCameraMotion('manual');
        window.setTimeout(() => viewportRef.current?.focusCamera('compare-pair'), 40);
      } else {
        window.setTimeout(() => viewportRef.current?.focusCamera('full-rig'), 40);
      }
      return next;
    });
  }, [compareFinish, activePole.finish]);

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      soundFx.enabled = next;
      if (next) soundFx.playTorqueClick();
      return next;
    });
  }, []);

  const handleFocusCamera = useCallback((preset: CameraFocusId) => {
    soundFx.playDetent();
    setCameraMotion('manual');
    viewportRef.current?.focusCamera(preset);
  }, []);

  const handlePlaybackProgress = useCallback((progress: number, finished: boolean) => {
    setAssemblyProgress(progress);
    if (finished) {
      setPlaybackMode('idle');
      soundFx.playMetalSeat();
    }
  }, []);

  const handleExitInstallDemo = useCallback(() => {
    soundFx.playDetent();
    setInstallDemoActive(false);
    setPlaybackMode('idle');
    setAssemblyProgress(1.0);
    setExplodedFactor(0.0);
    if (!selectedPart) setHighlightFasteners(false);
    viewportRef.current?.focusCamera('full-rig');
  }, [selectedPart]);

  const stopArCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setArStream(null);
    setArUploadedPhotoUrl(null);
    setArCameraActive(false);
    setArCameraError(null);
    setArPointCloud([]);
    setArFloorTaps([]);
    window.setTimeout(() => viewportRef.current?.focusCamera('full-rig'), 60);
  }, []);

  const handleAutoSyncARRoom = useCallback(
    (result: ARMeasurementResult, silent = false) => {
      if (!silent) soundFx.playMetalSeat();
      const clampedHeightCm = Math.max(
        MIN_CEILING_HEIGHT_CM,
        Math.min(MAX_CEILING_HEIGHT_CM, result.ceilingHeightCm)
      );
      handleChangeConfig({
        ceilingHeightCm: clampedHeightCm,
        roomWidthM: result.roomWidthM,
        roomDepthM: result.roomDepthM,
        mount: result.recommendedMount,
      });
      handleChangeActivePole({
        diameterMm: result.recommendedDiameterMm,
        heightCm: clampPoleHeightCm(clampedHeightCm, clampedHeightCm),
      });
    },
    [handleChangeConfig, handleChangeActivePole]
  );

  const handleApplyFourWallRoom = useCallback(
    (replica: RoomReplicaScene) => {
      soundFx.playMetalSeat();
      setRoomReplica(replica);
      setReplicaRenderMode(replica.glbRoom ? 'textured' : 'wireframe');
      setReplicaWallViewMode('full');
      setShowReplicaDimensions(false);
      setCaptureRoomOpen(false);
      setViewportMode('3d');
      setCompareMode(false);
      setInstallDemoActive(false);
      if (typeof window !== 'undefined' && window.innerWidth < 640) {
        setDockCollapsed(true);
      }

      const clampedHeightCm = Math.max(214, Math.min(434, Math.round(replica.ceilingHeightCm)));
      handleChangeConfig({
        environment: 'replica',
        roomWidthM: replica.roomWidthM,
        roomDepthM: replica.roomDepthM,
        ceilingHeightCm: clampedHeightCm,
        ceilingType: 'flat',
        lighting: 'studio-daylight',
        enforceMinClearance: true,
      });
      setPoles((prev) =>
        prev.map((p) =>
          p.id === activePoleId ? { ...p, heightCm: clampedHeightCm } : p
        )
      );
    },
    [activePoleId, handleChangeConfig]
  );

  const handleTriggerImportGlb = useCallback(() => {
    soundFx.playDetent();
    setGlbImportError(null);
    if (glbFileInputRef.current) {
      glbFileInputRef.current.value = '';
      glbFileInputRef.current.click();
    }
  }, []);

  const handleImportGlbChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;

      setIsImportingGlb(true);
      setGlbImportError(null);
      try {
        const replica = await importGlbRoomFile(file, config.ceilingHeightCm);
        handleApplyFourWallRoom(replica);
      } catch (err) {
        setGlbImportError(
          err instanceof Error
            ? err.message
            : 'Could not import this .glb file. Please try another 3D room file.'
        );
      } finally {
        setIsImportingGlb(false);
      }
    },
    [config.ceilingHeightCm, handleApplyFourWallRoom]
  );

  const handleRotateGlbRoom = useCallback(() => {
    if (!roomReplica?.glbRoom) return;
    soundFx.playDetent();
    const rotated = rotateGlbRoomScene(roomReplica, 90);
    setRoomReplica(rotated);
    handleChangeConfig({
      environment: 'replica',
      roomWidthM: rotated.roomWidthM,
      roomDepthM: rotated.roomDepthM,
    });
  }, [roomReplica, handleChangeConfig]);

  const acquireArCameraStream = useCallback(async () => {
    setArCameraError(null);
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setArCameraError('Camera unavailable on this device/browser.');
      return;
    }

    // Reuse active live camera tracks if still running
    if (
      streamRef.current &&
      streamRef.current.getVideoTracks().some((t) => t.readyState === 'live')
    ) {
      setArStream(streamRef.current);
      if (videoRef.current) {
        videoRef.current.srcObject = streamRef.current;
        videoRef.current.play().catch(() => {});
      }
      return;
    }

    try {
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: 'environment' },
            width: { ideal: 1280 },
            height: { ideal: 720 },
          },
          audio: false,
        });
      } catch {
        // Fallback for devices/browsers that reject rear-camera constraints
        stream = await navigator.mediaDevices.getUserMedia({
          video: true,
          audio: false,
        });
      }
      streamRef.current = stream;
      setArStream(stream);
    } catch {
      setArCameraError('Camera permission unavailable. Allow camera access to see live room view.');
    }
  }, []);

  const startArCamera = useCallback(async () => {
    soundFx.playTorqueClick();
    setCompareMode(false);
    setMoveMode(false);
    setInstallDemoActive(false);
    setSelectedPart(null);
    setHighlightFasteners(false);
    setPlaybackMode('idle');
    setAssemblyProgress(1.0);
    setExplodedFactor(0.0);
    setCameraMotion('manual');
    // Immediately place the live 3D pole directly onto the real camera view!
    setViewportMode('3d');
    setArScanPhase('pole-ready');
    setArFloorTaps([]);
    setArPointCloud([]);
    setArShowPointCloud(false);
    setArUploadedPhotoUrl(null);
    setArCameraActive(true);
    await acquireArCameraStream();
  }, [acquireArCameraStream]);

  const handleReturnToArCamera = useCallback(() => {
    soundFx.playDetent();
    setArUploadedPhotoUrl(null);
    void acquireArCameraStream();
  }, [acquireArCameraStream]);

  // Reliably attach MediaStream to <video> element after it mounts or when returning from uploaded photo
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!arCameraActive || arUploadedPhotoUrl || !arStream || !videoEl) return;
    if (videoEl.srcObject !== arStream) {
      videoEl.srcObject = arStream;
    }
    videoEl.play().catch(() => {});
  }, [arCameraActive, arUploadedPhotoUrl, arStream]);

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      clearGlbRoomCache();
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'Escape') {
        if (activeModal !== 'none') setActiveModal('none');
        else if (selectedPart) setSelectedPart(null);
        else if (arCameraActive) stopArCamera();
      } else if (e.key === 'h' || e.key === 'H') {
        setDockCollapsed((c) => !c);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeModal, selectedPart, arCameraActive, stopArCamera]);

  const handleExportCAD = useCallback(async (format: CadFormat) => {
    if (!viewportRef.current) throw new Error('3D viewport unavailable');
    return viewportRef.current.exportCAD(format);
  }, []);

  const handleGenerateUSDZUrl = useCallback(async () => {
    if (!viewportRef.current) throw new Error('3D viewport unavailable');
    return viewportRef.current.generateUSDZUrl();
  }, []);

  const handleCaptureSnapshot = useCallback(() => {
    return viewportRef.current?.captureSnapshot() ?? null;
  }, []);

  const isDark = isDarkLighting(config.lighting);

  return (
    <div
      className={`relative w-screen h-screen overflow-hidden flex flex-col transition-colors duration-200 ${
        isDark ? 'bg-[#0d0f16]' : 'bg-[#e5e2db]'
      }`}
      data-state={playbackMode !== 'idle' ? `animating-${playbackMode}` : 'ready'}
      data-finish={activePole.finish}
      data-mount={config.mount}
      data-ceiling-type={config.ceilingType}
      data-lighting={config.lighting}
      data-compare={compareMode ? 'true' : 'false'}
      data-poles={String(poles.length)}
      data-can-add-pole={canAddPole ? 'true' : 'false'}
      data-min-clearance={config.enforceMinClearance ? 'on' : 'off'}
      data-ceiling-cm={String(config.ceilingHeightCm)}
      data-pole-cm={String(activePole.heightCm)}
      data-cushion-placement={activePole.cushionPlacement}
      data-environment={config.environment}
      data-room-walls={String(config.roomWallCount ?? 4)}
      data-room-shape={config.roomShapePreset ?? 'rect-4'}
      data-replica-glb={roomReplica?.glbRoom ? 'true' : 'false'}
      data-replica-glb-rot={String(roomReplica?.glbRoom?.rotationDeg ?? 0)}
      data-replica-objects={String(roomReplica?.objects.length ?? 0)}
      data-replica-walls={String(roomReplica?.fourWallRoom?.wallCount ?? 4)}
      data-replica-sample-walls={String(roomReplica?.fourWallRoom?.sampleWallCount ?? 0)}
      data-wall-view-mode={replicaWallViewMode}
      data-viewport-mode={viewportMode}
      data-dock-collapsed={dockCollapsed ? 'true' : 'false'}
      data-active-pole-pos={`${activePole.x.toFixed(2)},${activePole.z.toFixed(2)}`}
    >
      {/* Minimal Translucent X-POLE Brand Header */}
      <TopBar
        lighting={config.lighting}
        totalPriceUsd={quote.totalUsd}
        priceTier={config.priceTier}
        arCameraActive={arCameraActive}
        onOpenModal={(m) => {
          soundFx.playDetent();
          setActiveModal(m);
        }}
        onJumpToSelection={() => {
          soundFx.playDetent();
          setActiveTab('selection');
          setDockCollapsed(false);
        }}
      />

      {/* Live AR Camera Pass-Through Layer behind transparent 3D WebGL Canvas */}
      {arCameraActive && (
        <div className="fixed inset-0 z-0 bg-black">
          {arUploadedPhotoUrl ? (
            <img
              src={arUploadedPhotoUrl}
              alt="Uploaded room view for AR pole fitting"
              className="w-full h-full object-cover"
            />
          ) : (
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className="w-full h-full object-cover"
            />
          )}
          {arCameraError && !arUploadedPhotoUrl && (
            <div className="absolute inset-0 bg-gradient-to-b from-[#131620] via-[#0d1018] to-[#090b11] pointer-events-none flex items-end justify-center pb-36 px-4">
              <div className="px-3 py-1.5 rounded-lg bg-black/80 border border-white/15 text-zinc-300 text-[11px] text-center max-w-sm">
                {arCameraError} Tap the photo button above to scan a room picture.
              </div>
            </div>
          )}
        </div>
      )}

      {/* Full-Bleed Primary Interactive Stage (100% Viewport 3D Studio & 2D Floor Plan) */}
      <main className="relative z-10 flex-1 min-h-0 w-full h-full overflow-hidden">
        {/* Persistent 3D WebGL Studio Viewport (kept mounted for instant 2D <-> 3D switching & live sync) */}
        <div
          className={`w-full h-full ${
            viewportMode === 'floor-plan' && !arCameraActive
              ? 'invisible pointer-events-none'
              : 'visible'
          }`}
        >
          <PoleViewport3D
            ref={viewportRef}
            config={activeRigConfig}
            poles={poles}
            activePoleId={activePole.id}
            onSelectPole={(id) => {
              setActivePoleId(id);
              setSelectedPart(null);
            }}
            onMovePole={handleMovePole}
            moveMode={moveMode}
            compareMode={compareMode}
            compareFinish={compareFinish}
            cameraMotion={cameraMotion}
            onCancelCameraMotion={() => setCameraMotion('manual')}
            assemblyProgress={assemblyProgress}
            explodedFactor={explodedFactor}
            highlightFasteners={highlightFasteners}
            selectedPart={selectedPart}
            onSelectPart={(partId) => {
              setSelectedPart(partId);
              if (partId) setHighlightFasteners(true);
            }}
            playbackMode={playbackMode}
            onPlaybackProgress={handlePlaybackProgress}
            arCameraActive={arCameraActive}
            arMarkers={arMarkers}
            arMeasurement={arMeasurement}
            arScanPhase={arScanPhase}
            arPointCloud={arPointCloud}
            arShowPointCloud={arShowPointCloud}
            arSurfaceCalibration={arSurfaceCalibration}
            arPartialFloorPoints={arPartialFloorPoints}
            roomReplica={roomReplica}
            showInferredObjects={showInferredObjects}
            replicaRenderMode={replicaRenderMode}
            replicaWallViewMode={replicaWallViewMode}
            showReplicaDimensions={showReplicaDimensions}
            paused={viewportMode === 'floor-plan' && !arCameraActive}
            onOpenContextMenu={setContextMenu}
          />
        </div>

        {/* Interactive 2D Architectural Floor Plan View (directly synced with 3D pole positions & room walls) */}
        {viewportMode === 'floor-plan' && !arCameraActive && (
          <div className="absolute inset-0 z-10 pt-12 sm:pt-13">
            <FloorPlanView
              config={activeRigConfig}
              poles={poles}
              activePoleId={activePole.id}
              canAddPole={canAddPole}
              roomReplica={roomReplica}
              showInferredObjects={showInferredObjects}
              onSelectPole={(id) => {
                setActivePoleId(id);
                setSelectedPart(null);
              }}
              onMovePole={handleMovePole}
              onCenterActivePole={handleCenterActivePole}
              onAddPole={() => handleAddPole()}
              onChangeLighting={(lighting) => handleChangeConfig({ lighting })}
              onChangeRoomShape={handleChangeRoomShape}
              onUpdateRoomPolygon={handleUpdateRoomPolygon}
              onOpenContextMenu={setContextMenu}
              onNotify={showToast}
              resetZoomSignal={floorPlanResetZoomSignal}
            />
          </div>
        )}

        {/* Top-Left Translucent Segmented View Mode Bar (3D View | Floor Plan | Pole Installation Demo) */}
        <ViewportModeBar
          viewportMode={viewportMode}
          installDemoActive={activeModal === 'install-demo' || installDemoActive}
          lighting={config.lighting}
          arCameraActive={arCameraActive}
          onChangeViewportMode={(mode) => {
            soundFx.playDetent();
            setContextMenu(null);
            setActiveModal('none');
            setViewportMode(mode);
            if (mode === '3d' && (installDemoActive || playbackMode !== 'idle')) {
              setInstallDemoActive(false);
              setPlaybackMode('idle');
              setAssemblyProgress(1.0);
              setExplodedFactor(0.0);
              setHighlightFasteners(false);
              viewportRef.current?.focusCamera('full-rig');
            }
            if (mode === 'floor-plan') {
              setCompareMode(false);
              setInstallDemoActive(false);
              setPlaybackMode('idle');
              setAssemblyProgress(1.0);
              setExplodedFactor(0.0);
              setHighlightFasteners(false);
            }
          }}
          onLaunchInstallDemo={() => {
            soundFx.playDetent();
            setContextMenu(null);
            setActiveModal('install-demo');
          }}
        />

        {/* Fluid Center-Bottom Translucent Glass Dock + Floating Contextual Strip */}
        <BottomControlDock
          config={activeRigConfig}
          poles={poles}
          activePole={activePole}
          quote={quote}
          canAddPole={canAddPole}
          onSelectPole={(id) => {
            soundFx.playDetent();
            setActivePoleId(id);
            setSelectedPart(null);
          }}
          onAddPole={() => handleAddPole()}
          onRemoveActivePole={handleRemoveActivePole}
          onCenterActivePole={handleCenterActivePole}
          onChangeActivePole={handleChangeActivePole}
          onApplyFinishToAll={handleApplyFinishToAll}
          onChangeConfig={handleChangeConfig}
          activeTab={activeTab}
          onChangeTab={(tab) => {
            soundFx.playDetent();
            setActiveTab(tab);
          }}
          dockCollapsed={dockCollapsed}
          onToggleCollapse={() => {
            soundFx.playDetent();
            setDockCollapsed((c) => !c);
          }}
          onExpandDock={() => setDockCollapsed(false)}
          soundEnabled={soundEnabled}
          onToggleSound={handleToggleSound}
          arCameraActive={arCameraActive}
          onStartArCamera={startArCamera}
          onOpenRoomCapture={() => {
            soundFx.playDetent();
            setCaptureRoomOpen(true);
          }}
          onTriggerImportGlb={handleTriggerImportGlb}
          isImportingGlb={isImportingGlb}
          hasRoomReplica={Boolean(roomReplica)}
          hasGlbRoomReplica={Boolean(roomReplica?.glbRoom)}
          roomReplicaWallCount={roomReplica?.fourWallRoom?.wallCount ?? capturedWallCount}
          onOpenModal={(m) => {
            soundFx.playDetent();
            setActiveModal(m);
          }}
          compareMode={compareMode}
          onToggleCompareMode={handleToggleCompareMode}
          moveMode={moveMode}
          onToggleMoveMode={() => {
            soundFx.playDetent();
            setInstallDemoActive(false);
            setMoveMode((m) => !m);
            setLastClamp(null);
          }}
          cameraMotion={cameraMotion}
          onChangeCameraMotion={(mode) => {
            soundFx.playDetent();
            setCameraMotion(mode);
          }}
          onFocusCamera={handleFocusCamera}
          onChangeRoomShape={handleChangeRoomShape}
          onNotify={showToast}
          contextualStrip={
            <InspectorCallout
              config={activeRigConfig}
              poles={poles}
              activePole={activePole}
              compareMode={compareMode}
              compareFinish={compareFinish}
              onChangeCompareFinish={(f) => {
                soundFx.playDetent();
                setCompareFinish(f);
              }}
              moveMode={moveMode}
              lastClamp={lastClamp}
              onFocusCamera={handleFocusCamera}
              installDemoActive={installDemoActive}
              onExitInstallDemo={handleExitInstallDemo}
              activeStepIndex={activeStepIndex}
              assemblyProgress={assemblyProgress}
              onChangeAssemblyProgress={(p) => {
                setAssemblyProgress(p);
                if (p < 0.99) setHighlightFasteners(true);
              }}
              explodedFactor={explodedFactor}
              onChangeExplodedFactor={(f) => {
                setExplodedFactor(f);
                if (f > 0.05) setHighlightFasteners(true);
              }}
              playbackMode={playbackMode}
              onStartPlayback={(mode) => {
                soundFx.playDetent();
                if (mode !== 'idle') {
                  setViewportMode('3d');
                  setCompareMode(false);
                  setInstallDemoActive(true);
                  setHighlightFasteners(true);
                }
                setPlaybackMode(mode);
              }}
              selectedPart={selectedPart}
              onClearSelectedPart={() => {
                setSelectedPart(null);
                if (!installDemoActive) setHighlightFasteners(false);
                viewportRef.current?.focusCamera('full-rig');
              }}
              arCameraActive={arCameraActive}
              roomReplica={roomReplica}
              showInferredObjects={showInferredObjects}
              onToggleInferredObjects={() => {
                soundFx.playDetent();
                setShowInferredObjects((v) => !v);
              }}
              replicaRenderMode={replicaRenderMode}
              onChangeReplicaRenderMode={(mode) => {
                soundFx.playDetent();
                setReplicaRenderMode(mode);
              }}
              replicaWallViewMode={replicaWallViewMode}
              onChangeReplicaWallViewMode={(mode) => {
                soundFx.playDetent();
                setReplicaWallViewMode(mode);
              }}
              onOpenRoomCapture={() => {
                soundFx.playDetent();
                setCaptureRoomOpen(true);
              }}
              onRotateGlbRoom={handleRotateGlbRoom}
              onReplaceGlbRoom={handleTriggerImportGlb}
              onExitReplica={() => {
                soundFx.playDetent();
                handleChangeConfig({ environment: 'studio' });
              }}
              showReplicaDimensions={showReplicaDimensions}
              onToggleReplicaDimensions={() => {
                soundFx.playDetent();
                setShowReplicaDimensions((v) => !v);
              }}
              onMatchReplicaCamera={() => {
                soundFx.playDetent();
                viewportRef.current?.focusCamera('replica-match');
              }}
              viewportMode={viewportMode}
            />
          }
        />
      </main>

      {/* Interactive AR Surface Calibration, Point Cloud Room Scanner & Pole Fit HUD */}
      {arCameraActive && (
        <ARMeasurementOverlay
          videoRef={videoRef}
          arCameraError={arCameraError}
          uploadedPhotoUrl={arUploadedPhotoUrl}
          onUploadRoomPhoto={setArUploadedPhotoUrl}
          onReturnToCamera={handleReturnToArCamera}
          markers={arMarkers}
          onChangeMarkers={setArMarkers}
          scanPhase={arScanPhase}
          onChangeScanPhase={setArScanPhase}
          floorTaps={arFloorTaps}
          onChangeFloorTaps={setArFloorTaps}
          partialFloorPoints={arPartialFloorPoints}
          surfaceCalibration={arSurfaceCalibration}
          measurement={arMeasurement}
          onUpdatePointCloud={setArPointCloud}
          showPointCloud={arShowPointCloud}
          onToggleShowPointCloud={() => setArShowPointCloud((v) => !v)}
          activeFinish={activePole.finish}
          isSpinning={activePole.isSpinning}
          onChangeFinish={(finish) => handleChangeActivePole({ finish })}
          onToggleSpin={() => handleChangeActivePole({ isSpinning: !activePole.isSpinning })}
          onAutoSyncRoom={handleAutoSyncARRoom}
          onExit={stopArCamera}
        />
      )}

      {/* Right-Click Quick Edit Context Menu (Both 2D Floor Plan & 3D Studio) */}
      <PoleContextMenu
        menu={contextMenu}
        config={activeRigConfig}
        poles={poles}
        roomReplica={roomReplica}
        canAddPole={canAddPole}
        viewportMode={viewportMode}
        moveMode={moveMode}
        onClose={() => setContextMenu(null)}
        onChangePole={handleChangePoleById}
        onCenterPole={(poleId) => handleCenterPoleById(poleId || activePole.id)}
        onRemovePole={handleRemovePoleById}
        onAddPole={(preferred) => handleAddPole(preferred)}
        onToggleMoveMode={() => {
          soundFx.playDetent();
          setMoveMode((m) => !m);
          setLastClamp(null);
        }}
        onSwitchViewportMode={(mode) => {
          soundFx.playDetent();
          setViewportMode(mode);
          if (mode === 'floor-plan') {
            setCompareMode(false);
            setPlaybackMode('idle');
            setAssemblyProgress(1.0);
            setExplodedFactor(0.0);
          }
        }}
        onFocusPoleIn3D={(poleId) => {
          soundFx.playDetent();
          setActivePoleId(poleId);
          setViewportMode('3d');
          window.setTimeout(() => viewportRef.current?.focusCamera('full-rig'), 40);
        }}
        onResetView={() => {
          soundFx.playDetent();
          if (viewportMode === 'floor-plan') {
            setFloorPlanResetZoomSignal((n) => n + 1);
          } else {
            setCameraMotion('manual');
            viewportRef.current?.focusCamera('full-rig');
          }
        }}
      />

      {/* Hidden .GLB / .GLTF Room File Picker */}
      <input
        ref={glbFileInputRef}
        type="file"
        accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
        onChange={handleImportGlbChange}
        data-testid="import-glb-file-input"
        className="hidden"
      />

      {/* Lightweight Validation & Limit Toast Notification */}
      <ToastNotice
        toast={toast}
        lighting={config.lighting}
        onDismiss={() => {
          setToast(null);
          if (toastTimerRef.current !== null) {
            window.clearTimeout(toastTimerRef.current);
            toastTimerRef.current = null;
          }
        }}
      />

      {/* Non-blocking GLB Import Error Toast */}
      {glbImportError && (
        <div
          role="alert"
          data-testid="glb-import-error"
          className="fixed top-16 left-1/2 -translate-x-1/2 z-50 max-w-md w-[calc(100%-2rem)] rounded-xl border border-rose-400/45 bg-rose-950/92 text-rose-100 px-3.5 py-2.5 text-xs shadow-2xl flex items-start justify-between gap-3"
        >
          <span>{glbImportError}</span>
          <button
            type="button"
            onClick={() => setGlbImportError(null)}
            aria-label="Dismiss import error"
            className="text-rose-200 hover:text-white font-bold px-1 shrink-0"
          >
            ×
          </button>
        </div>
      )}

      {/* Standalone Multi-Wall Room Capture Modal (1..8 walls with sample wall fallback + AI 3D Objects) */}
      <RoomCaptureModal
        open={captureRoomOpen}
        lighting={config.lighting}
        ceilingHeightCm={config.ceilingHeightCm}
        wallCount={capturedWallCount}
        onChangeWallCount={setCapturedWallCount}
        photos={capturedWallPhotos}
        onChangePhotos={setCapturedWallPhotos}
        orientations={capturedWallOrientations}
        onChangeOrientations={setCapturedWallOrientations}
        cornerQuads={capturedWallQuads}
        onChangeCornerQuads={setCapturedWallQuads}
        onClose={() => setCaptureRoomOpen(false)}
        onGenerateRoom={handleApplyFourWallRoom}
        onTriggerImportGlb={handleTriggerImportGlb}
      />

      {/* Official X-POLE Installation Demo Video Modal */}
      <InstallDemoVideoModal
        open={activeModal === 'install-demo'}
        lighting={config.lighting}
        onClose={() => setActiveModal('none')}
      />

      {/* Official X-POLE Request Quote, Wholesale Login & CAD Export Modals */}
      <Modals
        activeModal={activeModal}
        onClose={() => setActiveModal('none')}
        onOpenModal={(m) => setActiveModal(m)}
        config={activeRigConfig}
        quote={quote}
        onChangePriceTier={(priceTier) => handleChangeConfig({ priceTier })}
        onExportCAD={handleExportCAD}
        onGenerateUSDZUrl={handleGenerateUSDZUrl}
        onCaptureSnapshot={handleCaptureSnapshot}
        onStartArCamera={startArCamera}
      />
    </div>
  );
}
