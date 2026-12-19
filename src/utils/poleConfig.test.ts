import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeFloorClearance,
  BASE_MOUNTS,
  buildPolesFromSpecs,
  calculateHeightSolution,
  canFitAdditionalPole,
  clampPoleHeightCm,
  clampPolePosition,
  computeAssemblyOffsets,
  computeEffectiveVaultRad,
  computeFullRoomCamera,
  computeInRoomOrbitPosition,
  computeLocalCeilingHeightCm,
  computePoleDistributionSlots,
  computeVaultBayLayout,
  computeVaultedCeilingHeightAtX,
  createInitialPoles,
  createInitialSpecs,
  createNextPoleInstance,
  createNextSpec,
  DEFAULT_CONFIG,
  DEV_MIN_ROOM_SIZE_M,
  DEV_MIN_WALL_CLEARANCE_M,
  evaluateRoomPoleClearance,
  exportBOMToCSV,
  findAvailablePoleSlot,
  formatHeightMetricAndImperial,
  FT_TO_M,
  generateBOM,
  generateMultiPoleBOM,
  getClearanceRingRadiusM,
  getCushionHeightCm,
  getMinPoleSeparationM,
  getMinRoomSizeM,
  getWallClearanceMarginM,
  HOME_MAX_ROOM_SIZE_M,
  isDarkLighting,
  isHomeEnvironmentEligible,
  isPositionValidForNewPole,
  LIGHTING_PRESETS,
  MAX_CEILING_HEIGHT_CM,
  MAX_POLE_HEIGHT_CM,
  MAX_ROOM_SIZE_M,
  MIN_POLE_HEIGHT_CM,
  MIN_ROOM_SIZE_M,
  MIN_WALL_CLEARANCE_M,
  reconcilePolesForCeilingHeight,
  tryCreateNextPoleInstance,
} from './poleConfig.ts';
import type { BaseMountId, CeilingType, PoleFinishId } from '../types/pole.ts';

test('calculateHeightSolution solves valid extensions across 2.30m to 3.00m for tension mount', () => {
  for (let cm = 230; cm <= 300; cm += 10) {
    const sol = calculateHeightSolution(cm, 'tension', 'brass');
    assert.equal(
      sol.isValid,
      true,
      `Expected valid solution at ${cm}cm, got warning: ${sol.warning}`
    );
    assert.ok(
      sol.adjusterTravelMm <= 125,
      `Adjuster travel ${sol.adjusterTravelMm}mm exceeded 125mm at ${cm}cm`
    );
    assert.equal(sol.totalRigHeightMm, cm * 10);
  }
});

test('calculateHeightSolution enforces 4.34m (14\'3") max PX pole height and supports cushions', () => {
  assert.equal(MAX_POLE_HEIGHT_CM, 434);
  assert.equal(MAX_CEILING_HEIGHT_CM, 434);

  const tooLow = calculateHeightSolution(120, 'tension', 'stainless');
  assert.equal(tooLow.isValid, false);
  assert.ok(tooLow.warning && tooLow.warning.length > 0);

  // Explicit pole height above 4.34m flags warning
  const poleTooHigh = calculateHeightSolution(434, 'tension', 'powder', 460);
  assert.equal(poleTooHigh.isValid, false);
  assert.ok(poleTooHigh.warning && poleTooHigh.warning.includes('4.34m'));

  // Room ceiling at 4.34m fits full X-POLE PX Build-a-Pole (CX1600) cleanly
  const tallRoom = calculateHeightSolution(434, 'tension', 'chrome', undefined, 'top');
  assert.equal(tallRoom.isValid, true);
  assert.equal(tallRoom.poleHeightCm, MAX_POLE_HEIGHT_CM);
  assert.equal(tallRoom.cushionHeightCm, 0);
  assert.equal(tallRoom.totalRigHeightMm, 4340);
});

test('global ceilingType (flat/vaulted) prices all 5 official X-POLE finishes from JSON catalog', () => {
  assert.deepEqual(Object.keys(BASE_MOUNTS).sort(), [
    'permanent-ceiling',
    'tension',
  ]);

  const finishes: PoleFinishId[] = ['chrome', 'stainless', 'powder', 'silicone', 'brass'];
  const mounts: BaseMountId[] = ['tension', 'permanent-ceiling'];
  const ceilings: CeilingType[] = ['flat', 'vaulted'];

  for (const finish of finishes) {
    for (const mount of mounts) {
      for (const ceilingType of ceilings) {
        const bom = generateBOM({
          ...DEFAULT_CONFIG,
          finish,
          mount,
          ceilingType,
          ceilingHeightCm: 274,
          poleHeightCm: 274,
        });
        assert.ok(bom.totalPriceUsd >= 749, `Unexpected low BOM price for ${finish}/${mount}/${ceilingType}`);
        assert.ok(bom.totalWeightKg > 8, `Unexpected low BOM weight for ${finish}/${mount}/${ceilingType}`);
        assert.ok(bom.items.length >= 5);
      }
    }
  }
});

test('computeLocalCeilingHeightCm tracks sloped vaulted ceiling across multi-pole x offsets', () => {
  assert.equal(computeLocalCeilingHeightCm(300, 5.4, 'flat', 22, -1.5), 300);
  assert.equal(computeLocalCeilingHeightCm(300, 5.4, 'flat', 22, 1.5), 300);

  const center = computeLocalCeilingHeightCm(320, 5.4, 'vaulted', 20, 0);
  const left = computeLocalCeilingHeightCm(320, 5.4, 'vaulted', 20, -1.5);
  const right = computeLocalCeilingHeightCm(320, 5.4, 'vaulted', 20, 1.5);
  assert.equal(center, 320);
  assert.ok(left < center - 20, `Expected left eave (${left}cm) lower than center (${center}cm)`);
  assert.ok(right > center + 20, `Expected right ridge (${right}cm) higher than center (${center}cm)`);
  assert.ok(computeEffectiveVaultRad(3.2, 5.4, 'vaulted', 20) > 0.2);
  assert.equal(computeEffectiveVaultRad(3.2, 5.4, 'flat', 20), 0);
});

test('analyzeFloorClearance detects optimal, tight, restricted, and dev bypass modes with 6ft default', () => {
  assert.equal(DEFAULT_CONFIG.mount, 'permanent-ceiling');
  assert.ok(Math.abs(DEFAULT_CONFIG.clearanceRadiusM - MIN_WALL_CLEARANCE_M) < 1e-4);

  const opt = analyzeFloorClearance(5.0, 5.0, 'permanent-ceiling', true, MIN_WALL_CLEARANCE_M);
  assert.equal(opt.status, 'optimal');
  assert.equal(opt.minClearRadiusM, MIN_WALL_CLEARANCE_M);

  const tight = analyzeFloorClearance(4.0, 4.0, 'permanent-ceiling', true, 1.83);
  assert.equal(tight.status, 'caution');

  const restricted = analyzeFloorClearance(3.2, 3.2, 'permanent-ceiling', true, 1.83);
  assert.equal(restricted.status, 'restricted');

  // Dev Test (No Clearance) disables minimum radius check
  const devCompact = analyzeFloorClearance(1.8, 1.8, 'permanent-ceiling', false);
  assert.equal(devCompact.status, 'optimal');
  assert.equal(devCompact.minClearRadiusM, DEV_MIN_WALL_CLEARANCE_M);
  assert.equal(devCompact.label, 'Dev Test (No Clearance)');
});

test('lighting presets expose 5 studio & fitness presets with accurate dark/light flags', () => {
  const labels = LIGHTING_PRESETS.map((p) => p.label);
  assert.deepEqual(labels, [
    'Studio Daylight',
    'Mood/Night Neon',
    'Professional Spotlight',
    'Sunset Flow',
    'Cyber Pulse',
  ]);
  assert.equal(isDarkLighting('studio-daylight'), false);
  assert.equal(isDarkLighting('mood-neon'), true);
  assert.equal(isDarkLighting('pro-spotlight'), true);
  assert.equal(isDarkLighting('sunset-flow'), true);
  assert.equal(isDarkLighting('cyber-pulse'), true);
});

test('clampPolePosition enforces 6ft/7ft/8ft clearance diameter (3ft/3.5ft/4ft ring radius) from walls, poles, and objects', () => {
  assert.equal(getMinRoomSizeM(true), MIN_ROOM_SIZE_M);
  assert.equal(getMinRoomSizeM(false), DEV_MIN_ROOM_SIZE_M);
  assert.equal(getWallClearanceMarginM('permanent-ceiling', true, 1.83), getClearanceRingRadiusM(1.83));
  assert.equal(getWallClearanceMarginM('permanent-ceiling', true, 2.13), getClearanceRingRadiusM(2.13));
  assert.equal(getWallClearanceMarginM('permanent-ceiling', true, 2.44), getClearanceRingRadiusM(2.44));
  assert.equal(getWallClearanceMarginM('permanent-ceiling', false, 1.83), 0.2);

  // 6 ft diameter (3 ft = 0.915m ring radius) wall clearance in 6.0m x 6.0m room
  const clamped6 = clampPolePosition(4.0, -4.0, 6.0, 6.0, 'permanent-ceiling', [], true, 1.83);
  assert.equal(clamped6.hitWallBoundary, true);
  assert.ok(Math.abs(clamped6.x) <= 6.0 / 2 - getClearanceRingRadiusM(1.83) + 1e-3);
  assert.ok(Math.abs(clamped6.z) <= 6.0 / 2 - getClearanceRingRadiusM(1.83) + 1e-3);

  // 8 ft diameter (4 ft = 1.22m ring radius) wall clearance in 6.0m x 6.0m room
  const clamped8 = clampPolePosition(4.0, -4.0, 6.0, 6.0, 'permanent-ceiling', [], true, 2.44);
  assert.equal(clamped8.hitWallBoundary, true);
  assert.ok(Math.abs(clamped8.x) <= 6.0 / 2 - getClearanceRingRadiusM(2.44) + 1e-3);
  assert.ok(Math.abs(clamped8.z) <= 6.0 / 2 - getClearanceRingRadiusM(2.44) + 1e-3);

  // Dev Test (No Clearance) removes clearance in a compact 2.0m room
  const clampedOff = clampPolePosition(0.75, -0.75, 2.0, 2.0, 'permanent-ceiling', [], false, 1.83);
  assert.equal(clampedOff.hitWallBoundary, false);
  assert.equal(clampedOff.x, 0.75);
  assert.equal(clampedOff.z, -0.75);

  // 6 ft (1.83m) inter-pole center-to-center separation
  const sibling = [{ x: -1.0, z: 0 }];
  const tooClose = clampPolePosition(-0.5, 0, 7.0, 7.0, 'permanent-ceiling', sibling, true, 1.83);
  assert.equal(tooClose.hitPoleBoundary, true);
  assert.ok(
    Math.hypot(tooClose.x - sibling[0].x, tooClose.z - sibling[0].z) >=
      getMinPoleSeparationM('permanent-ceiling', 'permanent-ceiling', true, 1.83) - 0.01
  );

  // Ring radius (0.915m) clearance from a room object (e.g. sofa at left edge)
  const sofa = [{ x: -2.0, z: 0, widthM: 1.0, depthM: 2.0 }];
  assert.equal(
    isPositionValidForNewPole(-0.8, 0, [], 8.0, 8.0, 'permanent-ceiling', true, 1.83, sofa),
    false,
    '(-0.8,0) is only 0.7m from sofa right edge (-1.5), violating 3ft (0.915m) ring clearance'
  );
  assert.equal(
    isPositionValidForNewPole(0.0, 0, [], 8.0, 8.0, 'permanent-ceiling', true, 1.83, sofa),
    true,
    '(0,0) is 1.5m from sofa right edge (-1.5), satisfying 3ft (0.915m) ring clearance'
  );
  // Dev Test ignores obstacle clearance
  assert.equal(
    isPositionValidForNewPole(-0.8, 0, [], 8.0, 8.0, 'permanent-ceiling', false, 1.83, sofa),
    true
  );
});

test('computeFullRoomCamera scales distance with room dimensions and stays below ceiling height', () => {
  const compact = computeFullRoomCamera(3.0, 3.0, 274, false, false);
  const standard = computeFullRoomCamera(5.4, 5.2, 274, false, false);
  const large = computeFullRoomCamera(7.0, 7.0, 320, false, true);

  const distCompact = Math.hypot(compact.pos[0], compact.pos[2]);
  const distStandard = Math.hypot(standard.pos[0], standard.pos[2]);
  const distLarge = Math.hypot(large.pos[0], large.pos[2]);

  assert.ok(distStandard > distCompact, 'Standard room should frame farther back than compact room');
  assert.ok(distLarge > distStandard, 'Large room should frame farther back than standard room');
  assert.ok(standard.pos[1] < 2.74 - 0.5, 'Camera Y must stay below ceiling soffit so interior stays unobstructed');
  assert.ok(distStandard >= 6.8, 'Full view should pull back far enough to display whole studio model');
});

test('computeInRoomOrbitPosition stays strictly inside room walls across all 360 degrees', () => {
  const cases = [
    { w: 5.4, d: 5.2, h: 2.74, px: 0, pz: 0, vaulted: false },
    { w: 5.4, d: 5.2, h: 2.74, px: -1.1, pz: -1.0, vaulted: true },
    { w: 2.0, d: 2.0, h: 2.5, px: 0.4, pz: -0.4, vaulted: false },
  ];

  for (const c of cases) {
    for (let deg = 0; deg < 360; deg += 5) {
      const rad = (deg * Math.PI) / 180;
      const res = computeInRoomOrbitPosition(
        rad,
        c.px,
        c.pz,
        c.w,
        c.d,
        c.h,
        deg * 0.1,
        2.25,
        c.vaulted,
        22
      );
      // Must NEVER pass behind solid back wall (-d/2) or solid left wall (-w/2)
      assert.ok(
        res.x > -c.w / 2 + 0.15,
        `Orbit clipped left wall at ${deg}deg (x=${res.x}, wall=${-c.w / 2})`
      );
      assert.ok(
        res.z > -c.d / 2 + 0.15,
        `Orbit clipped back wall at ${deg}deg (z=${res.z}, wall=${-c.d / 2})`
      );
      assert.ok(res.x < c.w / 2, `Orbit exceeded right room edge at ${deg}deg (x=${res.x})`);
      assert.ok(res.z < c.d / 2, `Orbit exceeded front room edge at ${deg}deg (z=${res.z})`);
      assert.ok(res.y >= 0.4 && res.y < c.h - 0.25, `Orbit Y out of bounds at ${deg}deg (y=${res.y})`);
    }
  }
});

test('multi-pole creation and BOM aggregation sum multiple different poles cleanly', () => {
  const p1 = createInitialPoles();
  const p2 = createNextPoleInstance(p1, 7.6, 7.6, true, 274, 1.83);
  assert.notEqual(p2.finish, p1[0].finish);
  assert.ok(Math.hypot(p2.x - p1[0].x, p2.z - p1[0].z) >= 1.82);

  const singleBom = generateMultiPoleBOM(p1, DEFAULT_CONFIG);
  const dualBom = generateMultiPoleBOM([...p1, p2], DEFAULT_CONFIG);
  assert.ok(dualBom.totalPriceUsd > singleBom.totalPriceUsd + 400);
  assert.ok(dualBom.totalWeightKg > singleBom.totalWeightKg + 6);
});

test('two poles maintain independent heights, widths, finishes, and separate top/below cushions under shared 2.50m ceiling', () => {
  const ceilingCm = 250;
  const p1 = {
    ...createInitialPoles()[0],
    finish: 'brass' as PoleFinishId,
    diameterMm: 45 as const,
    heightCm: 200,
    cushionPlacement: 'below' as const,
  };
  const p2 = {
    ...createNextPoleInstance([p1], 5.4, 5.2, true, ceilingCm),
    finish: 'stainless' as PoleFinishId,
    diameterMm: 40 as const,
    heightCm: 230,
    cushionPlacement: 'top' as const,
  };

  assert.equal(getCushionHeightCm(ceilingCm, p1.heightCm), 50);
  assert.equal(getCushionHeightCm(ceilingCm, p2.heightCm), 20);
  assert.equal(clampPoleHeightCm(260, ceilingCm), 250);
  assert.equal(clampPoleHeightCm(100, ceilingCm), MIN_POLE_HEIGHT_CM);

  const bom = generateMultiPoleBOM([p1, p2], { ...DEFAULT_CONFIG, ceilingHeightCm: ceilingCm });
  const skus = bom.items.map((i) => i.sku);
  assert.ok(skus.includes('CSH-BLW-50'), 'Expected 0.50m below cushion SKU for Pole 1');
  assert.ok(skus.includes('CSH-TOP-20'), 'Expected 0.20m top cushion SKU for Pole 2');

  // Reconciling ceiling height up to 3.00m preserves both poles' custom heights
  const raised = reconcilePolesForCeilingHeight([p1, p2], 250, 300);
  assert.equal(raised[0].heightCm, 200);
  assert.equal(raised[1].heightCm, 230);

  // Lowering ceiling to 2.15m preserves P1 (2.00m) and safely clamps P2 down to 2.15m
  const lowered = reconcilePolesForCeilingHeight([p1, p2], 250, 215);
  assert.equal(lowered[0].heightCm, 200);
  assert.equal(lowered[1].heightCm, 215);

  // Flush pole grows smoothly when ceiling rises to 4.34m (14'3")
  const flushPole = [{ ...p1, heightCm: 274 }];
  const tallReconciled = reconcilePolesForCeilingHeight(flushPole, 274, 434);
  assert.equal(tallReconciled[0].heightCm, MAX_POLE_HEIGHT_CM);
  assert.equal(getCushionHeightCm(434, tallReconciled[0].heightCm), 0);
});

test('computeAssemblyOffsets seats all parts to zero when assembled and expands when exploded', () => {
  const assembled = computeAssemblyOffsets(1.0, 0.0, 0);
  assert.equal(assembled.basePlateY, 0);
  assert.equal(assembled.lowerTubeY, 0);
  assert.equal(assembled.xJointY, 0);
  assert.equal(assembled.topMountY, 0);

  const exploded = computeAssemblyOffsets(1.0, 0.8, 1.5);
  assert.ok(exploded.xJointY > 0.25);
  assert.ok(exploded.topMountY > 0.65);
  assert.ok(exploded.lockPinOffset > 0.03);
});

test('formatHeightMetricAndImperial and exportBOMToCSV output expected structure', () => {
  assert.equal(DEFAULT_CONFIG.ceilingHeightCm, 305);
  assert.equal(DEFAULT_CONFIG.lighting, 'mood-neon');

  const formatted = formatHeightMetricAndImperial(305);
  assert.ok(formatted.includes('3.05m'));
  assert.ok(formatted.includes('10′'));

  const bom = generateBOM(DEFAULT_CONFIG);
  const csv = exportBOMToCSV(bom, DEFAULT_CONFIG);
  assert.ok(csv.includes('SKU,Component,Material,Qty'));
  assert.ok(csv.includes('XP-400-CHR-45'));
});

test('cushion automatically bridges difference whenever pole height is below ceiling', () => {
  // 2.19m pole under 2.74m ceiling -> automatic 55cm cushion
  const sol274 = calculateHeightSolution(274, 'tension', 'powder', 219, 'top');
  assert.equal(sol274.poleHeightCm, 219);
  assert.equal(sol274.cushionHeightCm, 55);
  assert.equal(getCushionHeightCm(274, 219), 55);

  const bom274 = generateBOM({
    ...DEFAULT_CONFIG,
    ceilingHeightCm: 274,
    poleHeightCm: 219,
    cushionPlacement: 'top',
  });
  assert.equal(
    bom274.items.some((i) => i.sku === 'CSH-TOP-55'),
    true,
    'Expected CSH-TOP-55 cushion SKU for 2.19m pole in 2.74m ceiling'
  );

  // 3.00m ceiling with 2.45m pole -> automatic 55cm cushion (Top or Below)
  const sol300Short = calculateHeightSolution(300, 'tension', 'brass', 245, 'below');
  assert.equal(sol300Short.poleHeightCm, 245);
  assert.equal(sol300Short.cushionHeightCm, 55);

  // 3.00m ceiling with 3.00m pole -> flush 0cm cushion
  const sol300Flush = calculateHeightSolution(300, 'tension', 'chrome', 300, 'top');
  assert.equal(sol300Flush.poleHeightCm, 300);
  assert.equal(sol300Flush.cushionHeightCm, 0);
});

test('space-aware pole placement fits multiple poles in large rooms while strictly enforcing 6ft/7ft/8ft clearance', () => {
  // Large 9.5m x 9.5m room should easily fit >= 7 poles with 6 ft (1.83m) clearance
  const largePoles = createInitialPoles();
  const ringR = getClearanceRingRadiusM(1.83);
  while (largePoles.length < 7) {
    const next = tryCreateNextPoleInstance(
      largePoles,
      9.5,
      9.5,
      true,
      274,
      'permanent-ceiling',
      undefined,
      1.83
    );
    assert.ok(next, `Expected slot for pole #${largePoles.length + 1} in 9.5m × 9.5m room`);
    // Verify 3 ft (0.915m) ring wall clearance
    assert.ok(Math.abs(next.x) <= 9.5 / 2 - ringR + 1e-3);
    assert.ok(Math.abs(next.z) <= 9.5 / 2 - ringR + 1e-3);
    // Verify 6 ft (1.83m) separation from every existing pole
    for (const existing of largePoles) {
      assert.ok(
        Math.hypot(next.x - existing.x, next.z - existing.z) >=
          getMinPoleSeparationM('permanent-ceiling', 'permanent-ceiling', true, 1.83) - 0.01
      );
    }
    largePoles.push(next);
  }
  assert.equal(largePoles.length, 7);

  // Compact 3.4m x 3.4m room with 6ft (1.83m) clearance can hold only 1 pole
  const smallRoomPoles = createInitialPoles();
  assert.equal(canFitAdditionalPole(smallRoomPoles, 3.4, 3.4, 'permanent-ceiling', true, 1.83), false);
  assert.equal(findAvailablePoleSlot(smallRoomPoles, 3.4, 3.4, 'permanent-ceiling', true, undefined, 1.83), null);

  // Right-click preferred spot validation respects 3ft (0.915m) ring wall margin
  assert.equal(
    isPositionValidForNewPole(2.1, 2.1, createInitialPoles(), 8.0, 8.0, 'permanent-ceiling', true, 1.83),
    true
  );
  assert.equal(
    isPositionValidForNewPole(3.4, 0, createInitialPoles(), 8.0, 8.0, 'permanent-ceiling', true, 1.83),
    false,
    '3.4m from center in 8.0m room leaves only 0.6m wall clearance (< 0.915m ring radius)'
  );
});

test('evaluateRoomPoleClearance flags insufficient clearance for red-ring display and supports 100ft (30.48m) studios', () => {
  assert.equal(DEFAULT_CONFIG.environment, 'studio');
  assert.equal(MAX_ROOM_SIZE_M, 30.48);

  const ok = evaluateRoomPoleClearance([{ id: 'p1', x: 0, z: 0 }], 5.4, 5.2, 1.83);
  assert.equal(ok.hasViolation, false);
  assert.equal(ok.violatedPoleIds.length, 0);
  assert.equal(ok.message, null);

  // Room smaller than 3.66m (12 ft) flags violation while keeping pole visible
  const compact = evaluateRoomPoleClearance([{ id: 'p1', x: 0, z: 0 }], 3.0, 3.0, 1.83);
  assert.equal(compact.hasViolation, true);
  assert.deepEqual(compact.violatedPoleIds, ['p1']);
  assert.ok(compact.message && compact.message.includes('6 ft'));

  // Two poles closer than 1.83m trigger pole spacing violation
  const closePoles = evaluateRoomPoleClearance(
    [
      { id: 'p1', x: 0, z: 0 },
      { id: 'p2', x: 1.2, z: 0 },
    ],
    8.0,
    8.0,
    1.83
  );
  assert.equal(closePoles.hasViolation, true);
  assert.deepEqual(closePoles.violatedPoleIds, ['p1', 'p2']);
});

test('isHomeEnvironmentEligible allows standard 4-wall rooms up to 25 ft and restricts larger or multi-wall rooms to Studio', () => {
  assert.equal(HOME_MAX_ROOM_SIZE_M, 7.62);
  assert.equal(isHomeEnvironmentEligible(5.4, 5.2, 4, undefined), true);
  assert.equal(isHomeEnvironmentEligible(7.62, 7.62, 4, undefined), true);
  assert.equal(isHomeEnvironmentEligible(7.8, 5.2, 4, undefined), false);
  assert.equal(isHomeEnvironmentEligible(30.48, 30.48, 4, undefined), false);
  assert.equal(isHomeEnvironmentEligible(5.4, 5.2, 6, undefined), false);
  assert.equal(
    isHomeEnvironmentEligible(5.4, 5.2, 4, [
      { x: -3.2, z: -2.6 },
      { x: 2.7, z: -2.6 },
      { x: 2.7, z: 2.6 },
      { x: -2.2, z: 2.6 },
    ]),
    false
  );
});

test('multi-bay vaulted ceiling preserves genuine roof pitch even at 100ft (30.48m) studio span', () => {
  const stdBay = computeVaultBayLayout(5.4, 'vaulted');
  assert.equal(stdBay.bayCount, 1);

  const largeBay = computeVaultBayLayout(30.48, 'vaulted');
  assert.equal(largeBay.bayCount, 7);
  assert.ok(largeBay.bayWidthM > 4.0 && largeBay.bayWidthM < 5.0);

  const rad100 = computeEffectiveVaultRad(3.2, 30.48, 'vaulted', 22);
  assert.ok(rad100 > 0.32, `Expected full vault angle at 100ft (>0.32 rad), got ${rad100}`);

  // Center x = 0 always lands at exact nominal ceiling height H
  const hCenter = computeVaultedCeilingHeightAtX(3.2, 30.48, 'vaulted', 22, 0);
  assert.ok(Math.abs(hCenter - 3.2) < 1e-4);

  // Off-center poles across all 7 bays always stay above safe floor minimum
  for (let x = -14; x <= 14; x += 2) {
    const hAtX = computeVaultedCeilingHeightAtX(3.2, 30.48, 'vaulted', 22, x);
    assert.ok(hAtX >= 2.0 && hAtX <= 4.35, `Vault height out of range at x=${x}: ${hAtX}`);
  }
});

test('Compact vs Spacious distribution modes and multi-specification S1/S2 layout behave accurately in 30ft x 30ft studio', () => {
  const room30 = 30 * FT_TO_M; // 9.144 m
  const sixFt = 6 * FT_TO_M;   // 1.8288 m

  const compactSlots = computePoleDistributionSlots(16, room30, room30, sixFt, 'compact');
  const spaciousSlots = computePoleDistributionSlots(16, room30, room30, sixFt, 'spacious');
  assert.equal(compactSlots.length, 16);
  assert.equal(spaciousSlots.length, 16);

  // Measure horizontal span across columns: spacious must spread wider than compact
  const compactXs = [...new Set(compactSlots.map((s) => Number(s.x.toFixed(3))))].sort((a, b) => a - b);
  const spaciousXs = [...new Set(spaciousSlots.map((s) => Number(s.x.toFixed(3))))].sort((a, b) => a - b);
  assert.equal(compactXs.length, 4);
  assert.equal(spaciousXs.length, 4);
  const compactStep = compactXs[1] - compactXs[0];
  const spaciousStep = spaciousXs[1] - spaciousXs[0];
  assert.ok(Math.abs(compactStep - sixFt) < 0.02, `Compact pitch should equal 6ft (1.8288m), got ${compactStep}`);
  assert.ok(spaciousStep > compactStep + 0.25, `Spacious pitch (${spaciousStep}m) should have clear breathing gaps over compact (${compactStep}m)`);

  // Multi-spec S1 (x8) + S2 (x8) = 16 distinct colored poles S1-1..S1-8, S2-1..S2-8
  const s1 = { ...createInitialSpecs(305)[0], qty: 8 };
  const s2 = { ...createNextSpec([s1], 305), qty: 8 };
  const poles = buildPolesFromSpecs([s1, s2], room30, room30, sixFt, 'spacious');
  assert.equal(poles.length, 16);
  assert.equal(poles[0].displayCode, 'S1-1');
  assert.equal(poles[7].displayCode, 'S1-8');
  assert.equal(poles[8].displayCode, 'S2-1');
  assert.equal(poles[15].displayCode, 'S2-8');
  assert.notEqual(poles[0].specColorHex, poles[8].specColorHex);

  // Zero clearance violations for all 16 poles in 30ft x 30ft
  const eval30 = evaluateRoomPoleClearance(poles, room30, room30, sixFt);
  assert.equal(eval30.hasViolation, false);
});



