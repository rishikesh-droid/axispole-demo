import type { RoomWallSlotId, WallCaptureOrientation } from '../types/pole';

export interface CompassReading {
  /** Normalized heading in [0, 360) clockwise from North (or relative reference) */
  headingDeg: number;
  /** Camera vertical tilt in degrees (0 = upright level, + = looking up, - = looking down) */
  pitchDeg: number;
  /** Camera roll in degrees */
  rollDeg: number;
  /** Whether heading is true/magnetic north ('compass') or relative gyro ('gyro') */
  source: 'compass' | 'gyro';
}

export interface DeviceOrientationEventLike {
  alpha: number | null;
  beta: number | null;
  gamma: number | null;
  absolute?: boolean;
  webkitCompassHeading?: number;
}

export interface WallDirectionMatch {
  slot: RoomWallSlotId;
  /** Signed angle from this wall's ideal direction (-45..+45 deg) */
  offsetFromIdealDeg: number;
  /** Relative heading [0, 360) from Back Wall reference */
  relativeDeg: number;
  /** True when user is facing within +/-14 degrees of the wall normal */
  aligned: boolean;
  /** Short human turn guidance (e.g. "Aligned", "Turn 12° right") */
  guidance: string;
}

const IDEAL_SLOT_HEADING_DEG: Record<RoomWallSlotId, number> = {
  back: 0,
  right: 90,
  front: 180,
  left: 270,
};

/**
 * Normalizes any degree angle cleanly into [0, 360).
 */
export function normalizeHeadingDeg(deg: number): number {
  if (!Number.isFinite(deg)) return 0;
  return ((deg % 360) + 360) % 360;
}

/**
 * Returns the shortest signed angular turn from `fromDeg` to `toDeg` in (-180, +180].
 * Positive = turn clockwise (to the right); Negative = turn counter-clockwise (to the left).
 */
export function signedAngleDeltaDeg(fromDeg: number, toDeg: number): number {
  const diff = normalizeHeadingDeg(toDeg - fromDeg);
  return diff > 180 ? diff - 360 : diff;
}

/**
 * Returns the ideal relative yaw angle in degrees for a wall slot (0, 90, 180, 270).
 */
export function getIdealSlotHeadingDeg(slot: RoomWallSlotId): number {
  return IDEAL_SLOT_HEADING_DEG[slot];
}

/**
 * Maps a live compass heading relative to a reference Back Wall heading onto the exact room wall
 * the user is currently facing, along with signed alignment deviation and turn guidance.
 */
export function headingToWallSlot(
  headingDeg: number,
  referenceHeadingDeg: number
): WallDirectionMatch {
  const relativeDeg = normalizeHeadingDeg(headingDeg - referenceHeadingDeg);

  let slot: RoomWallSlotId;
  if (relativeDeg >= 315 || relativeDeg < 45) {
    slot = 'back';
  } else if (relativeDeg >= 45 && relativeDeg < 135) {
    slot = 'right';
  } else if (relativeDeg >= 135 && relativeDeg < 225) {
    slot = 'front';
  } else {
    slot = 'left';
  }

  const ideal = IDEAL_SLOT_HEADING_DEG[slot];
  const offsetFromIdealDeg = Number(signedAngleDeltaDeg(ideal, relativeDeg).toFixed(1));
  const absOff = Math.abs(offsetFromIdealDeg);
  const aligned = absOff <= 14;

  let guidance = 'Aligned';
  if (!aligned) {
    // If offset > 0, user turned slightly past ideal to the right -> nudge left
    guidance =
      offsetFromIdealDeg > 0
        ? `Turn ${Math.round(absOff)}° left`
        : `Turn ${Math.round(absOff)}° right`;
  }

  return {
    slot,
    offsetFromIdealDeg,
    relativeDeg: Number(relativeDeg.toFixed(1)),
    aligned,
    guidance,
  };
}

/**
 * Computes live turn instruction from current heading toward a specific target wall slot.
 */
export function getTurnGuidanceForTargetSlot(
  currentHeadingDeg: number,
  referenceHeadingDeg: number,
  targetSlot: RoomWallSlotId
): { deltaDeg: number; aligned: boolean; label: string } {
  const targetWorldHeading = normalizeHeadingDeg(
    referenceHeadingDeg + IDEAL_SLOT_HEADING_DEG[targetSlot]
  );
  const deltaDeg = Number(signedAngleDeltaDeg(currentHeadingDeg, targetWorldHeading).toFixed(1));
  const abs = Math.abs(deltaDeg);
  if (abs <= 12) {
    return { deltaDeg, aligned: true, label: 'Aimed at wall' };
  }
  const dir = deltaDeg > 0 ? 'right' : 'left';
  return {
    deltaDeg,
    aligned: false,
    label: `Turn ${Math.round(abs)}° ${dir}`,
  };
}

/**
 * Extracts normalized clockwise compass heading [0, 360), camera pitch, and camera roll
 * from a browser DeviceOrientationEvent (iOS webkitCompassHeading + Android absolute alpha).
 */
export function extractCompassReading(
  event: DeviceOrientationEventLike,
  screenOrientationAngle = 0
): CompassReading | null {
  let headingDeg: number | null = null;
  let source: 'compass' | 'gyro' = 'gyro';

  if (
    typeof event.webkitCompassHeading === 'number' &&
    Number.isFinite(event.webkitCompassHeading) &&
    event.webkitCompassHeading >= 0
  ) {
    headingDeg = normalizeHeadingDeg(event.webkitCompassHeading + screenOrientationAngle);
    source = 'compass';
  } else if (typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
    // W3C alpha increases counter-clockwise; clockwise compass heading is (360 - alpha)
    headingDeg = normalizeHeadingDeg(360 - event.alpha + screenOrientationAngle);
    source = event.absolute ? 'compass' : 'gyro';
  }

  if (headingDeg === null) return null;

  // When holding a phone upright in portrait facing a wall, beta ≈ 90° -> camera pitch ≈ 0°
  const rawBeta = typeof event.beta === 'number' && Number.isFinite(event.beta) ? event.beta : 90;
  const rawGamma =
    typeof event.gamma === 'number' && Number.isFinite(event.gamma) ? event.gamma : 0;

  const pitchDeg = Number(Math.max(-35, Math.min(35, rawBeta - 90)).toFixed(1));
  const rollDeg = Number(Math.max(-35, Math.min(35, rawGamma)).toFixed(1));

  return {
    headingDeg: Number(headingDeg.toFixed(1)),
    pitchDeg,
    rollDeg,
    source,
  };
}

/**
 * Converts a live CompassReading into persisted WallCaptureOrientation metadata.
 */
export function toWallCaptureOrientation(
  reading: CompassReading | null
): WallCaptureOrientation {
  if (!reading) {
    return {
      headingDeg: null,
      pitchDeg: 0,
      rollDeg: 0,
      source: 'estimated',
    };
  }
  return {
    headingDeg: reading.headingDeg,
    pitchDeg: reading.pitchDeg,
    rollDeg: reading.rollDeg,
    source: reading.source,
  };
}

/**
 * Detects whether iOS 13+ requires an explicit user-gesture permission prompt for DeviceOrientationEvent.
 */
export function needsIOSCompassPermission(): boolean {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
    return false;
  }
  const DOE = DeviceOrientationEvent as unknown as {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  return typeof DOE.requestPermission === 'function';
}

/**
 * Requests compass/orientation permission on iOS Safari (returns 'granted' immediately on Android/desktop).
 */
export async function requestCompassPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof window === 'undefined' || typeof DeviceOrientationEvent === 'undefined') {
    return 'unsupported';
  }
  const DOE = DeviceOrientationEvent as unknown as {
    requestPermission?: () => Promise<'granted' | 'denied'>;
  };
  if (typeof DOE.requestPermission === 'function') {
    try {
      const res = await DOE.requestPermission();
      return res === 'granted' ? 'granted' : 'denied';
    } catch {
      return 'denied';
    }
  }
  return 'granted';
}
