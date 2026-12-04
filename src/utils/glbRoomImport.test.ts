import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGlbRoomNormalization,
  formatGlbDisplayName,
  MAX_GLB_FILE_BYTES,
  rotateGlbRoomScene,
  validateGlbFile,
} from './glbRoomImport';
import type { RoomReplicaScene } from '../types/pole';

test('validateGlbFile accepts .glb and .gltf and rejects unsupported or empty files', () => {
  assert.equal(validateGlbFile('living-room.glb', 1024).ok, true);
  assert.equal(validateGlbFile('STUDIO_SCAN.GLTF', 5120).ok, true);
  assert.equal(validateGlbFile('photo.jpg', 1024).ok, false);
  assert.equal(validateGlbFile('empty.glb', 0).ok, false);
  assert.equal(validateGlbFile('huge.glb', MAX_GLB_FILE_BYTES + 1).ok, false);
});

test('computeGlbRoomNormalization centers X/Z and grounds floor at Y=0 for meter-scale scans', () => {
  const norm = computeGlbRoomNormalization(
    { x: 1.0, y: -0.35, z: 2.0 },
    { x: 5.0, y: 2.45, z: 5.5 }
  );

  assert.equal(norm.detectedUnit, 'm');
  assert.equal(norm.scaleFactor, 1);
  assert.deepEqual(norm.rawSizeM, [4, 2.8, 3.5]);
  // Center X = 3.0 => offset X = -3.0; minY = -0.35 => offset Y = +0.35; center Z = 3.75 => offset Z = -3.75
  assert.deepEqual(norm.offset, [-3, 0.35, -3.75]);
  assert.equal(norm.roomWidthM, 4);
  assert.equal(norm.roomDepthM, 3.5);
  assert.equal(norm.ceilingHeightCm, 280);
});

test('computeGlbRoomNormalization auto-detects centimeter and millimeter exports', () => {
  const cmNorm = computeGlbRoomNormalization(
    { x: -200, y: 0, z: -150 },
    { x: 200, y: 260, z: 150 }
  );
  assert.equal(cmNorm.detectedUnit, 'cm');
  assert.equal(cmNorm.scaleFactor, 0.01);
  assert.equal(cmNorm.roomWidthM, 4);
  assert.equal(cmNorm.roomDepthM, 3);
  assert.equal(cmNorm.ceilingHeightCm, 260);

  const mmNorm = computeGlbRoomNormalization(
    { x: 0, y: 0, z: 0 },
    { x: 4200, y: 2900, z: 3600 }
  );
  assert.equal(mmNorm.detectedUnit, 'mm');
  assert.equal(mmNorm.scaleFactor, 0.001);
  assert.equal(mmNorm.roomWidthM, 4.2);
  assert.equal(mmNorm.roomDepthM, 3.6);
  assert.equal(mmNorm.ceilingHeightCm, 290);
});

test('computeGlbRoomNormalization clamps extreme dimensions and uses fallback ceiling for flat floor-only meshes', () => {
  const norm = computeGlbRoomNormalization(
    { x: 0, y: 0, z: 0 },
    { x: 0.9, y: 0.2, z: 18.0 },
    0,
    274
  );
  assert.equal(norm.roomWidthM, 1.8);
  assert.equal(norm.roomDepthM, 12.0);
  assert.equal(norm.ceilingHeightCm, 274);
});

test('rotateGlbRoomScene rotates by 90 degree increments and swaps width & depth cleanly', () => {
  const baseScene: RoomReplicaScene = {
    roomType: 'Imported 3D Room (.glb)',
    summary: 'test',
    capturedAt: '2026-01-01T00:00:00.000Z',
    roomWidthM: 4.5,
    roomDepthM: 3.2,
    ceilingHeightCm: 280,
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
    glbRoom: {
      id: 'glb-1',
      fileName: 'studio.glb',
      fileSizeBytes: 1024,
      scaleFactor: 1,
      offset: [0, 0, 0],
      rotationDeg: 0,
      rawSizeM: [4.5, 2.8, 3.2],
      meshCount: 4,
      detectedUnit: 'm',
    },
  };

  const r90 = rotateGlbRoomScene(baseScene, 90);
  assert.equal(r90.glbRoom?.rotationDeg, 90);
  assert.equal(r90.roomWidthM, 3.2);
  assert.equal(r90.roomDepthM, 4.5);

  const r180 = rotateGlbRoomScene(r90, 90);
  assert.equal(r180.glbRoom?.rotationDeg, 180);
  assert.equal(r180.roomWidthM, 4.5);
  assert.equal(r180.roomDepthM, 3.2);

  const r270 = rotateGlbRoomScene(r180, 90);
  assert.equal(r270.glbRoom?.rotationDeg, 270);
  assert.equal(r270.roomWidthM, 3.2);
  assert.equal(r270.roomDepthM, 4.5);

  const r360 = rotateGlbRoomScene(r270, 90);
  assert.equal(r360.glbRoom?.rotationDeg, 0);
  assert.equal(r360.roomWidthM, 4.5);
  assert.equal(r360.roomDepthM, 3.2);
});

test('formatGlbDisplayName strips extension and truncates long names neatly', () => {
  assert.equal(formatGlbDisplayName('my-studio.glb'), 'my-studio');
  assert.equal(
    formatGlbDisplayName('very_long_polycam_room_scan_export_final.glb', 16),
    'very_long_polyc…'
  );
});
