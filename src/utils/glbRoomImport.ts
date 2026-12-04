import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { GlbRoomData, RoomReplicaScene } from '../types/pole';

export const MAX_GLB_FILE_BYTES = 150 * 1024 * 1024; // 150 MB

export interface Vec3Tuple {
  x: number;
  y: number;
  z: number;
}

export interface GlbNormalizationResult {
  detectedUnit: 'm' | 'cm' | 'mm';
  scaleFactor: number;
  /** Offset applied AFTER scaling so the model's X/Z center sits at 0 and minY rests flush at Y=0 */
  offset: [number, number, number];
  /** Unrotated scaled bounding size in meters [widthX, heightY, depthZ] */
  rawSizeM: [number, number, number];
  /** Rotated & clamped configurator room width in meters */
  roomWidthM: number;
  /** Rotated & clamped configurator room depth in meters */
  roomDepthM: number;
  /** Clamped configurator ceiling height in centimeters */
  ceilingHeightCm: number;
}

export interface GlbValidationResult {
  ok: boolean;
  error?: string;
}

/**
 * Validate uploaded 3D room file extension and size before parsing.
 */
export function validateGlbFile(fileName: string, fileSizeBytes: number): GlbValidationResult {
  const lower = fileName.trim().toLowerCase();
  if (!lower.endsWith('.glb') && !lower.endsWith('.gltf')) {
    return {
      ok: false,
      error: 'Please select a .glb or .gltf 3D room file (e.g. exported from Polycam, Metaroom, World Labs, or Blender).',
    };
  }
  if (fileSizeBytes <= 0) {
    return {
      ok: false,
      error: 'The selected 3D file is empty.',
    };
  }
  if (fileSizeBytes > MAX_GLB_FILE_BYTES) {
    return {
      ok: false,
      error: 'File is larger than 150 MB. Please export a slightly smaller .glb mesh and try again.',
    };
  }
  return { ok: true };
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Pure architectural normalization for an imported GLB room's bounding box:
 * - Auto-detects meters vs centimeters vs millimeters based on raw extent.
 * - Computes centering/grounding offset so X/Z center is at (0, 0) and floor sits flush at Y = 0.
 * - Maps rotated dimensions to safe X-POLE configurator bounds (W/D: 1.8m..12m, Ceiling: 214cm..434cm).
 */
export function computeGlbRoomNormalization(
  rawMin: Vec3Tuple,
  rawMax: Vec3Tuple,
  rotationDeg: 0 | 90 | 180 | 270 = 0,
  fallbackCeilingCm = 274
): GlbNormalizationResult {
  const dx = Math.max(0.001, rawMax.x - rawMin.x);
  const dy = Math.max(0.001, rawMax.y - rawMin.y);
  const dz = Math.max(0.001, rawMax.z - rawMin.z);
  const maxDim = Math.max(dx, dy, dz);

  let detectedUnit: 'm' | 'cm' | 'mm' = 'm';
  let scaleFactor = 1;

  if (maxDim > 450) {
    // Millimeters (e.g., a 4000mm x 3500mm x 2700mm CAD export)
    detectedUnit = 'mm';
    scaleFactor = 0.001;
  } else if (maxDim > 45) {
    // Centimeters (e.g., a 400cm x 350cm x 270cm scan)
    detectedUnit = 'cm';
    scaleFactor = 0.01;
  }

  const sizeX = dx * scaleFactor;
  const sizeY = dy * scaleFactor;
  const sizeZ = dz * scaleFactor;

  const centerX = ((rawMin.x + rawMax.x) * 0.5) * scaleFactor;
  const centerZ = ((rawMin.z + rawMax.z) * 0.5) * scaleFactor;
  const minYScaled = rawMin.y * scaleFactor;

  const offset: [number, number, number] = [
    round2(-centerX),
    round2(-minYScaled),
    round2(-centerZ),
  ];

  const isSwapped = rotationDeg === 90 || rotationDeg === 270;
  const orientedW = isSwapped ? sizeZ : sizeX;
  const orientedD = isSwapped ? sizeX : sizeZ;

  // Use real height when plausible (1.8m..6.5m), else gracefully fall back to current room ceiling
  const rawCeilingCm = sizeY >= 1.8 && sizeY <= 6.5 ? Math.round(sizeY * 100) : fallbackCeilingCm;
  const ceilingHeightCm = clamp(rawCeilingCm, 214, 434);

  return {
    detectedUnit,
    scaleFactor,
    offset,
    rawSizeM: [round2(sizeX), round2(sizeY), round2(sizeZ)],
    roomWidthM: round2(clamp(orientedW, 1.8, 12.0)),
    roomDepthM: round2(clamp(orientedD, 1.8, 12.0)),
    ceilingHeightCm,
  };
}

/**
 * Pure helper to rotate an imported GLB room replica by +/-90° increments,
 * cleanly swapping roomWidthM and roomDepthM so 3D dimension arrows and 2D Floor Plan stay synced.
 */
export function rotateGlbRoomScene(
  scene: RoomReplicaScene,
  deltaDeg: 90 | -90 = 90
): RoomReplicaScene {
  if (!scene.glbRoom) return scene;
  const nextDeg = ((((scene.glbRoom.rotationDeg + deltaDeg) % 360) + 360) % 360) as
    | 0
    | 90
    | 180
    | 270;
  const isSwapped = nextDeg === 90 || nextDeg === 270;
  const [rawW, , rawD] = scene.glbRoom.rawSizeM;
  const nextW = round2(clamp(isSwapped ? rawD : rawW, 1.8, 12.0));
  const nextD = round2(clamp(isSwapped ? rawW : rawD, 1.8, 12.0));

  return {
    ...scene,
    roomWidthM: nextW,
    roomDepthM: nextD,
    glbRoom: {
      ...scene.glbRoom,
      rotationDeg: nextDeg,
    },
  };
}

/**
 * Truncate long filenames neatly for the floating HUD pill.
 */
export function formatGlbDisplayName(fileName: string, maxLen = 22): string {
  const cleaned = fileName.replace(/\.(glb|gltf)$/i, '').trim() || 'Imported Room';
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 1)}…`;
}

// ============================================================================
// Client-side GLB scene cache & disposal (keeps 3D mounting synchronous on frame 0)
// ============================================================================

const GLB_SCENE_CACHE = new Map<string, THREE.Group>();
const MAX_CACHED_GLB_SCENES = 2;

function disposeThreeObjectResources(root: THREE.Object3D): void {
  root.traverse((node) => {
    if (
      node instanceof THREE.Mesh ||
      node instanceof THREE.Line ||
      node instanceof THREE.LineSegments ||
      node instanceof THREE.Points
    ) {
      node.geometry?.dispose();
      const mats = Array.isArray(node.material) ? node.material : [node.material];
      for (const m of mats) {
        if (!m) continue;
        // Dispose any bound textures on standard/basic/physical materials
        const matAny = m as unknown as Record<string, unknown>;
        for (const key of [
          'map',
          'normalMap',
          'roughnessMap',
          'metalnessMap',
          'aoMap',
          'emissiveMap',
          'bumpMap',
          'alphaMap',
        ]) {
          const tex = matAny[key];
          if (tex instanceof THREE.Texture) {
            tex.dispose();
          }
        }
        m.dispose();
      }
    }
  });
}

export function getCachedGlbRoomGroup(id: string): THREE.Group | null {
  return GLB_SCENE_CACHE.get(id) ?? null;
}

export function clearGlbRoomCache(keepId?: string): void {
  for (const [id, group] of GLB_SCENE_CACHE.entries()) {
    if (keepId && id === keepId) continue;
    disposeThreeObjectResources(group);
    GLB_SCENE_CACHE.delete(id);
  }
}

function storeCachedGlbRoomGroup(id: string, group: THREE.Group): void {
  if (GLB_SCENE_CACHE.size >= MAX_CACHED_GLB_SCENES) {
    const oldestKey = GLB_SCENE_CACHE.keys().next().value;
    if (oldestKey && oldestKey !== id) {
      const oldGroup = GLB_SCENE_CACHE.get(oldestKey);
      if (oldGroup) disposeThreeObjectResources(oldGroup);
      GLB_SCENE_CACHE.delete(oldestKey);
    }
  }
  GLB_SCENE_CACHE.set(id, group);
}

/**
 * Parse a user-selected .glb or .gltf File directly in the browser via Three.js GLTFLoader,
 * compute normalized architectural bounds, cache the parsed Three.js scene for synchronous mounting,
 * and return a ready-to-render RoomReplicaScene.
 */
export async function importGlbRoomFile(
  file: File,
  fallbackCeilingCm = 274
): Promise<RoomReplicaScene> {
  const validation = validateGlbFile(file.name, file.size);
  if (!validation.ok) {
    throw new Error(validation.error ?? 'Invalid 3D room file.');
  }

  const buffer = await file.arrayBuffer();
  const loader = new GLTFLoader();

  const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
    try {
      loader.parse(
        buffer,
        '',
        (result) => resolve(result),
        (err) => {
          const msg = err instanceof Error ? err.message : String(err ?? 'Unknown parse error');
          if (/draco|KHR_draco_mesh_compression/i.test(msg)) {
            reject(
              new Error(
                'This .glb uses Draco compression. Please re-export as an uncompressed .glb (or standard glTF binary) and try again.'
              )
            );
            return;
          }
          reject(new Error(`Could not read 3D model: ${msg}`));
        }
      );
    } catch (syncErr) {
      reject(
        syncErr instanceof Error
          ? syncErr
          : new Error('Failed to parse 3D .glb file.')
      );
    }
  });

  const modelRoot = gltf.scene;
  modelRoot.updateMatrixWorld(true);

  let meshCount = 0;
  modelRoot.traverse((child) => {
    if (child instanceof THREE.Mesh) {
      meshCount++;
      // Room scans receive soft pole shadows; avoid self-shadow acne on scanned room walls
      child.castShadow = false;
      child.receiveShadow = true;

      const mats = Array.isArray(child.material) ? child.material : [child.material];
      for (const m of mats) {
        if (!m) continue;
        // Many scanned room walls (Polycam/RoomPlan/World Labs) have inward normals — DoubleSide ensures walls stay solid from exterior 3/4 orbit views too
        m.side = THREE.DoubleSide;
        if ('envMapIntensity' in m && typeof (m as THREE.MeshStandardMaterial).envMapIntensity === 'number') {
          (m as THREE.MeshStandardMaterial).envMapIntensity = 0.72;
        }
        m.needsUpdate = true;
      }
    }
  });

  if (meshCount === 0) {
    disposeThreeObjectResources(modelRoot);
    throw new Error('This .glb file does not contain any 3D mesh geometry.');
  }

  const box = new THREE.Box3().setFromObject(modelRoot);
  if (box.isEmpty() || !Number.isFinite(box.min.x) || !Number.isFinite(box.max.x)) {
    disposeThreeObjectResources(modelRoot);
    throw new Error('Could not measure valid 3D bounds in this .glb file.');
  }

  const norm = computeGlbRoomNormalization(
    { x: box.min.x, y: box.min.y, z: box.min.z },
    { x: box.max.x, y: box.max.y, z: box.max.z },
    0,
    fallbackCeilingCm
  );

  const id = `glb-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  storeCachedGlbRoomGroup(id, modelRoot);

  const glbRoom: GlbRoomData = {
    id,
    fileName: file.name,
    fileSizeBytes: file.size,
    scaleFactor: norm.scaleFactor,
    offset: norm.offset,
    rotationDeg: 0,
    rawSizeM: norm.rawSizeM,
    meshCount,
    detectedUnit: norm.detectedUnit,
  };

  const nowIso = new Date().toISOString();

  return {
    roomType: 'Imported 3D Room (.glb)',
    summary: `Imported ${file.name} (${norm.roomWidthM.toFixed(2)}m × ${norm.roomDepthM.toFixed(2)}m × ${(norm.ceilingHeightCm / 100).toFixed(2)}m, ${meshCount} meshes).`,
    capturedAt: nowIso,
    roomWidthM: norm.roomWidthM,
    roomDepthM: norm.roomDepthM,
    ceilingHeightCm: norm.ceilingHeightCm,
    floorMaterial: 'wood-light',
    floorColor: '#cfc6b8',
    wallColor: '#ece9e2',
    accentWallColor: '#dcd6cc',
    ceilingColor: '#f4f3ef',
    trimColor: '#e5e2dc',
    lightingMood: 'neutral',
    objects: [],
    visibleObjectCount: 0,
    inferredObjectCount: 0,
    floorAccuracyPct: 99,
    ceilingAccuracyPct: 99,
    overallAccuracyPct: 99,
    glbRoom,
  };
}
