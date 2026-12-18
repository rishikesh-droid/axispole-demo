import type {
  AssemblyPartOffsets,
  AssemblyStepSpec,
  BaseMountId,
  BaseMountSpec,
  BOMLineItem,
  BOMSummary,
  CeilingType,
  ClearanceAnalysis,
  CushionPlacement,
  ExtensionPiece,
  HardwarePartId,
  HardwarePartSpec,
  HeightSolution,
  LightingPreset,
  PoleClampResult,
  PoleDiameterMm,
  PoleDistributionMode,
  PoleFinishId,
  PoleFinishSpec,
  PoleInstance,
  PoleRigConfig,
  PoleSpec,
} from '../types/pole';

import {
  getXPoleFinishLabel,
  resolveXPoleConfiguration,
} from '../data/xpoleCatalog';

import type { RoomPoint2D } from '../types/pole';
import {
  clampPointInsidePolygon,
  computePolygonBounds,
  distanceToPolygonEdges,
  findDeepestInteriorPoint,
  isDefaultRectangularRoom,
  isPointInsidePolygon,
  signedDistanceInsidePolygon,
} from './roomPolygon';

/** Exact imperial-to-metric factor (1 ft = 0.3048 m) */
export const FT_TO_M = 0.3048;
export const MIN_ROOM_SIZE_M = 3.0;
export const DEV_MIN_ROOM_SIZE_M = 1.5;
/** Maximum studio room size: 100 ft × 100 ft (30.48 m × 30.48 m) */
export const MAX_ROOM_SIZE_M = 30.48;
/** Maximum room dimension eligible for Home residential view: 25 ft (7.62 m) */
export const HOME_MAX_ROOM_SIZE_M = 7.62;
/** Official X-POLE minimum clearance zone diameter & center-to-center spacing: 6 ft (1.8288 m) */
export const MIN_WALL_CLEARANCE_M = 6 * FT_TO_M; // 1.8288 m
/** Physical flange margin for interior clamping when a room is smaller than X-POLE min clearance */
export const DEV_MIN_WALL_CLEARANCE_M = 0.2;
export const MAX_POLES_IN_STUDIO = 100;
export const MAX_SPECS_IN_STUDIO = 6;

/** Distinct high-contrast ring highlight colors for Specifications S1..S6 */
export const SPEC_COLOR_PALETTE: string[] = [
  '#6d28d9', // S1: X-POLE Violet
  '#059669', // S2: Emerald
  '#d97706', // S3: Amber
  '#0284c7', // S4: Sky Blue
  '#e11d48', // S5: Rose
  '#0d9488', // S6: Teal
];

/**
 * Official X-POLE visual clearance ring radius = clearance / 2.
 * For 6 ft (1.8288 m) clearance, the circle radius is 3 ft (0.9144 m) and diameter is 6 ft (1.8288 m).
 */
export function getClearanceRingRadiusM(clearanceM = MIN_WALL_CLEARANCE_M): number {
  return Math.max(0.25, clearanceM * 0.5);
}

/**
 * Returns true when the room is a residential-scale 4-wall room (<= 25 ft × 25 ft)
 * eligible for the Home backdrop preset. Larger studios and multi-wall (>4) layouts
 * automatically use the commercial Studio backdrop.
 */
export function isHomeEnvironmentEligible(
  roomWidthM: number,
  roomDepthM: number,
  roomWallCount = 4,
  roomPolygon?: RoomPoint2D[]
): boolean {
  if (roomWallCount > 4) return false;
  if (roomWidthM > HOME_MAX_ROOM_SIZE_M + 0.01 || roomDepthM > HOME_MAX_ROOM_SIZE_M + 0.01) {
    return false;
  }
  return isDefaultRectangularRoom(roomWidthM, roomDepthM, roomPolygon);
}

export interface ClearanceObstacle {
  x: number;
  z: number;
  widthM: number;
  depthM: number;
}

/** Official X-POLE room ceiling height bounds (7'0" / 213cm – 14'3" / 434cm) */
export const MIN_CEILING_HEIGHT_CM = 213;
export const MAX_CEILING_HEIGHT_CM = 434;

/** Individual pole height bounds (1.50m min, 4.34m / 14'3" max PX Build-a-Pole height) */
export const MIN_POLE_HEIGHT_CM = 150;
export const MAX_POLE_HEIGHT_CM = 434;

export const LIGHTING_PRESETS: {
  id: LightingPreset;
  label: string;
  shortLabel: string;
  mobileLabel: string;
  isDarkTheme: boolean;
}[] = [
  {
    id: 'studio-daylight',
    label: 'Studio Daylight',
    shortLabel: 'Daylight',
    mobileLabel: 'Day',
    isDarkTheme: false,
  },
  {
    id: 'mood-neon',
    label: 'Mood/Night Neon',
    shortLabel: 'Neon',
    mobileLabel: 'Neon',
    isDarkTheme: true,
  },
  {
    id: 'pro-spotlight',
    label: 'Professional Spotlight',
    shortLabel: 'Spotlight',
    mobileLabel: 'Spot',
    isDarkTheme: true,
  },
  {
    id: 'sunset-flow',
    label: 'Sunset Flow',
    shortLabel: 'Sunset',
    mobileLabel: 'Sunset',
    isDarkTheme: true,
  },
  {
    id: 'cyber-pulse',
    label: 'Cyber Pulse',
    shortLabel: 'Pulse',
    mobileLabel: 'Pulse',
    isDarkTheme: true,
  },
];

export const POLE_FINISHES: Record<PoleFinishId, PoleFinishSpec> = {
  chrome: {
    id: 'chrome',
    name: 'Chrome',
    shortName: 'Chrome',
    alloy: '4130 Structural Steel + Mirror Electroplated Chrome',
    swatchHex: '#e6edf5',
    accentHex: '#94a3b8',
    basePriceUsd: 749.95,
    gripLevel: 'Industry Standard Grip',
    wallThicknessMm: 2.0,
    weightPerMeterKg: 2.18,
    hypoallergenic: false,
    pbr: {
      color: 0xf4f7fb,
      metalness: 1.0,
      roughness: 0.04,
      clearcoat: 0.35,
      clearcoatRoughness: 0.06,
      anisotropy: 0.35,
      sheen: 0.0,
    },
    summary:
      'High-gloss electroplated chrome steel offering smooth spin glide and universal studio compatibility.',
    cleaningAgent: '70% Isopropyl Alcohol (IPA) with lint-free microfiber',
    cleaningNotes: [
      'Wipe down with 70% IPA after sessions to clear skin oils and grip aids.',
      'Buff dry with a clean microfiber cloth to maintain mirror reflectivity.',
    ],
    avoidList: [
      'Abrasive pads or scouring powders (scratches chrome plating)',
      'Rings or metal buckles during practice',
    ],
  },
  stainless: {
    id: 'stainless',
    name: 'Stainless Steel',
    shortName: 'Stainless',
    alloy: 'AISI 316L Surgical-Grade Austenitic Steel',
    swatchHex: '#cfd6de',
    accentHex: '#64748b',
    basePriceUsd: 859.95,
    gripLevel: 'Hypoallergenic Neutral',
    wallThicknessMm: 2.0,
    weightPerMeterKg: 2.15,
    hypoallergenic: true,
    pbr: {
      color: 0xdce2e9,
      metalness: 0.96,
      roughness: 0.12,
      clearcoat: 0.22,
      clearcoatRoughness: 0.12,
      anisotropy: 0.45,
      sheen: 0.0,
    },
    summary:
      'Nickel-safe surgical 316L competition steel that will never flake, chip, or corrode.',
    cleaningAgent: '70%–91% Isopropyl Alcohol (IPA) with lint-free microfiber',
    cleaningNotes: [
      'Spray 70% IPA onto a clean microfiber cloth—never directly into the bearing hub.',
      'Sanitizes cleanly between studio users without altering surface roughness.',
    ],
    avoidList: [
      'Silicone-based furniture polishes (creates hazardous slippery film)',
      'Chloride-heavy disinfectants',
    ],
  },
  powder: {
    id: 'powder',
    name: 'Powder Coated Black/White',
    shortName: 'Powder Coated',
    alloy: '4130 Chromoly Core + 120µm Baked Polyester Coat',
    swatchHex: '#23262b',
    accentHex: '#0f172a',
    basePriceUsd: 749.95,
    gripLevel: 'High Tactile Traction',
    wallThicknessMm: 2.2,
    weightPerMeterKg: 2.32,
    hypoallergenic: true,
    pbr: {
      color: 0x1c1f24,
      metalness: 0.14,
      roughness: 0.42,
      clearcoat: 0.3,
      clearcoatRoughness: 0.45,
      anisotropy: 0.0,
      sheen: 0.05,
    },
    summary:
      'Electrostatic thermoset matte-satin coating in Black or White for confident grip in cool studios.',
    cleaningAgent: 'Mild pH-neutral dish soap solution or diluted 50% IPA',
    cleaningNotes: [
      'Clean with warm water and two drops of mild pH-neutral dish soap on a damp microfiber towel.',
      'Buff dry to preserve smooth satin traction.',
    ],
    avoidList: [
      'Acetone, MEK, or paint thinners (softens polyester finish)',
      'Sharp jewelry or zippers against the coated surface',
    ],
  },
  silicone: {
    id: 'silicone',
    name: 'Silicone Black',
    shortName: 'Silicone',
    alloy: '4130 Steel Core + Vulcanized Black Silicone Sleeve',
    swatchHex: '#1f1f24',
    accentHex: '#3f3f46',
    basePriceUsd: 853.95,
    gripLevel: 'Maximum Clothed Grip',
    wallThicknessMm: 5.0,
    weightPerMeterKg: 2.68,
    hypoallergenic: true,
    pbr: {
      color: 0x1d1d21,
      metalness: 0.02,
      roughness: 0.86,
      clearcoat: 0.0,
      clearcoatRoughness: 0.9,
      anisotropy: 0.0,
      sheen: 0.45,
    },
    summary:
      'Bonded black silicone wrap engineered for maximum grip even in full studio clothing.',
    cleaningAgent: 'Warm distilled water + mild castile soap (alcohol-free)',
    cleaningNotes: [
      'Wipe with warm water and gentle soap to remove lint.',
      'Air dry completely before storing.',
    ],
    avoidList: [
      'High-percentage alcohol or solvents (dries elastomer)',
      'Oil-based lotions or sharp buckles',
    ],
  },
  brass: {
    id: 'brass',
    name: 'Brass',
    shortName: 'Brass',
    alloy: 'Solid Architectural Brass Tubing (Cu-Zn)',
    swatchHex: '#c89d46',
    accentHex: '#9a7122',
    basePriceUsd: 983.95,
    gripLevel: 'High Warm-Climate Grip',
    wallThicknessMm: 2.5,
    weightPerMeterKg: 2.85,
    hypoallergenic: true,
    pbr: {
      color: 0xd9af54,
      metalness: 0.94,
      roughness: 0.16,
      clearcoat: 0.18,
      clearcoatRoughness: 0.2,
      anisotropy: 0.72,
      sheen: 0.0,
    },
    summary:
      'Solid seamless brass prized for superior dry-skin grip and rapid thermal warming.',
    cleaningAgent: 'Warm diluted vinegar mist or non-abrasive brass polish',
    cleaningNotes: [
      'Wipe after every session with a dry microfiber cloth to slow oxidation.',
      'Deep-clean weekly with diluted vinegar mist and buff dry.',
    ],
    avoidList: [
      'Chlorine bleach or acidic bathroom cleaners',
      'Steel wool or abrasive scouring pads',
    ],
  },
};

export const BASE_MOUNTS: Record<BaseMountId, BaseMountSpec> = {
  tension: {
    id: 'tension',
    name: 'Tension Micro-Base & Dome',
    shortName: 'Tension',
    priceDeltaUsd: 0,
    weightKg: 3.4,
    minHeightCm: MIN_POLE_HEIGHT_CM,
    maxHeightCm: MAX_POLE_HEIGHT_CM,
    drillingRequired: false,
    ceilingLoadKn: 1.8,
    floorFootprintM: 0.24,
    fastenerSpec: 'M24 Threaded Jackscrew + Dual M8 Lock Nuts',
    torqueNm: 22,
    description:
      'Pressure-mounted articulating silicone dome and low-profile floor base. Zero ceiling drilling.',
  },
  'permanent-ceiling': {
    id: 'permanent-ceiling',
    name: 'Permanent Bolted Ceiling Mount',
    shortName: 'Fixed Ceiling',
    priceDeltaUsd: 0,
    weightKg: 4.1,
    minHeightCm: MIN_POLE_HEIGHT_CM,
    maxHeightCm: MAX_POLE_HEIGHT_CM,
    drillingRequired: true,
    ceilingLoadKn: 4.5,
    floorFootprintM: 0.23,
    fastenerSpec: '4× M10 Structural Lag / Anchor Bolts (Class 10.9)',
    torqueNm: 38,
    description:
      'Studio-grade steel ceiling flange bolted into solid timber joist or concrete slab.',
  },
};

export const DIAMETER_OPTIONS: {
  mm: PoleDiameterMm;
  label: string;
  priceDeltaUsd: number;
  note: string;
}[] = [
  { mm: 40, label: '40mm', priceDeltaUsd: 0, note: 'Agile hand grip' },
  { mm: 45, label: '45mm', priceDeltaUsd: 0, note: 'Competition standard' },
];

export const HARDWARE_PARTS: Record<HardwarePartId, HardwarePartSpec> = {
  'base-plate': {
    id: 'base-plate',
    name: 'Base Flange & Elastomer Ring',
    category: 'Foundation',
    material: 'CNC 6061-T6 Aluminum + 70A Silicone',
    torqueSpec: 'Level ±0.5° · Friction Seated',
    inspectionNote: 'Ensure dry floor contact with zero debris under elastomer ring.',
    cameraFocus: 'base-hub',
  },
  'bearing-hub': {
    id: 'bearing-hub',
    name: 'Dual-Bearing Spin-Lock Hub',
    category: 'Rotary Hub',
    material: '52100 Bearing Steel + Dual M6 Pins',
    torqueSpec: '8.5 N·m (Static) · Retracted 4mm (Spin)',
    inspectionNote: 'Seat both M6 hex pins flush inside inner hub collar before spinning.',
    cameraFocus: 'base-hub',
  },
  'lower-tube': {
    id: 'lower-tube',
    name: 'Lower Column (A-Pole · 1020mm)',
    category: 'Primary Column',
    material: 'Seamless Drawn Structural Tubing',
    torqueSpec: '14.0 N·m drive collar',
    inspectionNote: 'Seat keyway fully over bearing drive lugs prior to loading.',
    cameraFocus: 'full-rig',
  },
  'x-joint': {
    id: 'x-joint',
    name: 'Expanding Wedge X-Joint Coupler',
    category: 'Structural Splice',
    material: '4140 Hardened Alloy Steel',
    torqueSpec: '18.0 N·m (5mm Hex Key)',
    inspectionNote: 'Align keyhole arrows before expansion; never exceed 20 N·m.',
    cameraFocus: 'x-joint',
  },
  'upper-tube': {
    id: 'upper-tube',
    name: 'Upper Column (B-Pole · 1020mm)',
    category: 'Primary Column',
    material: 'Seamless Drawn Structural Tubing',
    torqueSpec: '18.0 N·m at X-Joints',
    inspectionNote: 'Verify flush zero-lip seam across the splice.',
    cameraFocus: 'x-joint',
  },
  'extension-tube': {
    id: 'extension-tube',
    name: 'Modular Height Extension Tube',
    category: 'Height Extension',
    material: 'Matched Finish Tubing',
    torqueSpec: '18.0 N·m per X-Joint',
    inspectionNote: 'Stack shorter extensions above longer columns at the top.',
    cameraFocus: 'top-mount',
  },
  'adjuster-rod': {
    id: 'adjuster-rod',
    name: 'M24 Tension Adjuster & Lock Collar',
    category: 'Preload Tensioner',
    material: '1045 Steel Acme Rod + Twin M8 Nuts',
    torqueSpec: '22.0 N·m preload · 10.0 N·m jam nuts',
    inspectionNote: 'Never extend past the 125mm red safety limit groove.',
    cameraFocus: 'top-mount',
  },
  'top-mount': {
    id: 'top-mount',
    name: 'Upper Articulating Dome / Anchor',
    category: 'Ceiling Interface',
    material: 'Structural Steel + High-Friction Silicone',
    torqueSpec: '1.8 kN Axial (Tension) / 38–42 N·m (Bolted)',
    inspectionNote: 'Center directly beneath solid timber ceiling joist or beam.',
    cameraFocus: 'top-mount',
  },
  'height-cushion': {
    id: 'height-cushion',
    name: 'Structural Height Cushion & Load Spacer',
    category: 'Height Compensator',
    material: 'High-Density Ribbed Elastomer Core + 6061-T6 Load Caps',
    torqueSpec: '2.4 kN Compression Rated · Top or Floor Seated',
    inspectionNote: 'Bridges gap when ceiling exceeds pole height or 3.00m max pole limit.',
    cameraFocus: 'top-mount',
  },
};

export const ASSEMBLY_STEPS: AssemblyStepSpec[] = [
  {
    step: 1,
    id: 'step-base',
    title: 'Seat Base Flange & Verify Level',
    shortTitle: 'Base Flange',
    partId: 'base-plate',
    cameraFocus: 'base-hub',
    torqueNm: 0,
    torqueFtLb: 0,
    fastener: '70A Silicone Compression Ring',
    toolRequired: 'Spirit Level',
    safetyNote: 'Align base directly beneath solid ceiling joist.',
    installInstruction:
      'Position the machined 230mm micro-base flange centered in your training zone directly beneath a ceiling joist or structural beam.',
    dismantleInstruction:
      'Lift base plate straight up after upper column removal. Wipe elastomer clean and stow inside padded pouch.',
  },
  {
    step: 2,
    id: 'step-bearing',
    title: 'Engage Bearing Hub & Lock Pins',
    shortTitle: 'Bearing Hub',
    partId: 'bearing-hub',
    cameraFocus: 'base-hub',
    torqueNm: 8.5,
    torqueFtLb: 6.3,
    fastener: '2× M6 × 16mm Hex Set Screws',
    toolRequired: '4mm Hex Key',
    safetyNote: 'Lock hub in Static mode before applying upper tension.',
    installInstruction:
      'Seat the dual sealed bearing cartridge onto the base spindle. Torque both opposing M6 lock pins to 8.5 N·m.',
    dismantleInstruction:
      'Verify both M6 lock pins are tightened to 8.5 N·m before loosening upper tensioner.',
  },
  {
    step: 3,
    id: 'step-lower-tube',
    title: 'Mount Lower Column (A-Pole)',
    shortTitle: 'A-Pole',
    partId: 'lower-tube',
    cameraFocus: 'base-hub',
    torqueNm: 14.0,
    torqueFtLb: 10.3,
    fastener: 'Keyed Drive Collar + 2× M6 Screws',
    toolRequired: '4mm Hex Key',
    safetyNote: 'Confirm keyway sits flush against bearing collar.',
    installInstruction:
      'Slide the 1020mm A-Pole vertically onto the hub spindle until drive lugs engage, then torque retention screws to 14.0 N·m.',
    dismantleInstruction:
      'Back out retention screws two turns and lift A-Pole straight off the spindle.',
  },
  {
    step: 4,
    id: 'step-xjoint',
    title: 'Install Expanding X-Joint Coupler',
    shortTitle: 'X-Joint',
    partId: 'x-joint',
    cameraFocus: 'x-joint',
    torqueNm: 18.0,
    torqueFtLb: 13.3,
    fastener: 'M10 Internal Wedge Drawbolt',
    toolRequired: '5mm Hex Key',
    safetyNote: 'Align keyhole arrows before radial expansion.',
    installInstruction:
      'Insert the expanding X-Joint halfway into the A-Pole until the hex slot aligns with the tube keyhole.',
    dismantleInstruction:
      'Turn 5mm hex key counterclockwise 2.5 turns to contract wedge, then slide coupler out.',
  },
  {
    step: 5,
    id: 'step-upper-ext',
    title: 'Join B-Pole & Height Extensions',
    shortTitle: 'B-Pole + Ext',
    partId: 'upper-tube',
    cameraFocus: 'x-joint',
    torqueNm: 18.0,
    torqueFtLb: 13.3,
    fastener: 'Internal X-Joint Drawbolts',
    toolRequired: '5mm Hex Key',
    safetyNote: 'Torque to 18.0 N·m in two progressive passes.',
    installInstruction:
      'Lower the 1020mm B-Pole onto the X-Joint and torque to 18.0 N·m. Add required top height extensions with matching X-Joints.',
    dismantleInstruction:
      'Brace upper column while loosening top extension X-Joints first, then the main B-Pole joint.',
  },
  {
    step: 6,
    id: 'step-top-mount',
    title: 'Seat Upper Mount & Apply Tension',
    shortTitle: 'Top Mount',
    partId: 'top-mount',
    cameraFocus: 'top-mount',
    torqueNm: 22.0,
    torqueFtLb: 16.2,
    fastener: 'M24 Adjuster Rod (Bolted: 4× M10 @ 38–42 N·m)',
    toolRequired: '32mm Spanner',
    safetyNote: 'Never exceed 125mm exposed adjuster thread.',
    installInstruction:
      'Rotate M24 adjuster rod counterclockwise to expand the dome firmly against ceiling joist until 1.8 kN axial tension is reached.',
    dismantleInstruction:
      'Loosen M8 jam nuts first, then rotate M24 adjuster clockwise to relieve ceiling tension smoothly.',
  },
  {
    step: 7,
    id: 'step-cover-check',
    title: 'Lock Jam Nuts & Fit Cover Sleeve',
    shortTitle: 'Lock & Cover',
    partId: 'adjuster-rod',
    cameraFocus: 'top-mount',
    torqueNm: 10.0,
    torqueFtLb: 7.4,
    fastener: '2× M8 Jam Nuts + Cover Sleeve',
    toolRequired: '4mm & 5mm Hex',
    safetyNote: 'Re-check all X-Joints after 30 min break-in.',
    installInstruction:
      'Tighten twin M8 jam nuts to 10.0 N·m, slide telescoping cover over threads, and verify lateral stability.',
    dismantleInstruction:
      'Slide adjuster cover downward and loosen both M8 jam nuts 3 turns before retracting rod.',
  },
];

export const DEFAULT_CONFIG: PoleRigConfig = {
  finish: 'chrome',
  powderTone: 'black',
  diameterMm: 45,
  mount: 'permanent-ceiling',
  ceilingType: 'flat',
  ceilingHeightCm: 274,
  poleHeightCm: 274,
  cushionPlacement: 'top',
  isSpinning: true,
  spinRpm: 18,
  environment: 'studio',
  lighting: 'studio-daylight',
  roomWidthM: 5.4,
  roomDepthM: 5.2,
  showClearanceRing: true,
  enforceMinClearance: true,
  clearanceRadiusM: MIN_WALL_CLEARANCE_M,
  vaultAngleDeg: 22,
  priceTier: 'retail',
  heightUnit: 'ft',
  roomWallCount: 4,
  roomShapePreset: 'rect-4',
  roomPolygon: undefined,
  poleDistribution: 'spacious',
};

/**
 * Computes odd-count architectural vaulted roof bays across room width so:
 * - Compact/medium rooms (<= 6.8m / ~22ft) use a single continuous vaulted ceiling slope.
 * - Large commercial studios (up to 30.48m / 100ft) use repeating odd-count pitched roof bays
 *   (3, 5, or 7 bays) so x=0 is always centered at ceilingHeightM and the full roof pitch
 *   stays architecturally authentic without collapsing flat or shooting unrealistically high.
 */
export function computeVaultBayLayout(
  roomWidthM: number,
  ceilingType: CeilingType
): { bayCount: number; bayWidthM: number } {
  const safeW = Math.max(1.5, roomWidthM);
  if (ceilingType !== 'vaulted' || safeW <= 6.8) {
    return { bayCount: 1, bayWidthM: safeW };
  }
  const bayCount = safeW <= 14.5 ? 3 : safeW <= 23.0 ? 5 : 7;
  return { bayCount, bayWidthM: safeW / bayCount };
}

/**
 * Computes the effective visual/physical slope angle (radians) of a tilted/vaulted
 * room ceiling, clamped per vaulted bay so the lower eave stays architecturally realistic (>= 1.68m)
 * even in huge 100 ft studios.
 */
export function computeEffectiveVaultRad(
  ceilingHeightM: number,
  roomWidthM: number,
  ceilingType: CeilingType,
  vaultAngleDeg: number
): number {
  if (ceilingType !== 'vaulted') return 0;
  const { bayWidthM } = computeVaultBayLayout(roomWidthM, ceilingType);
  const maxVisualRad = Math.atan(
    Math.max(0.28, ceilingHeightM - 1.68) / Math.max(1.1, bayWidthM * 0.5)
  );
  return Math.min(maxVisualRad, (Math.max(4, vaultAngleDeg) * Math.PI) / 180);
}

/**
 * Computes exact vaulted ceiling height (in meters) at any horizontal coordinate worldX,
 * seamlessly supporting single-bay vaulted rooms and multi-bay vaulted commercial studios.
 */
export function computeVaultedCeilingHeightAtX(
  ceilingHeightM: number,
  roomWidthM: number,
  ceilingType: CeilingType,
  vaultAngleDeg: number,
  worldX: number
): number {
  if (ceilingType !== 'vaulted') return ceilingHeightM;
  const safeW = Math.max(1.5, roomWidthM);
  const { bayCount, bayWidthM } = computeVaultBayLayout(safeW, ceilingType);
  const vaultRad = computeEffectiveVaultRad(ceilingHeightM, safeW, ceilingType, vaultAngleDeg);
  const halfW = safeW * 0.5;
  const clampedX = Math.max(-halfW, Math.min(halfW, worldX));
  const rawIdx = Math.floor((clampedX + halfW) / bayWidthM);
  const bayIdx = Math.max(0, Math.min(bayCount - 1, rawIdx));
  const bayCenterX = -halfW + (bayIdx + 0.5) * bayWidthM;
  const localX = clampedX - bayCenterX;
  return ceilingHeightM + localX * Math.tan(vaultRad);
}

/**
 * Computes the exact ceiling height directly above a pole at horizontal coordinate poleX
 * under a flat or globally tilted/vaulted room ceiling.
 */
export function computeLocalCeilingHeightCm(
  ceilingHeightCm: number,
  roomWidthM: number,
  ceilingType: CeilingType,
  vaultAngleDeg: number,
  poleX: number
): number {
  const safeCeil = Math.round(ceilingHeightCm);
  if (ceilingType !== 'vaulted') return safeCeil;
  const H = safeCeil / 100;
  const localM = computeVaultedCeilingHeightAtX(H, roomWidthM, ceilingType, vaultAngleDeg, poleX);
  return Math.max(MIN_POLE_HEIGHT_CM, Math.min(MAX_POLE_HEIGHT_CM, Math.round(localM * 100)));
}

export function clampPoleHeightCm(rawHeightCm: number, ceilingHeightCm: number): number {
  const maxAllowed = Math.max(
    MIN_POLE_HEIGHT_CM,
    Math.min(Math.round(ceilingHeightCm), MAX_POLE_HEIGHT_CM)
  );
  return Math.max(MIN_POLE_HEIGHT_CM, Math.min(maxAllowed, Math.round(rawHeightCm)));
}

export function getCushionHeightCm(
  ceilingHeightCm: number,
  poleHeightCm: number,
  _cushionPlacement: CushionPlacement = 'top'
): number {
  const effectivePole = clampPoleHeightCm(poleHeightCm, ceilingHeightCm);
  return Math.max(0, Math.round(ceilingHeightCm) - effectivePole);
}

/**
 * Updates all poles when the shared room ceiling height changes:
 * - Poles that were flush with the previous ceiling (or at the 3.00m max limit) track the new ceiling up to 3.00m.
 * - Whenever ceiling exceeds a pole's height (including ceilings above 3.00m), the exact difference height is automatically cushioned.
 * - Poles intentionally set to custom shorter heights preserve their individual height (clamped if ceiling drops below them).
 */
export function reconcilePolesForCeilingHeight(
  poles: PoleInstance[],
  prevCeilingCm: number,
  nextCeilingCm: number
): PoleInstance[] {
  const prevMaxPole = Math.min(Math.round(prevCeilingCm), MAX_POLE_HEIGHT_CM);
  const nextMaxPole = Math.max(
    MIN_POLE_HEIGHT_CM,
    Math.min(Math.round(nextCeilingCm), MAX_POLE_HEIGHT_CM)
  );

  return poles.map((p) => {
    const wasFlush = p.heightCm >= prevMaxPole - 1;
    const nextHeight = wasFlush
      ? nextMaxPole
      : clampPoleHeightCm(p.heightCm, nextCeilingCm);
    return {
      ...p,
      heightCm: nextHeight,
    };
  });
}

export function createInitialSpecs(
  ceilingHeightCm = DEFAULT_CONFIG.ceilingHeightCm
): PoleSpec[] {
  return [
    {
      id: 'spec-1',
      code: 'S1',
      colorHex: SPEC_COLOR_PALETTE[0],
      finish: 'chrome',
      powderTone: 'black',
      diameterMm: 45,
      heightCm: clampPoleHeightCm(ceilingHeightCm, ceilingHeightCm),
      cushionPlacement: 'top',
      isSpinning: true,
      spinRpm: 18,
      qty: 1,
    },
  ];
}

export function createNextSpec(
  existingSpecs: PoleSpec[],
  ceilingHeightCm = DEFAULT_CONFIG.ceilingHeightCm
): PoleSpec {
  const usedNums = new Set(
    existingSpecs.map((s) => Number(s.code.replace(/^S/i, '')) || 0)
  );
  let nextNum = 1;
  while (usedNums.has(nextNum)) nextNum++;
  const colorHex = SPEC_COLOR_PALETTE[(nextNum - 1) % SPEC_COLOR_PALETTE.length];

  const finishCycle: PoleFinishId[] = ['chrome', 'stainless', 'brass', 'powder', 'silicone'];
  const usedFinishes = new Set(existingSpecs.map((s) => s.finish));
  const nextFinish =
    finishCycle.find((f) => !usedFinishes.has(f)) ??
    finishCycle[existingSpecs.length % finishCycle.length];

  return {
    id: `spec-${Date.now().toString(36)}-${nextNum}`,
    code: `S${nextNum}`,
    colorHex,
    finish: nextFinish,
    powderTone: 'black',
    diameterMm: 45,
    heightCm: clampPoleHeightCm(ceilingHeightCm, ceilingHeightCm),
    cushionPlacement: 'top',
    isSpinning: true,
    spinRpm: 16,
    qty: 1,
  };
}

/**
 * Generates ordered (x, z) floor slots for `totalCount` poles in either:
 * - 'compact': tight center-packed grid at exact `clearanceM` spacing (rings touch tangentially)
 * - 'spacious': evenly distributed across room width & depth with equal breathing gaps
 * Supports both rectangular rooms and custom 5–10 wall room polygons.
 */
export function computePoleDistributionSlots(
  totalCount: number,
  roomWidthM: number,
  roomDepthM: number,
  clearanceM = MIN_WALL_CLEARANCE_M,
  distribution: PoleDistributionMode = 'spacious',
  roomPolygon?: RoomPoint2D[],
  obstacles: ClearanceObstacle[] = []
): { x: number; z: number }[] {
  if (totalCount <= 0) return [];
  const safeC = Math.max(0.5, clearanceM);
  const ringR = getClearanceRingRadiusM(safeC);
  const useCustomPoly =
    Boolean(roomPolygon && roomPolygon.length >= 4) &&
    !isDefaultRectangularRoom(roomWidthM, roomDepthM, roomPolygon);

  if (!useCustomPoly) {
    if (totalCount === 1) {
      return [{ x: 0, z: 0 }];
    }

    const spanW = Math.max(0, roomWidthM - safeC * 2);
    const spanD = Math.max(0, roomDepthM - safeC * 2);
    const maxCols = Math.max(1, Math.floor((spanW + 0.015) / safeC) + 1);
    const maxRows = Math.max(1, Math.floor((spanD + 0.015) / safeC) + 1);
    const targetAspect = roomWidthM / Math.max(0.5, roomDepthM);

    let bestCols = Math.min(maxCols, Math.ceil(Math.sqrt(totalCount * targetAspect)));
    let bestRows = Math.min(maxRows, Math.ceil(totalCount / Math.max(1, bestCols)));
    let bestScore = Infinity;

    for (let c = 1; c <= maxCols; c++) {
      for (let r = 1; r <= maxRows; r++) {
        if (c * r < totalCount) continue;
        const waste = c * r - totalCount;
        const aspectDiff = Math.abs(c / r - targetAspect);
        const score = waste * 1.4 + aspectDiff * 2.2;
        if (score < bestScore) {
          bestScore = score;
          bestCols = c;
          bestRows = r;
        }
      }
    }

    // Fallback if totalCount slightly exceeds strict orthogonal grid
    if (bestCols * bestRows < totalCount) {
      bestCols = Math.max(1, Math.ceil(Math.sqrt(totalCount * targetAspect)));
      bestRows = Math.max(1, Math.ceil(totalCount / bestCols));
    }

    const computeAxisCoords = (count: number, roomLen: number): number[] => {
      if (count <= 1) return [0];
      const maxPos = Math.max(0, roomLen * 0.5 - ringR);
      if (distribution === 'spacious') {
        const extraGap = (roomLen - count * safeC) / (count + 1);
        if (extraGap >= -0.015) {
          const safeGap = Math.max(0, extraGap);
          return Array.from({ length: count }, (_, idx) =>
            Number(
              Math.max(
                -maxPos,
                Math.min(maxPos, -roomLen * 0.5 + safeGap + ringR + idx * (safeC + safeGap))
              ).toFixed(3)
            )
          );
        }
      }
      // Compact: tightly packed at exact clearanceM center-to-center, centered in room
      const totalSpan = (count - 1) * safeC;
      const step = totalSpan > maxPos * 2 && maxPos > 0 ? (maxPos * 2) / (count - 1) : safeC;
      const effSpan = (count - 1) * step;
      return Array.from({ length: count }, (_, idx) =>
        Number((-effSpan * 0.5 + idx * step).toFixed(3))
      );
    };

    const xs = computeAxisCoords(bestCols, roomWidthM);
    const zs = computeAxisCoords(bestRows, roomDepthM);

    // Column-major top-to-bottom ordering matches X-POLE S1-1..S1-4 col 1, S1-5..S1-8 col 2
    const slots: { x: number; z: number }[] = [];
    for (let c = 0; c < bestCols && slots.length < totalCount; c++) {
      for (let r = 0; r < bestRows && slots.length < totalCount; r++) {
        slots.push({ x: xs[c], z: zs[r] });
      }
    }
    return slots;
  }

  // Custom 5–10 wall polygon layout
  const poly = roomPolygon!;
  const deepest = findDeepestInteriorPoint(poly);
  if (totalCount === 1) {
    return [{ x: Number(deepest.x.toFixed(3)), z: Number(deepest.z.toFixed(3)) }];
  }

  const bounds = computePolygonBounds(poly);
  const step = distribution === 'spacious' ? safeC * 1.18 : safeC;
  const wallPad = ringR;

  const collectCandidates = (spacing: number, minEdge: number): { x: number; z: number }[] => {
    const pts: { x: number; z: number }[] = [];
    const spanX = Math.max(0, bounds.widthM - minEdge * 2);
    const spanZ = Math.max(0, bounds.depthM - minEdge * 2);
    const nx = Math.max(1, Math.floor((spanX + 0.015) / spacing) + 1);
    const nz = Math.max(1, Math.floor((spanZ + 0.015) / spacing) + 1);
    const startX = bounds.centerX - ((nx - 1) * spacing) * 0.5;
    const startZ = bounds.centerZ - ((nz - 1) * spacing) * 0.5;
    for (let c = 0; c < nx; c++) {
      for (let r = 0; r < nz; r++) {
        const px = Number((startX + c * spacing).toFixed(3));
        const pz = Number((startZ + r * spacing).toFixed(3));
        if (signedDistanceInsidePolygon(px, pz, poly) >= minEdge - 0.015) {
          const blocked = obstacles.some((o) => distanceToObstacleM(px, pz, o) < ringR - 0.01);
          if (!blocked) pts.push({ x: px, z: pz });
        }
      }
    }
    return pts;
  };

  let candidates = collectCandidates(step, wallPad);
  if (candidates.length < totalCount && distribution === 'spacious') {
    candidates = collectCandidates(safeC, wallPad);
  }
  if (candidates.length < totalCount) {
    candidates = collectCandidates(safeC, 0.35);
  }

  // Sort compact from polygon center outward; spacious by column-major sweep
  if (distribution === 'compact') {
    candidates.sort(
      (a, b) =>
        Math.hypot(a.x - deepest.x, a.z - deepest.z) -
        Math.hypot(b.x - deepest.x, b.z - deepest.z)
    );
  } else {
    candidates.sort((a, b) => (Math.abs(a.x - b.x) > 0.15 ? a.x - b.x : a.z - b.z));
  }

  const chosen = candidates.slice(0, totalCount);
  while (chosen.length < totalCount) {
    chosen.push({ x: Number(deepest.x.toFixed(3)), z: Number(deepest.z.toFixed(3)) });
  }
  return chosen;
}

/**
 * Rebuilds the complete PoleInstance array from PoleSpecs (S1..S6), preserving
 * manual dragged positions when `forceRepack` is false and repacking cleanly
 * when distribution mode, room size, or quantities change.
 */
export function buildPolesFromSpecs(
  specs: PoleSpec[],
  roomWidthM: number,
  roomDepthM: number,
  clearanceM = MIN_WALL_CLEARANCE_M,
  distribution: PoleDistributionMode = 'spacious',
  existingPoles: PoleInstance[] = [],
  roomPolygon?: RoomPoint2D[],
  forceRepack = false,
  obstacles: ClearanceObstacle[] = []
): PoleInstance[] {
  const totalCount = specs.reduce((sum, s) => sum + Math.max(0, Math.round(s.qty)), 0);
  const slots = computePoleDistributionSlots(
    totalCount,
    roomWidthM,
    roomDepthM,
    clearanceM,
    distribution,
    roomPolygon,
    obstacles
  );

  // Index existing manual poles by specId + unitIndex
  const existingByKey = new Map<string, PoleInstance>();
  for (const p of existingPoles) {
    if (p.specId && p.specUnitIndex) {
      existingByKey.set(`${p.specId}#${p.specUnitIndex}`, p);
    }
  }

  const result: PoleInstance[] = [];
  let slotIdx = 0;
  for (const spec of specs) {
    const qty = Math.max(0, Math.round(spec.qty));
    for (let u = 1; u <= qty; u++) {
      const key = `${spec.id}#${u}`;
      const prev = existingByKey.get(key);
      const slot = slots[slotIdx] ?? { x: 0, z: 0 };
      slotIdx++;

      const keepManual = !forceRepack && Boolean(prev?.manual);
      const displayCode = `${spec.code}-${u}`;
      result.push({
        id: prev?.id ?? `${spec.id}-u${u}`,
        label: displayCode,
        finish: spec.finish,
        powderTone: spec.powderTone ?? 'black',
        diameterMm: spec.diameterMm,
        heightCm: spec.heightCm,
        cushionPlacement: spec.cushionPlacement,
        isSpinning: spec.isSpinning,
        spinRpm: spec.spinRpm,
        x: keepManual && prev ? prev.x : slot.x,
        z: keepManual && prev ? prev.z : slot.z,
        specId: spec.id,
        specCode: spec.code,
        specUnitIndex: u,
        displayCode,
        specColorHex: spec.colorHex,
        manual: keepManual,
      });
    }
  }
  return result;
}

export function createInitialPoles(): PoleInstance[] {
  return buildPolesFromSpecs(
    createInitialSpecs(DEFAULT_CONFIG.ceilingHeightCm),
    DEFAULT_CONFIG.roomWidthM,
    DEFAULT_CONFIG.roomDepthM,
    DEFAULT_CONFIG.clearanceRadiusM,
    DEFAULT_CONFIG.poleDistribution ?? 'spacious',
    [],
    undefined,
    true
  );
}

export function getMinRoomSizeM(enforceMinClearance = true): number {
  return enforceMinClearance ? MIN_ROOM_SIZE_M : DEV_MIN_ROOM_SIZE_M;
}

export function getWallClearanceMarginM(
  _mountId?: BaseMountId,
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M
): number {
  return enforceMinClearance
    ? Math.max(DEV_MIN_WALL_CLEARANCE_M, getClearanceRingRadiusM(clearanceRadiusM))
    : DEV_MIN_WALL_CLEARANCE_M;
}

export function getMinPoleSeparationM(
  _mountA?: BaseMountId,
  _mountB?: BaseMountId,
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M
): number {
  return enforceMinClearance
    ? Math.max(DEV_MIN_WALL_CLEARANCE_M, clearanceRadiusM)
    : 0.35;
}

/**
 * Shortest horizontal distance from point (px, pz) to an axis-aligned room obstacle footprint.
 */
export function distanceToObstacleM(
  px: number,
  pz: number,
  obs: ClearanceObstacle
): number {
  const halfW = Math.max(0.05, obs.widthM / 2);
  const halfD = Math.max(0.05, obs.depthM / 2);
  const dx = Math.max(0, Math.abs(px - obs.x) - halfW);
  const dz = Math.max(0, Math.abs(pz - obs.z) - halfD);
  return Math.hypot(dx, dz);
}

/**
 * Clamps a pole's floor (x, z) coordinates strictly within the room's wall
 * clearance margin, maintains safe separation from other poles, and enforces
 * clearance from any room obstacles (6ft / 7ft / 8ft, or bypassed in Dev Test).
 */
export function clampPolePosition(
  rawX: number,
  rawZ: number,
  roomWidthM: number,
  roomDepthM: number,
  mountId: BaseMountId,
  otherPoles: Pick<PoleInstance, 'x' | 'z'>[] = [],
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = [],
  roomPolygon?: RoomPoint2D[]
): PoleClampResult {
  const minWallMarginM = getWallClearanceMarginM(
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  const safeW = Math.max(DEV_MIN_ROOM_SIZE_M, roomWidthM);
  const safeD = Math.max(DEV_MIN_ROOM_SIZE_M, roomDepthM);
  const useCustomPoly =
    Boolean(roomPolygon && roomPolygon.length >= 4) &&
    !isDefaultRectangularRoom(safeW, safeD, roomPolygon);

  const maxX = Math.max(0, safeW / 2 - minWallMarginM);
  const maxZ = Math.max(0, safeD / 2 - minWallMarginM);

  let x = rawX;
  let z = rawZ;
  let hitWallBoundary = false;

  if (useCustomPoly && roomPolygon) {
    // Allow pole anywhere inside the polygon with physical margin; clearance violation turns ring red
    const insideClamp = clampPointInsidePolygon(rawX, rawZ, roomPolygon, 0.25);
    x = insideClamp.x;
    z = insideClamp.z;
    hitWallBoundary = insideClamp.clamped || insideClamp.wallDistanceM < minWallMarginM - 1e-3;
  } else {
    x = Math.max(-maxX, Math.min(maxX, rawX));
    z = Math.max(-maxZ, Math.min(maxZ, rawZ));
    hitWallBoundary =
      Math.abs(rawX) > maxX + 1e-4 || Math.abs(rawZ) > maxZ + 1e-4;
  }
  let hitPoleBoundary = false;

  const minPoleDist = getMinPoleSeparationM(
    mountId,
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  const minObstacleDist = enforceMinClearance
    ? Math.max(DEV_MIN_WALL_CLEARANCE_M, clearanceRadiusM)
    : 0;

  // Resolve inter-pole and obstacle minimum separation iteratively
  for (let pass = 0; pass < 4; pass++) {
    for (const other of otherPoles) {
      const dx = x - other.x;
      const dz = z - other.z;
      const dist = Math.hypot(dx, dz);
      if (dist < minPoleDist - 1e-4) {
        hitPoleBoundary = true;
        const nx = dist > 1e-5 ? dx / dist : 1;
        const nz = dist > 1e-5 ? dz / dist : 0;
        x = other.x + nx * minPoleDist;
        z = other.z + nz * minPoleDist;

        // Re-clamp against room walls and slide tangentially along wall if needed
        if (Math.abs(x) > maxX) {
          x = Math.sign(x) * maxX;
          hitWallBoundary = true;
          const rem = Math.max(0, minPoleDist * minPoleDist - (x - other.x) * (x - other.x));
          const reqDz = Math.sqrt(rem);
          const signZ = z >= other.z ? 1 : -1;
          const candidateZ = other.z + signZ * reqDz;
          z =
            Math.abs(candidateZ) <= maxZ
              ? candidateZ
              : Math.max(-maxZ, Math.min(maxZ, other.z - signZ * reqDz));
        }
        if (Math.abs(z) > maxZ) {
          z = Math.sign(z) * maxZ;
          hitWallBoundary = true;
          const rem = Math.max(0, minPoleDist * minPoleDist - (z - other.z) * (z - other.z));
          const reqDx = Math.sqrt(rem);
          const signX = x >= other.x ? 1 : -1;
          const candidateX = other.x + signX * reqDx;
          x =
            Math.abs(candidateX) <= maxX
              ? candidateX
              : Math.max(-maxX, Math.min(maxX, other.x - signX * reqDx));
        }
      }
    }

    if (minObstacleDist > 0 && obstacles.length > 0) {
      for (const obs of obstacles) {
        const dist = distanceToObstacleM(x, z, obs);
        if (dist < minObstacleDist - 1e-4) {
          hitWallBoundary = true;
          const halfW = Math.max(0.05, obs.widthM / 2);
          const halfD = Math.max(0.05, obs.depthM / 2);
          const clampedOx = Math.max(obs.x - halfW, Math.min(obs.x + halfW, x));
          const clampedOz = Math.max(obs.z - halfD, Math.min(obs.z + halfD, z));
          let dx = x - clampedOx;
          let dz = z - clampedOz;
          let len = Math.hypot(dx, dz);
          if (len < 1e-5) {
            // Inside obstacle footprint: push toward room center or nearest clear axis
            dx = -obs.x || 1;
            dz = -obs.z || 0;
            len = Math.hypot(dx, dz) || 1;
          }
          x = Math.max(-maxX, Math.min(maxX, clampedOx + (dx / len) * minObstacleDist));
          z = Math.max(-maxZ, Math.min(maxZ, clampedOz + (dz / len) * minObstacleDist));
        }
      }
    }
  }

  return {
    x: Number(x.toFixed(3)),
    z: Number(z.toFixed(3)),
    hitWallBoundary,
    hitPoleBoundary,
    minWallMarginM,
  };
}

/**
 * Validates whether a specific floor coordinate (x, z) satisfies wall clearance,
 * inter-pole separation, and room object clearance (6ft / 7ft / 8ft, or off in Dev Test).
 */
export function isPositionValidForNewPole(
  x: number,
  z: number,
  existingPoles: Pick<PoleInstance, 'x' | 'z'>[],
  roomWidthM: number,
  roomDepthM: number,
  mountId: BaseMountId = 'permanent-ceiling',
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = [],
  roomPolygon?: RoomPoint2D[]
): boolean {
  const wallMargin = getWallClearanceMarginM(
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  const useCustomPoly =
    Boolean(roomPolygon && roomPolygon.length >= 4) &&
    !isDefaultRectangularRoom(roomWidthM, roomDepthM, roomPolygon);

  if (useCustomPoly && roomPolygon) {
    if (!isPointInsidePolygon(x, z, roomPolygon)) return false;
    if (distanceToPolygonEdges(x, z, roomPolygon) < wallMargin - 1e-3) return false;
  } else {
    const maxX = roomWidthM / 2 - wallMargin;
    const maxZ = roomDepthM / 2 - wallMargin;
    if (maxX < -1e-4 || maxZ < -1e-4) return false;
    if (Math.abs(x) > maxX + 1e-4 || Math.abs(z) > maxZ + 1e-4) return false;
  }

  const minSep = getMinPoleSeparationM(
    mountId,
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  if (!existingPoles.every((p) => Math.hypot(x - p.x, z - p.z) >= minSep - 1e-3)) {
    return false;
  }

  if (enforceMinClearance && obstacles.length > 0) {
    const minObjDist = Math.max(DEV_MIN_WALL_CLEARANCE_M, getClearanceRingRadiusM(clearanceRadiusM));
    if (!obstacles.every((obs) => distanceToObstacleM(x, z, obs) >= minObjDist - 1e-3)) {
      return false;
    }
  }

  return true;
}

/**
 * Searches the valid clearance-safe interior rectangle of the room for an open
 * position that honors wall clearance, inter-pole separation, and obstacle clearance.
 * Returns null if no additional pole can safely fit in the current room.
 */
export function findAvailablePoleSlot(
  existingPoles: Pick<PoleInstance, 'x' | 'z'>[],
  roomWidthM: number,
  roomDepthM: number,
  mountId: BaseMountId = 'permanent-ceiling',
  enforceMinClearance = true,
  preferred?: { x: number; z: number },
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = [],
  roomPolygon?: RoomPoint2D[]
): { x: number; z: number } | null {
  if (existingPoles.length >= MAX_POLES_IN_STUDIO) return null;

  const wallMargin = getWallClearanceMarginM(
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  const useCustomPoly =
    Boolean(roomPolygon && roomPolygon.length >= 4) &&
    !isDefaultRectangularRoom(roomWidthM, roomDepthM, roomPolygon);
  const maxX = roomWidthM / 2 - wallMargin;
  const maxZ = roomDepthM / 2 - wallMargin;
  if (!useCustomPoly && (maxX < -1e-4 || maxZ < -1e-4)) return null;

  const safeMaxX = Math.max(0, useCustomPoly ? roomWidthM / 2 - 0.25 : maxX);
  const safeMaxZ = Math.max(0, useCustomPoly ? roomDepthM / 2 - 0.25 : maxZ);
  const minSep = getMinPoleSeparationM(
    mountId,
    mountId,
    enforceMinClearance,
    clearanceRadiusM
  );
  const minObjDist = enforceMinClearance
    ? Math.max(DEV_MIN_WALL_CLEARANCE_M, clearanceRadiusM)
    : 0;

  // 1. Honor explicit preferred position (e.g. right-click "Add Pole Here") if valid
  if (preferred) {
    const px = Number(Math.max(-safeMaxX, Math.min(safeMaxX, preferred.x)).toFixed(3));
    const pz = Number(Math.max(-safeMaxZ, Math.min(safeMaxZ, preferred.z)).toFixed(3));
    if (
      isPositionValidForNewPole(
        px,
        pz,
        existingPoles,
        roomWidthM,
        roomDepthM,
        mountId,
        enforceMinClearance,
        clearanceRadiusM,
        obstacles,
        roomPolygon
      )
    ) {
      return { x: px, z: pz };
    }
  }

  // 2. If room has no poles yet, place cleanly at center if clear of obstacles
  if (
    existingPoles.length === 0 &&
    isPositionValidForNewPole(
      0,
      0,
      existingPoles,
      roomWidthM,
      roomDepthM,
      mountId,
      enforceMinClearance,
      clearanceRadiusM,
      obstacles,
      roomPolygon
    )
  ) {
    return { x: 0, z: 0 };
  }

  // 3. Try curated symmetric anchor offsets first so 2–5 pole layouts feel balanced
  const stepDist = enforceMinClearance ? minSep + 0.08 : 0.65;
  const anchorCandidates: [number, number][] = [
    [stepDist, 0],
    [-stepDist, 0],
    [0, stepDist],
    [0, -stepDist],
    [safeMaxX, safeMaxZ],
    [-safeMaxX, safeMaxZ],
    [safeMaxX, -safeMaxZ],
    [-safeMaxX, -safeMaxZ],
    [safeMaxX, 0],
    [-safeMaxX, 0],
    [0, safeMaxZ],
    [0, -safeMaxZ],
  ];

  for (const [cx, cz] of anchorCandidates) {
    const x = Number(Math.max(-safeMaxX, Math.min(safeMaxX, cx)).toFixed(3));
    const z = Number(Math.max(-safeMaxZ, Math.min(safeMaxZ, cz)).toFixed(3));
    if (
      isPositionValidForNewPole(
        x,
        z,
        existingPoles,
        roomWidthM,
        roomDepthM,
        mountId,
        enforceMinClearance,
        clearanceRadiusM,
        obstacles,
        roomPolygon
      )
    ) {
      return { x, z };
    }
  }

  // 4. Exhaustive deterministic grid search across [-safeMaxX, safeMaxX] × [-safeMaxZ, safeMaxZ]
  const step = Math.max(
    enforceMinClearance ? 0.16 : 0.12,
    Math.max(safeMaxX, safeMaxZ) / 28
  );
  const xs: number[] = [-safeMaxX, 0, safeMaxX];
  for (let gx = -safeMaxX + step; gx < safeMaxX - 1e-4; gx += step) {
    xs.push(gx);
  }
  const zs: number[] = [-safeMaxZ, 0, safeMaxZ];
  for (let gz = -safeMaxZ + step; gz < safeMaxZ - 1e-4; gz += step) {
    zs.push(gz);
  }

  let best: { x: number; z: number; score: number } | null = null;
  for (const rawX of xs) {
    for (const rawZ of zs) {
      if (useCustomPoly && roomPolygon) {
        if (!isPointInsidePolygon(rawX, rawZ, roomPolygon)) continue;
        if (distanceToPolygonEdges(rawX, rawZ, roomPolygon) < wallMargin - 1e-3) continue;
      }

      let nearest = Infinity;
      for (const p of existingPoles) {
        const d = Math.hypot(rawX - p.x, rawZ - p.z);
        if (d < nearest) nearest = d;
      }
      if (nearest < minSep - 1e-3) continue;

      if (minObjDist > 0 && obstacles.length > 0) {
        let blocked = false;
        for (const obs of obstacles) {
          if (distanceToObstacleM(rawX, rawZ, obs) < minObjDist - 1e-3) {
            blocked = true;
            break;
          }
        }
        if (blocked) continue;
      }

      const refX = preferred ? preferred.x : 0;
      const refZ = preferred ? preferred.z : 0;
      const refDist = Math.hypot(rawX - refX, rawZ - refZ);
      const score = preferred
        ? -refDist + Math.min(nearest, minSep + 0.5) * 0.25
        : nearest - refDist * 0.12;

      if (!best || score > best.score) {
        best = {
          x: Number(rawX.toFixed(3)),
          z: Number(rawZ.toFixed(3)),
          score,
        };
      }
    }
  }

  return best ? { x: best.x, z: best.z } : null;
}

export function canFitAdditionalPole(
  existingPoles: Pick<PoleInstance, 'x' | 'z'>[],
  roomWidthM: number,
  roomDepthM: number,
  mountId: BaseMountId = 'permanent-ceiling',
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = [],
  roomPolygon?: RoomPoint2D[]
): boolean {
  return (
    findAvailablePoleSlot(
      existingPoles,
      roomWidthM,
      roomDepthM,
      mountId,
      enforceMinClearance,
      undefined,
      clearanceRadiusM,
      obstacles,
      roomPolygon
    ) !== null
  );
}

/**
 * Attempts to create a new pole strictly within valid room clearance.
 * Returns null if the room has no remaining space that satisfies wall, pole & obstacle clearance.
 */
export function tryCreateNextPoleInstance(
  existingPoles: PoleInstance[],
  roomWidthM: number,
  roomDepthM: number,
  enforceMinClearance = true,
  ceilingHeightCm = DEFAULT_CONFIG.ceilingHeightCm,
  mountId: BaseMountId = 'permanent-ceiling',
  preferred?: { x: number; z: number },
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = [],
  roomPolygon?: RoomPoint2D[]
): PoleInstance | null {
  const slot = findAvailablePoleSlot(
    existingPoles,
    roomWidthM,
    roomDepthM,
    mountId,
    enforceMinClearance,
    preferred,
    clearanceRadiusM,
    obstacles,
    roomPolygon
  );
  if (!slot) return null;

  const finishCycle: PoleFinishId[] = ['chrome', 'stainless', 'powder', 'silicone', 'brass'];
  const usedFinishes = new Set(existingPoles.map((p) => p.finish));
  const nextFinish =
    finishCycle.find((f) => !usedFinishes.has(f)) ??
    finishCycle[existingPoles.length % finishCycle.length];

  const nextNum = existingPoles.length + 1;

  return {
    id: `pole-${Date.now().toString(36)}-${nextNum}`,
    label: `Pole ${nextNum}`,
    finish: nextFinish,
    powderTone: 'black',
    diameterMm: 45,
    heightCm: clampPoleHeightCm(ceilingHeightCm, ceilingHeightCm),
    cushionPlacement: 'top',
    isSpinning: true,
    spinRpm: 16,
    x: slot.x,
    z: slot.z,
  };
}

/**
 * Finds an uncluttered, wall-safe spawn position for a newly added pole
 * with a contrasting finish so multi-pole setups look immediately curated.
 */
export function createNextPoleInstance(
  existingPoles: PoleInstance[],
  roomWidthM: number,
  roomDepthM: number,
  enforceMinClearance = true,
  ceilingHeightCm = DEFAULT_CONFIG.ceilingHeightCm,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  obstacles: ClearanceObstacle[] = []
): PoleInstance {
  const placed = tryCreateNextPoleInstance(
    existingPoles,
    roomWidthM,
    roomDepthM,
    enforceMinClearance,
    ceilingHeightCm,
    'permanent-ceiling',
    undefined,
    clearanceRadiusM,
    obstacles
  );
  if (placed) return placed;

  // Fallback for direct programmatic calls when space is tight
  const finishCycle: PoleFinishId[] = ['chrome', 'stainless', 'powder', 'silicone', 'brass'];
  const nextNum = existingPoles.length + 1;
  const fallback = clampPolePosition(
    0,
    0,
    roomWidthM,
    roomDepthM,
    'permanent-ceiling',
    existingPoles,
    enforceMinClearance,
    clearanceRadiusM,
    obstacles
  );
  return {
    id: `pole-${Date.now().toString(36)}-${nextNum}`,
    label: `Pole ${nextNum}`,
    finish: finishCycle[existingPoles.length % finishCycle.length],
    powderTone: 'black',
    diameterMm: 45,
    heightCm: clampPoleHeightCm(ceilingHeightCm, ceilingHeightCm),
    cushionPlacement: 'top',
    isSpinning: true,
    spinRpm: 16,
    x: fallback.x,
    z: fallback.z,
  };
}

const EXTENSION_CATALOG: { lengthMm: number; priceUsd: number; weightFactor: number }[] = [
  { lengthMm: 750, priceUsd: 89, weightFactor: 0.75 },
  { lengthMm: 500, priceUsd: 68, weightFactor: 0.5 },
  { lengthMm: 250, priceUsd: 46, weightFactor: 0.25 },
  { lengthMm: 125, priceUsd: 34, weightFactor: 0.125 },
];

export function calculateHeightSolution(
  ceilingHeightCm: number,
  mountId: BaseMountId,
  finishId: PoleFinishId,
  poleHeightCm?: number,
  cushionPlacement: CushionPlacement = 'top',
  ceilingType: CeilingType = 'flat'
): HeightSolution {
  const mount = BASE_MOUNTS[mountId];
  const finish = POLE_FINISHES[finishId];
  const safeCeilingCm = Math.round(ceilingHeightCm);
  const rawPoleCm = poleHeightCm ?? Math.min(safeCeilingCm, MAX_POLE_HEIGHT_CM);
  const effectivePoleCm = clampPoleHeightCm(rawPoleCm, Math.max(safeCeilingCm, MIN_POLE_HEIGHT_CM));
  const cushionHeightCm = getCushionHeightCm(safeCeilingCm, effectivePoleCm, cushionPlacement);
  const cappedAtMaxPoleHeight = safeCeilingCm > MAX_POLE_HEIGHT_CM;
  const targetMm = effectivePoleCm * 10;

  const baseStackMm =
    ceilingType === 'vaulted'
      ? 235
      : mountId === 'permanent-ceiling'
        ? 185
        : 195;

  const usableSpanMm = Math.max(900, targetMm - baseStackMm);
  const aPoleMm = Math.min(1020, Math.round(usableSpanMm * 0.48));
  const bPoleMm = Math.min(1020, Math.round(usableSpanMm * 0.48));
  const coreHeightMm = baseStackMm + aPoleMm + bPoleMm;
  const rawDeltaMm = Math.max(0, targetMm - coreHeightMm);

  const extensions: ExtensionPiece[] = [];
  let remainingExtMm = Math.floor(rawDeltaMm / 125) * 125;

  for (const ext of EXTENSION_CATALOG) {
    while (remainingExtMm >= ext.lengthMm) {
      extensions.push({
        lengthMm: ext.lengthMm,
        sku: `EXT-${finishId.toUpperCase().slice(0, 3)}-${ext.lengthMm}`,
        label: `${ext.lengthMm}mm Extension Tube (${finish.shortName})`,
        unitPriceUsd: ext.priceUsd,
        weightKg: Number((finish.weightPerMeterKg * ext.weightFactor).toFixed(2)),
      });
      remainingExtMm -= ext.lengthMm;
    }
  }

  const finalExtTotalMm = extensions.reduce((sum, e) => sum + e.lengthMm, 0);
  const adjusterTravelMm = Math.max(0, targetMm - (coreHeightMm + finalExtTotalMm));
  const xJointCount = 1 + extensions.length;

  let isValid = true;
  let warning: string | undefined;

  if (safeCeilingCm < mount.minHeightCm) {
    isValid = false;
    warning = `${mount.shortName} min ${(mount.minHeightCm / 100).toFixed(2)}m.`;
  } else if (rawPoleCm > MAX_POLE_HEIGHT_CM) {
    isValid = false;
    warning = `Max pole height ${(MAX_POLE_HEIGHT_CM / 100).toFixed(2)}m.`;
  } else if (adjusterTravelMm > 125) {
    isValid = false;
    warning = `Adjuster travel (${adjusterTravelMm}mm) exceeds 125mm limit.`;
  }

  return {
    targetHeightCm: effectivePoleCm,
    poleHeightCm: effectivePoleCm,
    ceilingHeightCm: safeCeilingCm,
    cushionHeightCm,
    cushionPlacement,
    cappedAtMaxPoleHeight,
    baseStackMm,
    aPoleMm,
    bPoleMm,
    extensions,
    adjusterTravelMm,
    xJointCount,
    totalRigHeightMm: coreHeightMm + finalExtTotalMm + adjusterTravelMm + cushionHeightCm * 10,
    isValid,
    warning,
  };
}

export function generateBOM(config: PoleRigConfig): BOMSummary {
  const finish = POLE_FINISHES[config.finish];
  const heightSolution = calculateHeightSolution(
    config.ceilingHeightCm,
    config.mount,
    config.finish,
    config.poleHeightCm,
    config.cushionPlacement,
    config.ceilingType
  );
  const xpoleRes = resolveXPoleConfiguration(
    heightSolution.poleHeightCm * 10,
    config.finish,
    config.priceTier ?? 'retail'
  );

  const items: BOMLineItem[] = [];
  const finishLabel = getXPoleFinishLabel(config.finish, config.powderTone);
  const partSku = `XP-${xpoleRes.part.id.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}-${config.finish.slice(0, 3).toUpperCase()}-${config.diameterMm}`;
  const kitWeight = Number((finish.weightPerMeterKg * (heightSolution.poleHeightCm / 100) + 3.4).toFixed(2));

  items.push({
    sku: partSku,
    name: `X-POLE PX Build-a-Pole · ${xpoleRes.part.id} (${finishLabel} · ${config.diameterMm}mm)`,
    material: finish.alloy,
    quantity: 1,
    unitWeightKg: kitWeight,
    unitPriceUsd: xpoleRes.unitPriceUsd,
    totalPriceUsd: xpoleRes.unitPriceUsd,
  });

  // Always included hardware + X-Joint from official JSON
  for (const hw of xpoleRes.includedHardware) {
    items.push({
      sku: `INC-${hw.replace(/[^A-Za-z0-9]/g, '').toUpperCase()}`,
      name: `${hw} (Included in X-POLE PX Kit)`,
      material:
        hw === 'Mount' && config.ceilingType === 'vaulted'
          ? 'Vaulted/Slanted Articulating Mount'
          : 'Official X-POLE Hardware',
      quantity: 1,
      unitWeightKg: hw === 'X-Joint' ? 0.62 : 0.35,
      unitPriceUsd: 0,
      totalPriceUsd: 0,
    });
  }

  if (heightSolution.cushionHeightCm > 0) {
    const posCode = heightSolution.cushionPlacement === 'top' ? 'TOP' : 'BLW';
    const posLabel = heightSolution.cushionPlacement === 'top' ? 'Ceiling Top' : 'Floor Below';
    const cushionMeters = (heightSolution.cushionHeightCm / 100).toFixed(2);
    const cushionWeight = Number((1.6 + (heightSolution.cushionHeightCm / 100) * 4.2).toFixed(2));
    items.push({
      sku: `CSH-${posCode}-${heightSolution.cushionHeightCm}`,
      name: `Height Cushion Spacer (${cushionMeters}m · ${posLabel})`,
      material: 'High-Density Ribbed Elastomer Core + Load Caps',
      quantity: 1,
      unitWeightKg: cushionWeight,
      unitPriceUsd: 0,
      totalPriceUsd: 0,
    });
  }

  const totalPriceUsd = Number(items.reduce((acc, item) => acc + item.totalPriceUsd, 0).toFixed(2));
  const totalWeightKg = Number(
    items.reduce((acc, item) => acc + item.unitWeightKg * item.quantity, 0).toFixed(2)
  );

  return {
    items,
    totalPriceUsd,
    totalWeightKg,
    packedLengthCm: 108,
    packedBagsCount: 1,
    heightSolution,
  };
}

/**
 * Aggregates BOM across all poles configured in the studio, merging identical SKUs.
 */
export function generateMultiPoleBOM(
  poles: PoleInstance[],
  baseConfig: PoleRigConfig
): BOMSummary {
  if (poles.length <= 1) {
    const p = poles[0];
    return generateBOM(
      p
        ? {
            ...baseConfig,
            finish: p.finish,
            powderTone: p.powderTone,
            diameterMm: p.diameterMm,
            poleHeightCm: p.heightCm,
            cushionPlacement: p.cushionPlacement,
            isSpinning: p.isSpinning,
            spinRpm: p.spinRpm,
          }
        : baseConfig
    );
  }

  const merged = new Map<string, BOMLineItem>();
  let totalBags = 0;
  let maxPacked = 108;
  let primarySolution = calculateHeightSolution(
    baseConfig.ceilingHeightCm,
    baseConfig.mount,
    poles[0].finish,
    poles[0].heightCm,
    poles[0].cushionPlacement,
    baseConfig.ceilingType
  );

  poles.forEach((p, idx) => {
    const sub = generateBOM({
      ...baseConfig,
      finish: p.finish,
      powderTone: p.powderTone,
      diameterMm: p.diameterMm,
      poleHeightCm: p.heightCm,
      cushionPlacement: p.cushionPlacement,
      isSpinning: p.isSpinning,
      spinRpm: p.spinRpm,
    });
    if (idx === 0) primarySolution = sub.heightSolution;
    totalBags += sub.packedBagsCount;
    maxPacked = Math.max(maxPacked, sub.packedLengthCm);
    for (const item of sub.items) {
      const existing = merged.get(item.sku);
      if (existing) {
        existing.quantity += item.quantity;
        existing.totalPriceUsd += item.totalPriceUsd;
      } else {
        merged.set(item.sku, { ...item });
      }
    }
  });

  const items = Array.from(merged.values());
  const totalPriceUsd = items.reduce((acc, item) => acc + item.totalPriceUsd, 0);
  const totalWeightKg = Number(
    items.reduce((acc, item) => acc + item.unitWeightKg * item.quantity, 0).toFixed(2)
  );

  return {
    items,
    totalPriceUsd,
    totalWeightKg,
    packedLengthCm: maxPacked,
    packedBagsCount: totalBags,
    heightSolution: primarySolution,
  };
}

export function analyzeFloorClearance(
  roomWidthM: number,
  roomDepthM: number,
  _mountId?: BaseMountId,
  enforceMinClearance = true,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M
): ClearanceAnalysis {
  const minClearRadiusM = enforceMinClearance
    ? Math.max(DEV_MIN_WALL_CLEARANCE_M, clearanceRadiusM)
    : DEV_MIN_WALL_CLEARANCE_M;
  const availableRadiusM = Number((Math.min(roomWidthM, roomDepthM) / 2).toFixed(2));

  if (!enforceMinClearance) {
    return {
      roomWidthM,
      roomDepthM,
      minClearRadiusM,
      availableRadiusM,
      status: availableRadiusM >= 0.45 ? 'optimal' : 'caution',
      label: 'Dev Test (No Clearance)',
      recommendation: 'Dev testing mode: wall, pole, and obstacle clearance checks disabled.',
    };
  }

  if (availableRadiusM >= minClearRadiusM + 0.35) {
    return {
      roomWidthM,
      roomDepthM,
      minClearRadiusM,
      availableRadiusM,
      status: 'optimal',
      label: 'Clearance Optimal',
      recommendation: `${availableRadiusM.toFixed(2)}m radius clears walls safely.`,
    };
  }

  if (availableRadiusM >= minClearRadiusM) {
    return {
      roomWidthM,
      roomDepthM,
      minClearRadiusM,
      availableRadiusM,
      status: 'caution',
      label: 'Tight Clearance',
      recommendation: `Keep furniture outside ${minClearRadiusM.toFixed(2)}m perimeter.`,
    };
  }

  return {
    roomWidthM,
    roomDepthM,
    minClearRadiusM,
    availableRadiusM,
    status: 'restricted',
    label: 'Clearance Restricted',
    recommendation: `${availableRadiusM.toFixed(2)}m radius below ${minClearRadiusM.toFixed(2)}m safe envelope.`,
  };
}

export interface RoomPoleClearanceEvaluation {
  hasViolation: boolean;
  violatedPoleIds: string[];
  requiredRadiusM: number;
  minObservedWallDistM: number;
  message: string | null;
}

/**
 * Evaluates every pole in the room against strict X-POLE minimum wall clearance,
 * custom N-wall polygon edges, inter-pole separation, and room obstacles.
 * Poles are always kept visible; violating poles are flagged so their floor ring turns red
 * and a concise clearance notice is displayed.
 */
export function evaluateRoomPoleClearance(
  poles: Pick<PoleInstance, 'id' | 'x' | 'z'>[],
  roomWidthM: number,
  roomDepthM: number,
  clearanceRadiusM = MIN_WALL_CLEARANCE_M,
  roomPolygon?: RoomPoint2D[],
  obstacles: ClearanceObstacle[] = []
): RoomPoleClearanceEvaluation {
  const reqClearanceM = Math.max(MIN_WALL_CLEARANCE_M, clearanceRadiusM);
  const ringR = getClearanceRingRadiusM(reqClearanceM);
  const useCustomPoly =
    Boolean(roomPolygon && roomPolygon.length >= 4) &&
    !isDefaultRectangularRoom(roomWidthM, roomDepthM, roomPolygon);
  const halfW = roomWidthM * 0.5;
  const halfD = roomDepthM * 0.5;

  const violated: string[] = [];
  let minWallDistM = Infinity;
  let roomTooSmall = false;
  let wallViolation = false;
  let poleViolation = false;
  let obstacleViolation = false;

  // Minimum single-pole studio room requires width & depth >= 2 * clearance (12 ft for 6 ft clearance)
  if (!useCustomPoly && (roomWidthM < reqClearanceM * 2 - 0.02 || roomDepthM < reqClearanceM * 2 - 0.02)) {
    roomTooSmall = true;
  }

  for (let i = 0; i < poles.length; i++) {
    const p = poles[i];
    let bad = roomTooSmall;

    const wallDist =
      useCustomPoly && roomPolygon
        ? isPointInsidePolygon(p.x, p.z, roomPolygon)
          ? distanceToPolygonEdges(p.x, p.z, roomPolygon)
          : 0
        : Math.max(
            0,
            Math.min(halfW - Math.abs(p.x), halfD - Math.abs(p.z))
          );

    if (wallDist < minWallDistM) minWallDistM = wallDist;

    if (wallDist < ringR - 0.01) {
      bad = true;
      wallViolation = true;
    }

    for (let j = 0; j < poles.length; j++) {
      if (i === j) continue;
      if (Math.hypot(p.x - poles[j].x, p.z - poles[j].z) < reqClearanceM - 0.015) {
        bad = true;
        poleViolation = true;
      }
    }

    for (const obs of obstacles) {
      if (distanceToObstacleM(p.x, p.z, obs) < ringR - 0.01) {
        bad = true;
        obstacleViolation = true;
      }
    }

    if (bad) violated.push(p.id);
  }

  const hasViolation = violated.length > 0 || roomTooSmall;
  const reqFt = Math.round(reqClearanceM / FT_TO_M);
  const minRoomFt = reqFt * 2;
  let message: string | null = null;
  if (hasViolation) {
    if (roomTooSmall) {
      message = `Insufficient clearance — X-POLE requires at least ${minRoomFt} ft × ${minRoomFt} ft (${(reqClearanceM * 2).toFixed(2)} m) for ${reqFt} ft clearance.`;
    } else if (poleViolation) {
      message = `Poles too close — keep at least ${reqFt} ft (${reqClearanceM.toFixed(2)} m) center-to-center spacing.`;
    } else if (obstacleViolation) {
      message = `Object inside ${reqFt} ft (${reqClearanceM.toFixed(2)} m) diameter clearance zone.`;
    } else if (wallViolation) {
      message = `Wall too close (${Math.max(0, minWallDistM).toFixed(2)} m) — keep ${reqFt} ft clearance ring inside walls.`;
    }
  }

  return {
    hasViolation,
    violatedPoleIds: violated,
    requiredRadiusM: reqClearanceM,
    minObservedWallDistM: Number.isFinite(minWallDistM) ? Number(minWallDistM.toFixed(2)) : 0,
    message,
  };
}

export interface RoomCameraPose {
  pos: [number, number, number];
  target: [number, number, number];
}

/**
 * Computes a pulled-back architectural establishing shot that frames the entire
 * studio room model (floor, left slat wall, back mirror wall, ceiling, and poles).
 */
export function computeFullRoomCamera(
  roomWidthM: number,
  roomDepthM: number,
  ceilingHeightCm: number,
  isPortraitMobile = false,
  hasMultiplePoles = false
): RoomCameraPose {
  const H = ceilingHeightCm / 100;
  const span = Math.max(roomWidthM, roomDepthM);
  const multiBoost = hasMultiplePoles ? 0.55 : 0;
  const largeStudioLift = span > 8.5 ? (span - 8.5) * 0.28 : 0;

  if (isPortraitMobile) {
    const dist = Math.max(7.2, span * 1.54 + H * 0.42 + multiBoost);
    const az = 0.25;
    return {
      pos: [
        Number((Math.sin(az) * dist).toFixed(3)),
        Number((H * 0.56 + largeStudioLift * 0.9).toFixed(3)),
        Number((Math.cos(az) * dist).toFixed(3)),
      ],
      target: [0, Number((H * 0.28).toFixed(3)), 0],
    };
  }

  const dist = Math.max(6.4, span * 1.42 + H * 0.42 + multiBoost);
  const az = 0.42;
  return {
    pos: [
      Number((Math.sin(az) * dist).toFixed(3)),
      Number((H * 0.58 + largeStudioLift).toFixed(3)),
      Number((Math.cos(az) * dist).toFixed(3)),
    ],
    target: [0, Number((H * 0.22).toFixed(3)), 0],
  };
}

/**
 * Computes a smooth 360-degree interior orbit camera position around (poleX, poleZ)
 * that is mathematically guaranteed to stay strictly INSIDE the studio walls
 * (never clipping behind the back wall at z = -D/2 or left wall at x = -W/2)
 * and safely beneath the flat or vaulted ceiling.
 */
export function computeInRoomOrbitPosition(
  angleRad: number,
  poleX: number,
  poleZ: number,
  roomWidthM: number,
  roomDepthM: number,
  ceilingHeightM: number,
  elapsedSec: number,
  desiredRadius = 2.25,
  isVaulted = false,
  vaultAngleDeg = 0
): {
  x: number;
  y: number;
  z: number;
  bounds: { xMin: number; xMax: number; zMin: number; zMax: number; yMin: number; yMax: number };
} {
  const wallPad = Math.min(0.45, Math.min(roomWidthM, roomDepthM) * 0.24);
  const openEdgePad = Math.min(0.24, Math.min(roomWidthM, roomDepthM) * 0.14);

  const xMin = -roomWidthM / 2 + wallPad;
  const xMax = roomWidthM / 2 - openEdgePad;
  const zMin = -roomDepthM / 2 + wallPad;
  const zMax = roomDepthM / 2 - openEdgePad;

  const anchorX = Math.max(xMin + 0.05, Math.min(xMax - 0.05, poleX));
  const anchorZ = Math.max(zMin + 0.05, Math.min(zMax - 0.05, poleZ));

  const dx = Math.sin(angleRad);
  const dz = Math.cos(angleRad);

  let rMax = desiredRadius;
  if (dx < -1e-5) rMax = Math.min(rMax, (xMin - anchorX) / dx);
  if (dx > 1e-5) rMax = Math.min(rMax, (xMax - anchorX) / dx);
  if (dz < -1e-5) rMax = Math.min(rMax, (zMin - anchorZ) / dz);
  if (dz > 1e-5) rMax = Math.min(rMax, (zMax - anchorZ) / dz);

  const r = Math.max(0.35, Math.min(desiredRadius, rMax));
  const x = Math.max(xMin, Math.min(xMax, anchorX + dx * r));
  const z = Math.max(zMin, Math.min(zMax, anchorZ + dz * r));

  // Respect vaulted roof eave height so orbit never clips sloped soffit
  const localCeilingY = computeVaultedCeilingHeightAtX(
    ceilingHeightM,
    roomWidthM,
    isVaulted ? 'vaulted' : 'flat',
    vaultAngleDeg,
    x
  );
  const yMin = 0.45;
  const yMax = Math.max(0.95, localCeilingY - 0.34);
  const rawY = ceilingHeightM * 0.45 + Math.sin(elapsedSec * 0.65) * 0.24;
  const y = Math.max(yMin, Math.min(yMax, rawY));

  return {
    x,
    y,
    z,
    bounds: { xMin, xMax, zMin, zMax, yMin, yMax },
  };
}

export function computeAssemblyOffsets(
  assemblyProgress: number,
  explodedFactor: number,
  timeSec: number
): AssemblyPartOffsets {
  const p = Math.max(0, Math.min(1, assemblyProgress));
  const e = Math.max(0, Math.min(1, explodedFactor));

  const stepFloat = p * 7;
  const activeStepIndex = Math.min(6, Math.max(0, Math.floor(stepFloat === 7 ? 6 : stepFloat)));

  const seat = (startStep: number, endStep: number): number => {
    const t = Math.max(0, Math.min(1, (stepFloat - startStep) / (endStep - startStep)));
    return 1 - Math.pow(1 - t, 3);
  };

  const s1 = seat(0, 1);
  const s2 = seat(1, 2);
  const s3 = seat(2, 3);
  const s4 = seat(3, 4);
  const s5 = seat(4, 5);
  const s6 = seat(5, 6);
  const s7 = seat(6, 7);

  const basePlateY = (1 - s1) * 0.14;
  const bearingHubY = (1 - s2) * 0.24 + e * 0.12;
  const lockPinOffset = (1 - s2) * 0.065 + e * 0.045;
  const lowerTubeY = (1 - s3) * 0.34 + e * 0.24;
  const xJointY = (1 - s4) * 0.48 + e * 0.38;
  const upperTubeY = (1 - s5) * 0.62 + e * 0.52;
  const extensionY = (1 - s5) * 0.74 + e * 0.66;
  const adjusterRodY = (1 - s6) * 0.82 + e * 0.78;
  const topMountY = (1 - s6) * 0.92 + e * 0.9;
  const coverSleeveY = (1 - s7) * -0.18 - e * 0.1;

  const stepFrac = stepFloat - Math.floor(stepFloat);
  const wrenchAngleRad = timeSec * 2.4 + stepFrac * Math.PI * 4;

  const jointNormalizedHeights = [0.02, 0.055, 0.12, 0.44, 0.68, 0.94, 0.9];
  const activeJointNormalizedY = jointNormalizedHeights[activeStepIndex] ?? 0.5;

  return {
    basePlateY,
    bearingHubY,
    lockPinOffset,
    lowerTubeY,
    xJointY,
    upperTubeY,
    extensionY,
    adjusterRodY,
    topMountY,
    coverSleeveY,
    activeStepIndex,
    wrenchAngleRad,
    activeJointNormalizedY,
  };
}

export function isDarkLighting(preset: LightingPreset): boolean {
  return preset !== 'studio-daylight';
}

export function formatHeightMetricAndImperial(cm: number): string {
  const meters = (cm / 100).toFixed(2);
  const totalInches = Math.round(cm / 2.54);
  const feet = Math.floor(totalInches / 12);
  const inches = totalInches % 12;
  return `${meters}m (${feet}′${inches}″)`;
}

export function exportBOMToCSV(bom: BOMSummary, config: PoleRigConfig): string {
  const header = [
    'SKU',
    'Component',
    'Material',
    'Qty',
    'Unit Weight (kg)',
    'Unit Price (USD)',
    'Line Total (USD)',
  ];
  const rows = bom.items.map((item) => [
    item.sku,
    `"${item.name.replace(/"/g, '""')}"`,
    `"${item.material.replace(/"/g, '""')}"`,
    String(item.quantity),
    item.unitWeightKg.toFixed(2),
    item.unitPriceUsd.toFixed(2),
    item.totalPriceUsd.toFixed(2),
  ]);

  const ceilingDesc =
    config.ceilingType === 'vaulted'
      ? `Tilted / Vaulted ${config.vaultAngleDeg}°`
      : 'Flat';
  const meta = [
    `# AxisPole Studio Bill of Materials`,
    `# Configuration: ${POLE_FINISHES[config.finish].name} | ${config.diameterMm}mm | ${BASE_MOUNTS[config.mount].name} | ${ceilingDesc} Ceiling ${formatHeightMetricAndImperial(config.ceilingHeightCm)}`,
    `# Total Weight: ${bom.totalWeightKg} kg | Total Price: $${bom.totalPriceUsd.toFixed(2)} USD`,
    header.join(','),
    ...rows.map((r) => r.join(',')),
  ];

  return meta.join('\n');
}
