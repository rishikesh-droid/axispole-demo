import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  AlertTriangle,
  Crosshair,
  Maximize2,
  Minus,
  Plus,
} from 'lucide-react';
import type {
  FloorPlanUnit,
  LightingPreset,
  PoleClampResult,
  PoleContextMenuState,
  PoleDistributionMode,
  PoleInstance,
  PoleRigConfig,
  RoomPoint2D,
  RoomReplicaScene,
  RoomShapePresetId,
} from '../types/pole';
import {
  clampPolePosition,
  evaluateRoomPoleClearance,
  getClearanceRingRadiusM,
  getWallClearanceMarginM,
  isDarkLighting,
  MAX_ROOM_SIZE_M,
  POLE_FINISHES,
} from '../utils/poleConfig';
import type { ToastTone } from './ToastNotice';
import {
  computeFloorPlanGridLines,
  computeFloorPlanRect,
  computePoleWallDistances,
  floorPlanToWorld,
  formatFloorPlanDim,
  worldToFloorPlan,
  type FloorPlanRect,
} from '../utils/floorPlan';
import {
  computePolygonAreaSqM,
  getActiveRoomPolygon,
  getPolygonEdges,
  isDefaultRectangularRoom,
  isPointInsidePolygon,
  MAX_CUSTOM_WALLS,
  MIN_CUSTOM_WALLS,
  movePolygonEdge,
  movePolygonVertex,
  ROOM_SHAPE_PRESETS,
} from '../utils/roomPolygon';
import { soundFx } from '../utils/soundFx';

interface FloorPlanViewProps {
  config: PoleRigConfig;
  poles: PoleInstance[];
  activePoleId: string;
  canAddPole: boolean;
  roomReplica: RoomReplicaScene | null;
  showInferredObjects: boolean;
  onSelectPole: (poleId: string) => void;
  onMovePole: (poleId: string, x: number, z: number, clamp: PoleClampResult) => void;
  onCenterActivePole: () => void;
  onAddPole: () => void;
  onChangeLighting: (lighting: LightingPreset) => void;
  onChangeRoomShape: (preset: RoomShapePresetId, wallCount: number) => void;
  onUpdateRoomPolygon: (polygon: RoomPoint2D[], commitRecenter?: boolean) => void;
  onChangeDistribution: (mode: PoleDistributionMode) => void;
  onOpenContextMenu: (menu: PoleContextMenuState) => void;
  onNotify?: (message: string, tone?: ToastTone) => void;
  resetZoomSignal?: number;
}

export function FloorPlanView({
  config,
  poles,
  activePoleId,
  canAddPole,
  roomReplica,
  showInferredObjects,
  onSelectPole,
  onMovePole,
  onCenterActivePole,
  onAddPole,
  onChangeLighting: _onChangeLighting,
  onChangeRoomShape,
  onUpdateRoomPolygon,
  onChangeDistribution,
  onOpenContextMenu,
  onNotify,
  resetZoomSignal = 0,
}: FloorPlanViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [viewportSize, setViewportSize] = useState({ width: 960, height: 740 });
  const [zoom, setZoom] = useState(1);
  const [unit, setUnit] = useState<FloorPlanUnit>('m');
  const [wallsDraft, setWallsDraft] = useState<string | null>(null);
  const dragLimitNotifiedRef = useRef(false);
  const [draggingPoleId, setDraggingPoleId] = useState<string | null>(null);
  const [hoveredPoleId, setHoveredPoleId] = useState<string | null>(null);
  const [draggingVertexIdx, setDraggingVertexIdx] = useState<number | null>(null);
  const [hoveredVertexIdx, setHoveredVertexIdx] = useState<number | null>(null);
  const [draggingEdgeIdx, setDraggingEdgeIdx] = useState<number | null>(null);
  const [hoveredEdgeIdx, setHoveredEdgeIdx] = useState<number | null>(null);
  const [dragBoundaryHit, setDragBoundaryHit] = useState<{ wall: boolean; pole: boolean }>({
    wall: false,
    pole: false,
  });

  // Freeze projection rect during active wall/vertex dragging so walls track the cursor 1:1 without auto-scale jitter
  const dragFreezeRef = useRef<{
    planRect: FloorPlanRect;
    roomW: number;
    roomD: number;
    originPoly: RoomPoint2D[];
    latestPoly: RoomPoint2D[];
    startWorldX: number;
    startWorldZ: number;
  } | null>(null);

  useEffect(() => {
    if (resetZoomSignal > 0) setZoom(1);
  }, [resetZoomSignal]);

  const isWallDragging = draggingVertexIdx !== null || draggingEdgeIdx !== null;

  useEffect(() => {
    if (!draggingPoleId && !isWallDragging) return;
    const prevCursor = document.body.style.cursor;
    document.body.style.cursor = 'grabbing';
    return () => {
      document.body.style.cursor = prevCursor;
    };
  }, [draggingPoleId, isWallDragging]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 40 && rect.height > 40) {
        setViewportSize({ width: rect.width, height: rect.height });
      }
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const isCompactViewport = viewportSize.width < 640;
  const padX = isCompactViewport ? 36 : 116;
  const padY = isCompactViewport ? 32 : 86;
  const dockSafeBottom = isCompactViewport ? 372 : 212;
  const mobileTopOffset = isCompactViewport ? 116 : 22;

  const computedPlanRect = useMemo(() => {
    const raw = computeFloorPlanRect(
      viewportSize.width,
      Math.max(200, viewportSize.height - dockSafeBottom),
      config.roomWidthM,
      config.roomDepthM,
      zoom,
      padX,
      padY
    );
    return {
      ...raw,
      y: raw.y + mobileTopOffset,
    };
  }, [
    viewportSize.width,
    viewportSize.height,
    dockSafeBottom,
    mobileTopOffset,
    config.roomWidthM,
    config.roomDepthM,
    zoom,
    padX,
    padY,
  ]);

  const planRect =
    isWallDragging && dragFreezeRef.current ? dragFreezeRef.current.planRect : computedPlanRect;
  const projRoomW =
    isWallDragging && dragFreezeRef.current ? dragFreezeRef.current.roomW : config.roomWidthM;
  const projRoomD =
    isWallDragging && dragFreezeRef.current ? dragFreezeRef.current.roomD : config.roomDepthM;

  const isReplicaMode = config.environment === 'replica' && Boolean(roomReplica);

  const activePolygon = useMemo<RoomPoint2D[]>(() => {
    if (isReplicaMode) {
      const verts = roomReplica?.fourWallRoom?.polygonVertices;
      if (verts && verts.length >= 4) return verts;
    }
    return getActiveRoomPolygon(
      config.roomWidthM,
      config.roomDepthM,
      config.roomPolygon,
      config.roomWallCount ?? 4,
      config.roomShapePreset ?? 'rect-4'
    );
  }, [
    isReplicaMode,
    roomReplica,
    config.roomWidthM,
    config.roomDepthM,
    config.roomPolygon,
    config.roomWallCount,
    config.roomShapePreset,
  ]);

  const isStandardRect = useMemo(
    () =>
      !isReplicaMode &&
      isDefaultRectangularRoom(config.roomWidthM, config.roomDepthM, activePolygon),
    [isReplicaMode, config.roomWidthM, config.roomDepthM, activePolygon]
  );

  const polygonEdges = useMemo(() => getPolygonEdges(activePolygon), [activePolygon]);

  const polygonAreaSqM = useMemo(
    () => computePolygonAreaSqM(activePolygon),
    [activePolygon]
  );

  const polygonScreenPts = useMemo(
    () =>
      activePolygon.map((v) =>
        worldToFloorPlan(v.x, v.z, projRoomW, projRoomD, planRect)
      ),
    [activePolygon, projRoomW, projRoomD, planRect]
  );

  const polygonPointsAttr = useMemo(
    () => polygonScreenPts.map((pt) => `${pt.sx.toFixed(1)},${pt.sy.toFixed(1)}`).join(' '),
    [polygonScreenPts]
  );

  const gridLines = useMemo(() => {
    const maxSpan = Math.max(projRoomW, projRoomD);
    const stepM = maxSpan >= 20 ? 2.0 : maxSpan >= 10 ? 1.0 : 0.5;
    return computeFloorPlanGridLines(projRoomW, projRoomD, stepM);
  }, [projRoomW, projRoomD]);

  const activePole = useMemo(
    () => poles.find((p) => p.id === activePoleId) ?? poles[0],
    [poles, activePoleId]
  );

  const wallMarginM = getWallClearanceMarginM(
    config.mount,
    true,
    config.clearanceRadiusM
  );

  const obstacles = useMemo(
    () => (isReplicaMode && roomReplica ? roomReplica.objects : []),
    [isReplicaMode, roomReplica]
  );

  const clearanceEval = useMemo(
    () =>
      evaluateRoomPoleClearance(
        poles,
        config.roomWidthM,
        config.roomDepthM,
        config.clearanceRadiusM,
        isReplicaMode ? undefined : activePolygon,
        obstacles
      ),
    [
      poles,
      config.roomWidthM,
      config.roomDepthM,
      config.clearanceRadiusM,
      isReplicaMode,
      activePolygon,
      obstacles,
    ]
  );

  const violatedSet = useMemo(
    () => new Set(clearanceEval.violatedPoleIds),
    [clearanceEval.violatedPoleIds]
  );

  const activeDistances = useMemo(
    () => computePoleWallDistances(activePole, config.roomWidthM, config.roomDepthM, poles),
    [activePole, config.roomWidthM, config.roomDepthM, poles]
  );

  const isDark = isDarkLighting(config.lighting);
  const isNeon = config.lighting === 'mood-neon';
  const isSunset = config.lighting === 'sunset-flow';
  const isPulse = config.lighting === 'cyber-pulse';

  const accentHex = isNeon
    ? '#818cf8'
    : isSunset
      ? '#fb923c'
      : isPulse
        ? '#34d399'
        : isDark
          ? '#f59e0b'
          : '#5b21b6';

  const accentSoftFill = isNeon
    ? 'rgba(129, 140, 248, 0.14)'
    : isSunset
      ? 'rgba(251, 146, 60, 0.14)'
      : isPulse
        ? 'rgba(52, 211, 153, 0.14)'
        : isDark
          ? 'rgba(245, 158, 11, 0.14)'
          : 'rgba(91, 33, 182, 0.08)';

  const canvasBgClass = isNeon
    ? 'bg-[#0b0d15]'
    : isSunset
      ? 'bg-[#140d11]'
      : isPulse
        ? 'bg-[#081014]'
        : isDark
          ? 'bg-[#11100e]'
          : 'bg-[#f4f3ef]';

  const floorFill = isNeon
    ? '#141726'
    : isSunset
      ? '#1d1419'
      : isPulse
        ? '#0f1a20'
        : isDark
          ? '#1a1815'
          : '#eae6dc';

  const wallStroke = isDark ? '#cbd5e1' : '#33312d';
  const minorGridStroke = isDark ? 'rgba(255,255,255,0.055)' : 'rgba(60,55,46,0.08)';
  const majorGridStroke = isDark ? 'rgba(255,255,255,0.11)' : 'rgba(60,55,46,0.16)';
  const dimLineColor = isDark ? '#71717a' : '#78716c';
  const dimTextColor = isDark ? '#f4f4f5' : '#1c1917';
  const labelBgFill = isNeon
    ? '#0b0d15'
    : isSunset
      ? '#140d11'
      : isPulse
        ? '#081014'
        : isDark
          ? '#11100e'
          : '#f4f3ef';

  const surfaceToolbarClass = isNeon
    ? 'bg-[#12101f]/78 border-violet-300/20 text-zinc-100 backdrop-blur-xl backdrop-saturate-150 shadow-[0_8px_28px_rgba(0,0,0,0.42)]'
    : isSunset
      ? 'bg-[#1f1218]/78 border-rose-300/22 text-rose-50 backdrop-blur-xl backdrop-saturate-150 shadow-[0_8px_28px_rgba(0,0,0,0.42)]'
      : isPulse
        ? 'bg-[#0d181e]/78 border-emerald-300/22 text-emerald-50 backdrop-blur-xl backdrop-saturate-150 shadow-[0_8px_28px_rgba(0,0,0,0.42)]'
        : isDark
          ? 'bg-[#171412]/80 border-amber-300/20 text-stone-100 backdrop-blur-xl backdrop-saturate-150 shadow-[0_8px_28px_rgba(0,0,0,0.42)]'
          : 'bg-white/82 border-violet-900/12 text-stone-900 backdrop-blur-xl backdrop-saturate-150 shadow-[0_8px_24px_rgba(30,20,55,0.08)]';

  const toolBtnHover = isDark ? 'hover:bg-white/10' : 'hover:bg-stone-200/80';
  const shapeBtnActive = isDark
    ? 'bg-violet-500/45 text-white border-violet-300/60'
    : 'bg-violet-700 text-white border-violet-700';

  const clientToWorld = useCallback(
    (clientX: number, clientY: number, rect: FloorPlanRect, rW: number, rD: number) => {
      const svg = svgRef.current;
      if (!svg) return null;
      const svgRect = svg.getBoundingClientRect();
      return floorPlanToWorld(
        clientX - svgRect.left,
        clientY - svgRect.top,
        rW,
        rD,
        rect
      );
    },
    []
  );

  const movePoleToClientPoint = useCallback(
    (poleId: string, clientX: number, clientY: number) => {
      const raw = clientToWorld(clientX, clientY, planRect, projRoomW, projRoomD);
      if (!raw) return;

      const others = poles.filter((p) => p.id !== poleId);
      const clamped = clampPolePosition(
        raw.x,
        raw.z,
        config.roomWidthM,
        config.roomDepthM,
        config.mount,
        others,
        true,
        config.clearanceRadiusM,
        obstacles,
        isReplicaMode ? undefined : activePolygon
      );

      setDragBoundaryHit({
        wall: clamped.hitWallBoundary,
        pole: clamped.hitPoleBoundary,
      });
      onMovePole(poleId, clamped.x, clamped.z, clamped);
    },
    [
      clientToWorld,
      planRect,
      projRoomW,
      projRoomD,
      poles,
      config.roomWidthM,
      config.roomDepthM,
      config.mount,
      config.clearanceRadiusM,
      obstacles,
      isReplicaMode,
      activePolygon,
      onMovePole,
    ]
  );

  const handlePolePointerDown = (
    e: ReactPointerEvent<SVGGElement>,
    poleId: string
  ) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    onSelectPole(poleId);
    setDraggingPoleId(poleId);
    setDragBoundaryHit({ wall: false, pole: false });
    soundFx.playDetent();
  };

  const handlePolePointerMove = (
    e: ReactPointerEvent<SVGGElement>,
    poleId: string
  ) => {
    if (draggingPoleId !== poleId) return;
    e.stopPropagation();
    movePoleToClientPoint(poleId, e.clientX, e.clientY);
  };

  const handlePolePointerUp = (
    e: ReactPointerEvent<SVGGElement>,
    poleId: string
  ) => {
    if (draggingPoleId !== poleId) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    setDraggingPoleId(null);
    setDragBoundaryHit({ wall: false, pole: false });
  };

  // Interactive Wall Edge Dragging (stretch/pull any wall outward or inward)
  const handleEdgePointerDown = (
    e: ReactPointerEvent<SVGLineElement>,
    edgeIdx: number
  ) => {
    if (isReplicaMode || e.button !== 0) return;
    e.stopPropagation();
    const startWorld = clientToWorld(
      e.clientX,
      e.clientY,
      computedPlanRect,
      config.roomWidthM,
      config.roomDepthM
    );
    if (!startWorld) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragFreezeRef.current = {
      planRect: computedPlanRect,
      roomW: config.roomWidthM,
      roomD: config.roomDepthM,
      originPoly: activePolygon.map((p) => ({ ...p })),
      latestPoly: activePolygon.map((p) => ({ ...p })),
      startWorldX: startWorld.x,
      startWorldZ: startWorld.z,
    };
    dragLimitNotifiedRef.current = false;
    setDraggingEdgeIdx(edgeIdx);
    soundFx.playDetent();
  };

  const handleEdgePointerMove = (
    e: ReactPointerEvent<SVGLineElement>,
    edgeIdx: number
  ) => {
    if (draggingEdgeIdx !== edgeIdx || !dragFreezeRef.current) return;
    e.stopPropagation();
    const freeze = dragFreezeRef.current;
    const curWorld = clientToWorld(
      e.clientX,
      e.clientY,
      freeze.planRect,
      freeze.roomW,
      freeze.roomD
    );
    if (!curWorld) return;
    const dx = curWorld.x - freeze.startWorldX;
    const dz = curWorld.z - freeze.startWorldZ;
    const nextPoly = movePolygonEdge(freeze.originPoly, edgeIdx, dx, dz, MAX_ROOM_SIZE_M);
    if (!nextPoly) {
      if (!dragLimitNotifiedRef.current) {
        dragLimitNotifiedRef.current = true;
        onNotify?.('Room walls must stay between 9.8 ft and 100 ft without overlapping.', 'warning');
      }
      return;
    }
    freeze.latestPoly = nextPoly;
    onUpdateRoomPolygon(nextPoly, false);
  };

  const handleEdgePointerUp = (
    e: ReactPointerEvent<SVGLineElement>,
    edgeIdx: number
  ) => {
    if (draggingEdgeIdx !== edgeIdx) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const finalPoly = dragFreezeRef.current?.latestPoly;
    dragFreezeRef.current = null;
    setDraggingEdgeIdx(null);
    if (finalPoly) {
      onUpdateRoomPolygon(finalPoly, true);
    }
  };

  // Interactive Corner Vertex Dragging (reshape room corners freely)
  const handleVertexPointerDown = (
    e: ReactPointerEvent<SVGGElement>,
    vertexIdx: number
  ) => {
    if (isReplicaMode || e.button !== 0) return;
    e.stopPropagation();
    const startWorld = clientToWorld(
      e.clientX,
      e.clientY,
      computedPlanRect,
      config.roomWidthM,
      config.roomDepthM
    );
    if (!startWorld) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    dragFreezeRef.current = {
      planRect: computedPlanRect,
      roomW: config.roomWidthM,
      roomD: config.roomDepthM,
      originPoly: activePolygon.map((p) => ({ ...p })),
      latestPoly: activePolygon.map((p) => ({ ...p })),
      startWorldX: startWorld.x,
      startWorldZ: startWorld.z,
    };
    dragLimitNotifiedRef.current = false;
    setDraggingVertexIdx(vertexIdx);
    soundFx.playDetent();
  };

  const handleVertexPointerMove = (
    e: ReactPointerEvent<SVGGElement>,
    vertexIdx: number
  ) => {
    if (draggingVertexIdx !== vertexIdx || !dragFreezeRef.current) return;
    e.stopPropagation();
    const freeze = dragFreezeRef.current;
    const curWorld = clientToWorld(
      e.clientX,
      e.clientY,
      freeze.planRect,
      freeze.roomW,
      freeze.roomD
    );
    if (!curWorld) return;
    const nextPoly = movePolygonVertex(
      freeze.originPoly,
      vertexIdx,
      curWorld.x,
      curWorld.z,
      MAX_ROOM_SIZE_M
    );
    if (!nextPoly) {
      if (!dragLimitNotifiedRef.current) {
        dragLimitNotifiedRef.current = true;
        onNotify?.('Room corners must stay between 9.8 ft and 100 ft without overlapping.', 'warning');
      }
      return;
    }
    freeze.latestPoly = nextPoly;
    onUpdateRoomPolygon(nextPoly, false);
  };

  const handleVertexPointerUp = (
    e: ReactPointerEvent<SVGGElement>,
    vertexIdx: number
  ) => {
    if (draggingVertexIdx !== vertexIdx) return;
    e.stopPropagation();
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const finalPoly = dragFreezeRef.current?.latestPoly;
    dragFreezeRef.current = null;
    setDraggingVertexIdx(null);
    if (finalPoly) {
      onUpdateRoomPolygon(finalPoly, true);
    }
  };

  const handlePoleContextMenu = (
    e: ReactMouseEvent<SVGGElement>,
    poleId: string
  ) => {
    e.preventDefault();
    e.stopPropagation();
    onSelectPole(poleId);
    onOpenContextMenu({
      screenX: e.clientX,
      screenY: e.clientY,
      source: 'floor-plan',
      poleId,
    });
  };

  const handleCanvasContextMenu = (e: ReactMouseEvent<SVGSVGElement>) => {
    e.preventDefault();
    const world = clientToWorld(e.clientX, e.clientY, planRect, projRoomW, projRoomD);
    if (!world) return;
    const insideRoom = isPointInsidePolygon(world.x, world.z, activePolygon);

    onOpenContextMenu({
      screenX: e.clientX,
      screenY: e.clientY,
      source: 'floor-plan',
      poleId: null,
      worldX: insideRoom ? Number(world.x.toFixed(3)) : undefined,
      worldZ: insideRoom ? Number(world.z.toFixed(3)) : undefined,
    });
  };

  const handlePoleKeyDown = (e: ReactKeyboardEvent<SVGGElement>, pole: PoleInstance) => {
    const step = e.shiftKey ? 0.25 : 0.1;
    let dx = 0;
    let dz = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dz = -step;
    else if (e.key === 'ArrowDown') dz = step;
    else return;

    e.preventDefault();
    onSelectPole(pole.id);
    const others = poles.filter((p) => p.id !== pole.id);
    const clamped = clampPolePosition(
      pole.x + dx,
      pole.z + dz,
      config.roomWidthM,
      config.roomDepthM,
      config.mount,
      others,
      true,
      config.clearanceRadiusM,
      obstacles,
      isReplicaMode ? undefined : activePolygon
    );
    onMovePole(pole.id, clamped.x, clamped.z, clamped);
  };

  // Safe inner placement rectangle (for standard rectangular rooms)
  const safeInsetPx = Math.min(
    planRect.width / 2,
    planRect.height / 2,
    wallMarginM * planRect.pxPerMeter
  );
  const safeBoxX = planRect.x + safeInsetPx;
  const safeBoxY = planRect.y + safeInsetPx;
  const safeBoxW = Math.max(0, planRect.width - safeInsetPx * 2);
  const safeBoxH = Math.max(0, planRect.height - safeInsetPx * 2);

  const activePt = worldToFloorPlan(
    activePole.x,
    activePole.z,
    projRoomW,
    projRoomD,
    planRect
  );

  const activePoleViolated = violatedSet.has(activePole.id);
  const ringRadiusM = getClearanceRingRadiusM(config.clearanceRadiusM);
  const clearanceRadiusPx = ringRadiusM * planRect.pxPerMeter;
  const vectorAngleRad = (34 * Math.PI) / 180;
  const vectorEndX = activePt.sx + Math.cos(vectorAngleRad) * clearanceRadiusPx;
  const vectorEndY = activePt.sy + Math.sin(vectorAngleRad) * clearanceRadiusPx;

  const visibleReplicaObjects = useMemo(() => {
    if (!isReplicaMode || !roomReplica) return [];
    if (roomReplica.fourWallRoom) {
      return showInferredObjects ? roomReplica.objects : [];
    }
    return roomReplica.objects.filter((obj) => showInferredObjects || !obj.inferred);
  }, [isReplicaMode, roomReplica, showInferredObjects]);

  const areaLabel =
    unit === 'ft'
      ? `${Math.round(polygonAreaSqM * 10.7639)} sq ft`
      : `${polygonAreaSqM.toFixed(1)} m²`;

  const currentWallCount = config.roomWallCount ?? activePolygon.length;
  const showPerWallLengths = !isStandardRect || isWallDragging;

  return (
    <div
      ref={containerRef}
      data-testid="floor-plan-view"
      className={`relative w-full h-full overflow-hidden select-none transition-colors duration-200 ${canvasBgClass}`}
    >
      {/* Interactive Architectural SVG Floor Plan */}
      <svg
        ref={svgRef}
        width={viewportSize.width}
        height={viewportSize.height}
        viewBox={`0 0 ${viewportSize.width} ${viewportSize.height}`}
        onContextMenu={handleCanvasContextMenu}
        className={`w-full h-full block touch-none ${
          draggingPoleId || isWallDragging
            ? 'cursor-grabbing'
            : hoveredPoleId || hoveredVertexIdx !== null || hoveredEdgeIdx !== null
              ? 'cursor-grab'
              : 'cursor-default'
        }`}
        role="img"
        aria-label={`Interactive 2D floor plan of ${currentWallCount}-wall room (${formatFloorPlanDim(config.roomWidthM, unit)} by ${formatFloorPlanDim(config.roomDepthM, unit)}) with ${poles.length} draggable pole${poles.length > 1 ? 's' : ''}`}
      >
        <defs>
          <marker
            id="clearance-arrowhead"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="7"
            markerHeight="7"
            orient="auto-start-reverse"
          >
            <path
              d="M 0 1 L 10 5 L 0 9 z"
              fill={activePoleViolated ? '#ef4444' : isDark ? '#e4e4e7' : '#262626'}
            />
          </marker>
          <clipPath id="room-interior-clip">
            <polygon points={polygonPointsAttr} />
          </clipPath>
        </defs>

        {/* Room Interior Fill */}
        <polygon
          points={polygonPointsAttr}
          fill={floorFill}
          data-testid="floor-plan-polygon-fill"
        />

        {/* Room Interior Architectural Grid + Optional Replica Objects (Clipped to Room Polygon) */}
        <g clipPath="url(#room-interior-clip)">
          {/* Vertical grid lines */}
          {gridLines.verticals.map((line) => {
            const xPos = planRect.x + line.offsetM * planRect.pxPerMeter;
            return (
              <line
                key={`gv-${line.offsetM}`}
                x1={xPos}
                y1={planRect.y - 400}
                x2={xPos}
                y2={planRect.y + planRect.height + 400}
                stroke={line.isMajor ? majorGridStroke : minorGridStroke}
                strokeWidth={line.isMajor ? 1.1 : 0.75}
              />
            );
          })}

          {/* Horizontal grid lines */}
          {gridLines.horizontals.map((line) => {
            const yPos = planRect.y + line.offsetM * planRect.pxPerMeter;
            return (
              <line
                key={`gh-${line.offsetM}`}
                x1={planRect.x - 400}
                y1={yPos}
                x2={planRect.x + planRect.width + 400}
                y2={yPos}
                stroke={line.isMajor ? majorGridStroke : minorGridStroke}
                strokeWidth={line.isMajor ? 1.1 : 0.75}
              />
            );
          })}

          {/* Scanned Room Replica Furniture Footprints */}
          {visibleReplicaObjects.map((obj) => {
            const pt = worldToFloorPlan(obj.x, obj.z, projRoomW, projRoomD, planRect);
            const wPx = Math.max(12, obj.widthM * planRect.pxPerMeter);
            const hPx = Math.max(12, obj.depthM * planRect.pxPerMeter);
            return (
              <g
                key={obj.id}
                transform={`translate(${pt.sx}, ${pt.sy}) rotate(${obj.rotationDeg})`}
                opacity={obj.inferred ? 0.52 : 0.8}
              >
                <rect
                  x={-wPx / 2}
                  y={-hPx / 2}
                  width={wPx}
                  height={hPx}
                  rx={3}
                  fill={isDark ? 'rgba(255,255,255,0.08)' : 'rgba(68,64,60,0.1)'}
                  stroke={isDark ? 'rgba(255,255,255,0.22)' : 'rgba(68,64,60,0.32)'}
                  strokeWidth={1}
                  strokeDasharray={obj.inferred ? '3 3' : undefined}
                />
                {wPx > 34 && hPx > 18 && (
                  <text
                    x={0}
                    y={3}
                    textAnchor="middle"
                    fontSize={9}
                    fontWeight={500}
                    fill={isDark ? '#a1a1aa' : '#57534e'}
                  >
                    {obj.label}
                  </text>
                )}
              </g>
            );
          })}

          {/* Safe Placement Inner Zone Boundary (standard rect rooms) */}
          {isStandardRect &&
            (draggingPoleId !== null || config.showClearanceRing) &&
            safeBoxW > 2 &&
            safeBoxH > 2 && (
              <rect
                x={safeBoxX}
                y={safeBoxY}
                width={safeBoxW}
                height={safeBoxH}
                fill="none"
                stroke={
                  dragBoundaryHit.wall
                    ? '#f59e0b'
                    : isDark
                      ? 'rgba(255,255,255,0.14)'
                      : 'rgba(68,64,60,0.18)'
                }
                strokeWidth={dragBoundaryHit.wall ? 1.8 : 1}
                strokeDasharray="5 5"
              />
            )}

          {/* Active Pole Crosshair Alignment Guides */}
          <line
            x1={activePt.sx}
            y1={planRect.y - 200}
            x2={activePt.sx}
            y2={planRect.y + planRect.height + 200}
            stroke={activePoleViolated ? '#ef4444' : accentHex}
            strokeOpacity={0.35}
            strokeWidth={1.3}
            strokeDasharray="5 5"
          />
          <line
            x1={planRect.x - 200}
            y1={activePt.sy}
            x2={planRect.x + planRect.width + 200}
            y2={activePt.sy}
            stroke={activePoleViolated ? '#ef4444' : accentHex}
            strokeOpacity={0.35}
            strokeWidth={1.3}
            strokeDasharray="5 5"
          />

          {/* Live Wall Clearance Distance Tags on Standard Rectangular Crosshairs */}
          {isStandardRect && planRect.width > 200 && planRect.height > 200 && (
            <g pointerEvents="none" fontFamily="var(--font-mono)" fontSize={9.5} fontWeight={600}>
              {activePt.sx - planRect.x > 64 && (
                <text
                  x={(planRect.x + activePt.sx) / 2}
                  y={activePt.sy - 6}
                  textAnchor="middle"
                  fill={isDark ? '#a1a1aa' : '#57534e'}
                >
                  {formatFloorPlanDim(activeDistances.leftM, unit)}
                </text>
              )}
              {planRect.x + planRect.width - activePt.sx > 64 && (
                <text
                  x={(activePt.sx + planRect.x + planRect.width) / 2}
                  y={activePt.sy - 6}
                  textAnchor="middle"
                  fill={isDark ? '#a1a1aa' : '#57534e'}
                >
                  {formatFloorPlanDim(activeDistances.rightM, unit)}
                </text>
              )}
              {activePt.sy - planRect.y > 46 && (
                <text
                  x={activePt.sx + 7}
                  y={(planRect.y + activePt.sy) / 2 + 3}
                  textAnchor="start"
                  fill={isDark ? '#a1a1aa' : '#57534e'}
                >
                  {formatFloorPlanDim(activeDistances.topM, unit)}
                </text>
              )}
              {planRect.y + planRect.height - activePt.sy > 46 && (
                <text
                  x={activePt.sx + 7}
                  y={(activePt.sy + planRect.y + planRect.height) / 2 + 3}
                  textAnchor="start"
                  fill={isDark ? '#a1a1aa' : '#57534e'}
                >
                  {formatFloorPlanDim(activeDistances.bottomM, unit)}
                </text>
              )}
            </g>
          )}
        </g>

        {/* Clearance Circles for All Poles (exact X-POLE diameter = clearanceM, colored by Specification) */}
        {poles.map((pole) => {
          const pt = worldToFloorPlan(pole.x, pole.z, projRoomW, projRoomD, planRect);
          const isActive = pole.id === activePole.id;
          const isViolated = violatedSet.has(pole.id);
          const specHex = pole.specColorHex || accentHex;
          const showRing =
            config.showClearanceRing || isActive || draggingPoleId === pole.id || isViolated;
          if (!showRing) return null;
          return (
            <circle
              key={`ring-${pole.id}`}
              cx={pt.sx}
              cy={pt.sy}
              r={clearanceRadiusPx}
              data-testid={`floor-plan-ring-${pole.id}`}
              data-violation={isViolated ? 'true' : 'false'}
              data-spec-color={specHex}
              fill={
                isViolated
                  ? 'rgba(239, 68, 68, 0.14)'
                  : isActive
                    ? `${specHex}1c`
                    : `${specHex}0b`
              }
              stroke={
                isViolated
                  ? '#ef4444'
                  : dragBoundaryHit.pole && isActive
                    ? '#f59e0b'
                    : specHex
              }
              strokeOpacity={isViolated ? 0.94 : isActive ? 0.88 : 0.48}
              strokeWidth={isViolated ? 2.1 : isActive ? 1.8 : 1.15}
              strokeDasharray="5 4"
              pointerEvents="none"
            />
          );
        })}

        {/* Signature Radial Dashed Clearance Vector Arrow on Active Pole */}
        {clearanceRadiusPx > 28 && (
          <g pointerEvents="none">
            <line
              x1={activePt.sx + Math.cos(vectorAngleRad) * 12}
              y1={activePt.sy + Math.sin(vectorAngleRad) * 12}
              x2={vectorEndX}
              y2={vectorEndY}
              stroke={activePoleViolated ? '#ef4444' : activePole.specColorHex || accentHex}
              strokeOpacity={activePoleViolated ? 0.85 : 0.62}
              strokeWidth={2.6}
              strokeDasharray="4 4"
              markerEnd="url(#clearance-arrowhead)"
            />
            <g
              transform={`translate(${activePt.sx + Math.cos(vectorAngleRad) * (clearanceRadiusPx * 0.56) + 18}, ${
                activePt.sy + Math.sin(vectorAngleRad) * (clearanceRadiusPx * 0.56) - 8
              })`}
            >
              <rect
                x={-28}
                y={-9}
                width={56}
                height={17}
                rx={4}
                fill={
                  activePoleViolated
                    ? 'rgba(239, 68, 68, 0.94)'
                    : isDark
                      ? 'rgba(14,16,24,0.88)'
                      : 'rgba(250,249,246,0.92)'
                }
                stroke={
                  activePoleViolated
                    ? '#fca5a5'
                    : isDark
                      ? 'rgba(255,255,255,0.12)'
                      : 'rgba(68,64,60,0.16)'
                }
                strokeWidth={0.8}
              />
              <text
                x={0}
                y={3}
                textAnchor="middle"
                fontSize={9.5}
                fontWeight={600}
                fontFamily="var(--font-mono)"
                fill={activePoleViolated ? '#ffffff' : dimTextColor}
              >
                Ø {formatFloorPlanDim(config.clearanceRadiusM, unit)}
              </text>
            </g>
          </g>
        )}

        {/* Architectural Outer Room Walls (4–10 Walls) */}
        <polygon
          points={polygonPointsAttr}
          fill="none"
          stroke={wallStroke}
          strokeWidth={4.5}
          strokeLinejoin="round"
          data-testid="floor-plan-polygon-walls"
        />

        {/* Studio Architectural Wall Markers (for standard 4-wall Studio) */}
        {config.environment === 'studio' && isStandardRect && (
          <>
            <line
              x1={planRect.x + planRect.width * 0.14}
              y1={planRect.y + 4.5}
              x2={planRect.x + planRect.width * 0.86}
              y2={planRect.y + 4.5}
              stroke={isDark ? '#38bdf8' : '#0284c7'}
              strokeOpacity={0.75}
              strokeWidth={2.5}
              pointerEvents="none"
            />
            <text
              x={planRect.x + planRect.width / 2}
              y={planRect.y + 16}
              textAnchor="middle"
              fontSize={9}
              fontWeight={600}
              fill={isDark ? '#7dd3fc' : '#0369a1'}
              opacity={0.85}
              pointerEvents="none"
            >
              Mirror Wall
            </text>

            <line
              x1={planRect.x + 4.5}
              y1={planRect.y + planRect.height * 0.18}
              x2={planRect.x + 4.5}
              y2={planRect.y + planRect.height * 0.82}
              stroke={isDark ? '#d97706' : '#92400e'}
              strokeOpacity={0.75}
              strokeWidth={2.5}
              pointerEvents="none"
            />
          </>
        )}

        {/* Interactive Wall Edge Drag/Stretch Handles (non-replica rooms) */}
        {!isReplicaMode &&
          polygonEdges.map((edge, idx) => {
            const pA = polygonScreenPts[idx];
            const pB = polygonScreenPts[(idx + 1) % polygonScreenPts.length];
            if (!pA || !pB) return null;
            const isActiveEdge = draggingEdgeIdx === idx || hoveredEdgeIdx === idx;
            const midX = (pA.sx + pB.sx) / 2;
            const midY = (pA.sy + pB.sy) / 2;
            const outOffset = 17;
            const labelX = midX + edge.outwardNormalX * outOffset;
            const labelY = midY + edge.outwardNormalZ * outOffset;

            return (
              <g key={`wall-edge-${idx}`}>
                {/* Highlight active/hovered wall */}
                {isActiveEdge && (
                  <line
                    x1={pA.sx}
                    y1={pA.sy}
                    x2={pB.sx}
                    y2={pB.sy}
                    stroke={accentHex}
                    strokeWidth={6}
                    strokeLinecap="round"
                    pointerEvents="none"
                  />
                )}
                {/* Wide invisible drag hit line */}
                <line
                  x1={pA.sx}
                  y1={pA.sy}
                  x2={pB.sx}
                  y2={pB.sy}
                  stroke="transparent"
                  strokeWidth={20}
                  data-testid={`floor-plan-wall-edge-${idx}`}
                  className={draggingEdgeIdx === idx ? 'cursor-grabbing' : 'cursor-move'}
                  onPointerEnter={() => setHoveredEdgeIdx(idx)}
                  onPointerLeave={() =>
                    setHoveredEdgeIdx((cur) => (cur === idx ? null : cur))
                  }
                  onPointerDown={(e) => handleEdgePointerDown(e, idx)}
                  onPointerMove={(e) => handleEdgePointerMove(e, idx)}
                  onPointerUp={(e) => handleEdgePointerUp(e, idx)}
                  onPointerCancel={(e) => handleEdgePointerUp(e, idx)}
                />
                {/* Subtle wall midpoint stretch pill */}
                <circle
                  cx={midX}
                  cy={midY}
                  r={isActiveEdge ? 5 : 3.5}
                  fill={isActiveEdge ? accentHex : isDark ? '#e4e4e7' : '#ffffff'}
                  stroke={accentHex}
                  strokeWidth={1.6}
                  pointerEvents="none"
                />
                {/* Live per-wall length readout on custom shapes or during drag */}
                {showPerWallLengths && (
                  <g transform={`translate(${labelX}, ${labelY})`} pointerEvents="none">
                    <rect
                      x={-22}
                      y={-8}
                      width={44}
                      height={16}
                      rx={4}
                      fill={labelBgFill}
                      fillOpacity={0.92}
                      stroke={isActiveEdge ? accentHex : dimLineColor}
                      strokeWidth={isActiveEdge ? 1 : 0.6}
                    />
                    <text
                      x={0}
                      y={3}
                      textAnchor="middle"
                      fontSize={9}
                      fontWeight={700}
                      fontFamily="var(--font-mono)"
                      fill={isActiveEdge ? accentHex : dimTextColor}
                    >
                      {formatFloorPlanDim(edge.lengthM, unit)}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

        {/* Interactive Corner Vertex Drag Handles (non-replica rooms) */}
        {!isReplicaMode &&
          polygonScreenPts.map((pt, idx) => {
            const isActiveVert = draggingVertexIdx === idx || hoveredVertexIdx === idx;
            return (
              <g
                key={`wall-vertex-${idx}`}
                transform={`translate(${pt.sx}, ${pt.sy})`}
                data-testid={`floor-plan-vertex-${idx}`}
                className={draggingVertexIdx === idx ? 'cursor-grabbing' : 'cursor-grab'}
                onPointerEnter={() => setHoveredVertexIdx(idx)}
                onPointerLeave={() =>
                  setHoveredVertexIdx((cur) => (cur === idx ? null : cur))
                }
                onPointerDown={(e) => handleVertexPointerDown(e, idx)}
                onPointerMove={(e) => handleVertexPointerMove(e, idx)}
                onPointerUp={(e) => handleVertexPointerUp(e, idx)}
                onPointerCancel={(e) => handleVertexPointerUp(e, idx)}
              >
                <circle r={16} fill="transparent" />
                {isActiveVert && <circle r={11} fill={accentHex} fillOpacity={0.22} />}
                <circle
                  r={isActiveVert ? 6.5 : 5}
                  fill="#ffffff"
                  stroke={isActiveVert ? accentHex : wallStroke}
                  strokeWidth={isActiveVert ? 2.4 : 1.8}
                />
              </g>
            );
          })}

        {/* Top & Left External Architectural Dimension Lines (standard rectangular rooms when idle) */}
        {isStandardRect && !isWallDragging && (
          <>
            <g pointerEvents="none">
              <line
                x1={planRect.x}
                y1={planRect.y - 24}
                x2={planRect.x + planRect.width}
                y2={planRect.y - 24}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <line
                x1={planRect.x}
                y1={planRect.y - 29}
                x2={planRect.x}
                y2={planRect.y - 19}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <line
                x1={planRect.x + planRect.width}
                y1={planRect.y - 29}
                x2={planRect.x + planRect.width}
                y2={planRect.y - 19}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <rect
                x={planRect.x + planRect.width / 2 - 36}
                y={planRect.y - 34}
                width={72}
                height={20}
                rx={4}
                fill={labelBgFill}
              />
              <text
                x={planRect.x + planRect.width / 2}
                y={planRect.y - 20}
                textAnchor="middle"
                fontSize={12}
                fontWeight={700}
                fontFamily="var(--font-mono)"
                fill={dimTextColor}
              >
                {formatFloorPlanDim(config.roomWidthM, unit)}
              </text>
            </g>

            <g pointerEvents="none">
              <line
                x1={planRect.x - 26}
                y1={planRect.y}
                x2={planRect.x - 26}
                y2={planRect.y + planRect.height}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <line
                x1={planRect.x - 31}
                y1={planRect.y}
                x2={planRect.x - 21}
                y2={planRect.y}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <line
                x1={planRect.x - 31}
                y1={planRect.y + planRect.height}
                x2={planRect.x - 21}
                y2={planRect.y + planRect.height}
                stroke={dimLineColor}
                strokeWidth={1.1}
              />
              <g
                transform={`translate(${planRect.x - 26}, ${planRect.y + planRect.height / 2}) rotate(-90)`}
              >
                <rect x={-36} y={-10} width={72} height={20} rx={4} fill={labelBgFill} />
                <text
                  x={0}
                  y={4}
                  textAnchor="middle"
                  fontSize={12}
                  fontWeight={700}
                  fontFamily="var(--font-mono)"
                  fill={dimTextColor}
                >
                  {formatFloorPlanDim(config.roomDepthM, unit)}
                </text>
              </g>
            </g>
          </>
        )}

        {/* Draggable Pole Markers (Spec-colored highlights + S1-1..S2-1 identifiers) */}
        {poles.map((pole, idx) => {
          const pt = worldToFloorPlan(pole.x, pole.z, projRoomW, projRoomD, planRect);
          const isActive = pole.id === activePole.id;
          const isDragging = draggingPoleId === pole.id;
          const isHovered = hoveredPoleId === pole.id;
          const isViolated = violatedSet.has(pole.id);
          const finishSpec = POLE_FINISHES[pole.finish];
          const tag = pole.displayCode ?? `S1-${idx + 1}`;
          const markerAccent = isViolated ? '#ef4444' : pole.specColorHex || accentHex;
          const denseLayout = poles.length >= 12 || clearanceRadiusPx < 34;
          const outerR = denseLayout
            ? isActive || isHovered
              ? 8
              : 6.5
            : isActive || isHovered
              ? 10.5
              : 8.5;
          const innerR = denseLayout ? (isActive ? 4.8 : 4.0) : isActive ? 6.2 : 5;
          const labelFontSize = denseLayout ? 9.5 : 11;
          const labelY = denseLayout ? -12.5 : -16.5;
          const badgeW = Math.max(denseLayout ? 28 : 34, tag.length * (denseLayout ? 6.2 : 7.2) + 8);
          const badgeH = denseLayout ? 14 : 16;

          return (
            <g
              key={pole.id}
              transform={`translate(${pt.sx}, ${pt.sy})`}
              className={isDragging ? 'cursor-grabbing' : 'cursor-grab'}
              tabIndex={0}
              role="button"
              data-testid={`floor-plan-pole-${idx + 1}`}
              data-pole-code={tag}
              aria-label={`${tag} (${finishSpec.shortName}) at X ${pole.x.toFixed(2)}m, Z ${pole.z.toFixed(2)}m. Drag, arrow keys, or right-click to edit.`}
              onPointerEnter={() => setHoveredPoleId(pole.id)}
              onPointerLeave={() =>
                setHoveredPoleId((cur) => (cur === pole.id ? null : cur))
              }
              onPointerDown={(e) => handlePolePointerDown(e, pole.id)}
              onPointerMove={(e) => handlePolePointerMove(e, pole.id)}
              onPointerUp={(e) => handlePolePointerUp(e, pole.id)}
              onPointerCancel={(e) => handlePolePointerUp(e, pole.id)}
              onContextMenu={(e) => handlePoleContextMenu(e, pole.id)}
              onKeyDown={(e) => handlePoleKeyDown(e, pole)}
              style={{ outline: 'none' }}
            >
              <circle r={denseLayout ? 18 : 24} fill="transparent" />

              {(isActive || isHovered || isViolated) && (
                <circle
                  r={denseLayout ? (isDragging ? 14 : 12) : isDragging ? 20 : isHovered ? 18 : 16}
                  fill={markerAccent}
                  fillOpacity={isDragging ? 0.28 : isHovered ? 0.22 : 0.16}
                />
              )}

              <circle
                r={outerR}
                fill="#ffffff"
                stroke={markerAccent}
                strokeWidth={isActive || isViolated ? 2.4 : isHovered ? 2 : 1.5}
              />
              <circle r={innerR} fill={markerAccent} />
              <circle r={denseLayout ? 1.6 : 2.1} fill={finishSpec.swatchHex} />

              <g transform={`translate(0, ${labelY})`} pointerEvents="none">
                <rect
                  x={-badgeW / 2}
                  y={-badgeH / 2 - 2.5}
                  width={badgeW}
                  height={badgeH}
                  rx={badgeH / 2}
                  fill={
                    isActive || isViolated
                      ? markerAccent
                      : isDark
                        ? 'rgba(15, 17, 26, 0.88)'
                        : 'rgba(255, 255, 255, 0.94)'
                  }
                  stroke={markerAccent}
                  strokeOpacity={isActive || isViolated ? 1 : 0.55}
                  strokeWidth={isActive || isViolated ? 1.2 : 0.9}
                />
                <text
                  x={0}
                  y={0.8}
                  textAnchor="middle"
                  fontSize={labelFontSize}
                  fontWeight={700}
                  fontFamily="var(--font-mono)"
                  fill={isActive || isViolated ? '#ffffff' : markerAccent}
                >
                  {tag}
                </text>
              </g>
            </g>
          );
        })}
      </svg>

      {/* Desktop Left (below Mode Bar): Room Shape Presets + 4–10 Walls Input */}
      {!isReplicaMode && (
        <div
          data-testid="floor-plan-shape-bar"
          className={`hidden sm:flex absolute top-[62px] left-4 z-20 items-center gap-1 p-1 rounded-xl border ${surfaceToolbarClass}`}
        >
          {ROOM_SHAPE_PRESETS.map((preset) => {
            const active =
              (config.roomShapePreset ?? 'rect-4') === preset.id &&
              currentWallCount === preset.walls;
            return (
              <button
                key={preset.id}
                type="button"
                data-testid={`fp-shape-${preset.id}`}
                onClick={() => onChangeRoomShape(preset.id, preset.walls)}
                aria-pressed={active}
                className={`px-2 py-1 rounded-lg border text-[10.5px] font-semibold transition-colors whitespace-nowrap ${
                  active ? shapeBtnActive : `border-transparent ${toolBtnHover}`
                }`}
              >
                {preset.shortLabel}
              </button>
            );
          })}
          <span
            className={`h-4 w-px mx-0.5 ${isDark ? 'bg-white/15' : 'bg-stone-300'}`}
            aria-hidden="true"
          />
          <label
            htmlFor="fp-wall-count-input"
            className={`text-[10px] font-semibold pl-0.5 ${
              isDark ? 'text-zinc-300' : 'text-stone-600'
            }`}
          >
            Walls
          </label>
          <input
            id="fp-wall-count-input"
            data-testid="fp-wall-count-input"
            type="number"
            min={MIN_CUSTOM_WALLS}
            max={MAX_CUSTOM_WALLS}
            value={wallsDraft !== null ? wallsDraft : currentWallCount}
            onChange={(e) => {
              const txt = e.target.value;
              if (txt === '') {
                setWallsDraft('');
                return;
              }
              const raw = Math.round(Number(txt));
              if (!Number.isFinite(raw)) return;
              if (raw > MAX_CUSTOM_WALLS) {
                setWallsDraft(null);
                onChangeRoomShape('custom', MAX_CUSTOM_WALLS);
                onNotify?.(`Maximum supported room shape is ${MAX_CUSTOM_WALLS} walls.`, 'warning');
                return;
              }
              setWallsDraft(txt);
              if (raw >= MIN_CUSTOM_WALLS) {
                onChangeRoomShape(raw === 4 ? 'rect-4' : 'custom', raw);
              }
            }}
            onBlur={() => {
              if (wallsDraft !== null) {
                const raw = Math.round(Number(wallsDraft));
                if (Number.isFinite(raw) && raw < MIN_CUSTOM_WALLS) {
                  onChangeRoomShape('rect-4', MIN_CUSTOM_WALLS);
                  onNotify?.(`Minimum room shape is ${MIN_CUSTOM_WALLS} walls.`, 'warning');
                }
                setWallsDraft(null);
              }
            }}
            className={`w-11 rounded-lg border px-1 py-0.5 text-center font-mono text-[11px] font-bold tabular-nums outline-none ${
              isDark
                ? 'bg-black/35 border-white/18 text-white'
                : 'bg-white/90 border-stone-300 text-stone-900'
            }`}
          />
        </div>
      )}

      {/* Top-Right (Desktop) / Top-Center below Mode Bar (Mobile) Frosted Blueprint Controls */}
      <div className="absolute top-[50px] sm:top-3 left-1/2 -translate-x-1/2 sm:left-auto sm:translate-x-0 sm:right-4 z-20 flex flex-col items-center sm:items-end gap-1.5 sm:gap-2 max-w-[calc(100vw-16px)]">
        <div
          className={`hidden sm:flex items-center gap-3 px-3 py-1.5 rounded-xl border text-[11px] ${surfaceToolbarClass}`}
        >
          <span className="font-mono font-semibold tabular-nums">
            {currentWallCount} Walls · {areaLabel}
          </span>
          <span className={isDark ? 'text-zinc-600' : 'text-stone-300'} aria-hidden="true">
            |
          </span>
          <span className={isDark ? 'text-zinc-300' : 'text-stone-600'}>
            {draggingVertexIdx !== null
              ? 'Reshaping corner · Release to sync 3D'
              : draggingEdgeIdx !== null
                ? 'Stretching wall · Release to sync 3D'
                : draggingPoleId
                  ? dragBoundaryHit.pole
                    ? 'Min pole spacing reached'
                    : dragBoundaryHit.wall
                      ? `Min ${formatFloorPlanDim(wallMarginM, unit)} wall margin`
                      : `Moving ${activePole.label} · ${activePole.x.toFixed(2)}m, ${activePole.z.toFixed(2)}m`
                  : 'Drag poles, walls or corners to customize'}
          </span>
        </div>

        <div className="flex flex-nowrap items-center justify-center sm:justify-end gap-1.5">
          <div
            className={`inline-flex items-center p-0.5 rounded-xl border ${surfaceToolbarClass}`}
            role="group"
            aria-label="Floor plan zoom controls"
          >
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.0, Number((z + 0.15).toFixed(2))))}
              aria-label="Zoom in floor plan"
              title="Zoom in"
              className={`min-h-[30px] min-w-[30px] rounded-lg flex items-center justify-center transition-colors ${toolBtnHover}`}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Reset floor plan zoom"
              title="Fit room to viewport"
              className={`min-h-[30px] px-2 rounded-lg font-mono text-[11px] font-semibold tabular-nums transition-colors ${toolBtnHover}`}
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.65, Number((z - 0.15).toFixed(2))))}
              aria-label="Zoom out floor plan"
              title="Zoom out"
              className={`min-h-[30px] min-w-[30px] rounded-lg flex items-center justify-center transition-colors ${toolBtnHover}`}
            >
              <Minus className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          {/* Compact vs Spacious Pole Distribution Toggle */}
          <div
            className={`inline-flex items-center p-0.5 rounded-xl border ${surfaceToolbarClass}`}
            role="group"
            aria-label="Pole spacing distribution mode"
            data-testid="floor-plan-distribution-toggle"
          >
            {(['compact', 'spacious'] as PoleDistributionMode[]).map((mode) => {
              const active = (config.poleDistribution ?? 'spacious') === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  data-testid={`fp-dist-${mode}`}
                  onClick={() => onChangeDistribution(mode)}
                  aria-pressed={active}
                  title={
                    mode === 'compact'
                      ? 'Compact: pack poles tightly at minimum clearance'
                      : 'Spacious: spread poles evenly with extra breathing space'
                  }
                  className={`min-h-[30px] px-2 sm:px-2.5 rounded-lg border text-[11px] font-semibold capitalize transition-colors whitespace-nowrap ${
                    active ? shapeBtnActive : `border-transparent ${toolBtnHover}`
                  }`}
                >
                  {mode}
                </button>
              );
            })}
          </div>

          <div
            className={`inline-flex items-center p-0.5 rounded-xl border ${surfaceToolbarClass}`}
            role="group"
            aria-label="Floor plan actions"
          >
            <button
              type="button"
              onClick={() => setUnit((u) => (u === 'm' ? 'ft' : 'm'))}
              data-testid="floor-plan-unit-toggle"
              title="Switch metric / imperial units"
              className={`min-h-[30px] px-2 sm:px-2.5 rounded-lg font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${toolBtnHover}`}
            >
              <span className="sm:hidden">{unit === 'm' ? 'm' : 'ft'}</span>
              <span className="hidden sm:inline">{unit === 'm' ? 'Metric (m)' : 'Imperial (ft)'}</span>
            </button>
            <button
              type="button"
              onClick={onCenterActivePole}
              title="Center active pole in room"
              className={`min-h-[30px] px-2 sm:px-2.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${toolBtnHover}`}
            >
              <Crosshair className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Center</span>
            </button>
            <button
              type="button"
              onClick={() => setZoom(1)}
              aria-label="Fit room view"
              title="Fit room"
              className={`hidden sm:flex min-h-[30px] min-w-[30px] rounded-lg items-center justify-center transition-colors ${toolBtnHover}`}
            >
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={onAddPole}
              aria-disabled={!canAddPole}
              data-testid="floor-plan-add-pole"
              title={
                canAddPole
                  ? 'Add another pole to active specification'
                  : `Room full — no open ${formatFloorPlanDim(config.clearanceRadiusM, unit)} clearance slot left`
              }
              className={`min-h-[30px] px-2 sm:px-2.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1 transition-colors whitespace-nowrap ${
                canAddPole ? toolBtnHover : 'opacity-50'
              }`}
            >
              <Plus className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{canAddPole ? '+1' : 'Full'}</span>
            </button>
          </div>
        </div>

        {/* Mobile Compact Shape Presets + Walls Count Row */}
        {!isReplicaMode && (
          <div
            className={`flex sm:hidden items-center gap-1 px-1.5 py-1 rounded-xl border max-w-full overflow-x-auto ${surfaceToolbarClass}`}
          >
            {ROOM_SHAPE_PRESETS.map((preset) => {
              const active =
                (config.roomShapePreset ?? 'rect-4') === preset.id &&
                currentWallCount === preset.walls;
              return (
                <button
                  key={`mob-${preset.id}`}
                  type="button"
                  onClick={() => onChangeRoomShape(preset.id, preset.walls)}
                  aria-pressed={active}
                  className={`px-2 py-0.5 rounded-lg border text-[10px] font-semibold whitespace-nowrap shrink-0 ${
                    active ? shapeBtnActive : `border-transparent ${toolBtnHover}`
                  }`}
                >
                  {preset.shortLabel}
                </button>
              );
            })}
            <input
              aria-label="Number of walls (4 to 10)"
              type="number"
              min={MIN_CUSTOM_WALLS}
              max={MAX_CUSTOM_WALLS}
              value={wallsDraft !== null ? wallsDraft : currentWallCount}
              onChange={(e) => {
                const txt = e.target.value;
                if (txt === '') {
                  setWallsDraft('');
                  return;
                }
                const raw = Math.round(Number(txt));
                if (!Number.isFinite(raw)) return;
                if (raw > MAX_CUSTOM_WALLS) {
                  setWallsDraft(null);
                  onChangeRoomShape('custom', MAX_CUSTOM_WALLS);
                  onNotify?.(`Maximum supported room shape is ${MAX_CUSTOM_WALLS} walls.`, 'warning');
                  return;
                }
                setWallsDraft(txt);
                if (raw >= MIN_CUSTOM_WALLS) {
                  onChangeRoomShape(raw === 4 ? 'rect-4' : 'custom', raw);
                }
              }}
              onBlur={() => {
                if (wallsDraft !== null) {
                  const raw = Math.round(Number(wallsDraft));
                  if (Number.isFinite(raw) && raw < MIN_CUSTOM_WALLS) {
                    onChangeRoomShape('rect-4', MIN_CUSTOM_WALLS);
                    onNotify?.(`Minimum room shape is ${MIN_CUSTOM_WALLS} walls.`, 'warning');
                  }
                  setWallsDraft(null);
                }
              }}
              className={`w-10 rounded-md border px-1 py-0.5 text-center font-mono text-[10px] font-bold shrink-0 outline-none ${
                isDark
                  ? 'bg-black/35 border-white/18 text-white'
                  : 'bg-white/90 border-stone-300 text-stone-900'
              }`}
            />
          </div>
        )}

        {/* Strict Clearance Violation Notice Pill */}
        {clearanceEval.hasViolation && (
          <div
            role="status"
            data-testid="floor-plan-clearance-warning"
            className={`rounded-xl border px-2.5 py-1 text-[10.5px] font-medium inline-flex items-center gap-1.5 shadow-md max-w-[min(360px,calc(100vw-24px))] ${
              isDark
                ? 'bg-rose-950/85 border-rose-500/55 text-rose-100'
                : 'bg-rose-50/95 border-rose-400/75 text-rose-900'
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-500" aria-hidden="true" />
            <span className="leading-snug">
              {clearanceEval.message ??
                `Minimum ${Math.round(clearanceEval.requiredRadiusM * 3.28084)} ft clearance required.`}
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
