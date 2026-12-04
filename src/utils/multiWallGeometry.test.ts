import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPointInsidePolygon,
  computeRoomPolygonLayout,
  generateSampleWallRgba,
  getActiveCaptureSlots,
  getClockwisePerimeterSlots,
  isWallSegmentVisibleInViewMode,
  mapWallAnchoredObjectsToRoom,
} from './multiWallGeometry.ts';
import { estimateMultiWallDimensions } from './fourWallReconstructor.ts';

describe('multiWallGeometry', () => {
  it('generates exact closed 4-wall rectangle and 5..8 wall cyclic polygons with inward normals', () => {
    // 4-wall rectangle
    const rectSlots = getClockwisePerimeterSlots(4);
    const rect = computeRoomPolygonLayout(rectSlots, [4.0, 3.0, 4.0, 3.0]);
    assert.equal(rect.vertices.length, 4);
    assert.equal(rect.edges.length, 4);
    assert.equal(rect.roomWidthM, 4.0);
    assert.equal(rect.roomDepthM, 3.0);
    // Wall 0 ('back') normal must point inward (+Z)
    assert.equal(rect.edges[0].normalX, 0);
    assert.equal(rect.edges[0].normalZ, 1);

    // 5-wall pentagon, 6-wall hexagon, 8-wall octagon
    for (const wallCount of [5, 6, 8]) {
      const slots = getClockwisePerimeterSlots(wallCount);
      const lengths = slots.map((_, idx) => 2.6 + (idx % 2) * 0.45);
      const poly = computeRoomPolygonLayout(slots, lengths);
      assert.equal(poly.vertices.length, wallCount);
      assert.equal(poly.edges.length, wallCount);
      assert.ok(poly.roomWidthM >= 1.5 && poly.roomWidthM <= 10.5);
      assert.ok(poly.roomDepthM >= 1.5 && poly.roomDepthM <= 10.5);

      // Verify watertight closed loop: edge i end === edge (i+1) start
      for (let i = 0; i < wallCount; i++) {
        const cur = poly.edges[i];
        const next = poly.edges[(i + 1) % wallCount];
        assert.ok(Math.hypot(cur.endX - next.startX, cur.endZ - next.startZ) < 1e-3);
        // Verify inward normal points toward origin (0, 0)
        const dotToCenter = (0 - cur.centerX) * cur.normalX + (0 - cur.centerZ) * cur.normalZ;
        assert.ok(dotToCenter > 0.5, `wall ${i} normal must point inward for ${wallCount}-gon`);
      }
    }
  });

  it('produces balanced room dimensions when only 1 wall photo is provided', () => {
    const oneWall = estimateMultiWallDimensions({ back: 1.45 }, 4, 274, {
      back: {
        tl: { u: 0.1, v: 0.12 },
        tr: { u: 0.9, v: 0.12 },
        br: { u: 0.9, v: 0.88 },
        bl: { u: 0.1, v: 0.88 },
        confidence: 0.88,
        source: 'cv-auto',
      },
    });
    assert.ok(oneWall.roomWidthM >= 2.2 && oneWall.roomWidthM <= 6.5);
    assert.ok(oneWall.roomDepthM >= 2.4 && oneWall.roomDepthM <= 5.2);
    assert.equal(oneWall.layout.edges.length, 4);
    assert.equal(getActiveCaptureSlots(5).length, 5);
  });

  it('filters polygon walls cleanly across cutaway view modes', () => {
    const slots = getClockwisePerimeterSlots(5);
    const poly = computeRoomPolygonLayout(slots, [3.2, 2.8, 2.5, 3.0, 2.8]);
    const fullVisible = poly.edges.filter((e) => isWallSegmentVisibleInViewMode(e, 'full', 5));
    const frontOpenVisible = poly.edges.filter((e) =>
      isWallSegmentVisibleInViewMode(e, 'front-open', 5)
    );
    assert.equal(fullVisible.length, 5);
    assert.ok(
      frontOpenVisible.length >= 3 && frontOpenVisible.length < 5,
      `expected front-open cutaway on 5-wall room to hide rear wall(s), got ${frontOpenVisible.length}/5`
    );
  });

  it('generates cohesive architectural sample wall buffers matching ambient wall tone', () => {
    const warmRgba = generateSampleWallRgba(64, 48, '#e8d8c8');
    assert.equal(warmRgba.length, 64 * 48 * 4);
    // Mid-wall pixel should be warm (R > B) and fully opaque
    const mid = (24 * 64 + 32) * 4;
    assert.ok(warmRgba[mid] > warmRgba[mid + 2]);
    assert.equal(warmRgba[mid + 3], 255);
  });

  it('projects wall-anchored AI objects into world coordinates, deduplicates corners, and clamps inside polygon', () => {
    const slots = getClockwisePerimeterSlots(5);
    const poly = computeRoomPolygonLayout(slots, [3.6, 3.0, 2.4, 3.4, 3.0]);

    const objects = mapWallAnchoredObjectsToRoom(
      [
        {
          wallIndex: 0,
          type: 'sofa',
          label: 'Lounge Sofa',
          alongWallFrac: 0.5,
          distanceFromWallM: 0.48,
          widthM: 1.8,
          depthM: 0.85,
          heightM: 0.82,
          primaryColor: '#5c6b73',
          secondaryColor: '#d9d4cc',
          confidence: 0.91,
        },
        {
          // Duplicate corner view of the same sofa with lower confidence
          wallIndex: 0,
          type: 'sofa',
          label: 'Sofa Duplicate',
          alongWallFrac: 0.52,
          distanceFromWallM: 0.5,
          widthM: 1.75,
          depthM: 0.82,
          heightM: 0.8,
          primaryColor: '#5c6b73',
          secondaryColor: '#d9d4cc',
          confidence: 0.68,
        },
        {
          // Flat wall openings should be skipped on photo walls
          wallIndex: 1,
          type: 'window',
          label: 'Glass Window',
          alongWallFrac: 0.5,
          distanceFromWallM: 0.05,
          widthM: 1.2,
          depthM: 0.08,
          heightM: 1.3,
          primaryColor: '#ffffff',
          secondaryColor: '#a8d5f2',
          confidence: 0.95,
        },
        {
          wallIndex: 2,
          type: 'plant',
          label: 'Corner Plant',
          alongWallFrac: 0.45,
          distanceFromWallM: 0.35,
          widthM: 0.42,
          depthM: 0.42,
          heightM: 1.45,
          primaryColor: '#3d6b42',
          secondaryColor: '#d4c8b8',
          confidence: 0.86,
        },
      ],
      poly.edges,
      274
    );

    assert.equal(objects.length, 2, 'should keep 1 deduped sofa + 1 plant and skip window');
    assert.equal(objects[0].type, 'sofa');
    assert.equal(objects[1].type, 'plant');

    // Verify clamped coordinates sit strictly inside all 5 polygon walls
    for (const obj of objects) {
      const clamped = clampPointInsidePolygon(obj.x, obj.z, poly.edges, 0.02);
      assert.ok(Math.hypot(clamped.x - obj.x, clamped.z - obj.z) < 0.05);
    }
  });
});
