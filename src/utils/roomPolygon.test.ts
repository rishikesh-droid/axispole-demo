import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPointInsidePolygon,
  computeMaxPolesForRoom,
  computePolygonAreaSqM,
  computePolygonBounds,
  distanceToPolygonEdges,
  findDeepestInteriorPoint,
  generateRoomPolygon,
  getPolygonEdges,
  isDefaultRectangularRoom,
  isPointInsidePolygon,
  movePolygonEdge,
  movePolygonVertex,
  recenterPolygon,
} from './roomPolygon';

test('generateRoomPolygon produces 4 through 10 valid clockwise polygons matching room bounds', () => {
  for (let walls = 4; walls <= 10; walls++) {
    const poly = generateRoomPolygon(walls, 6.0, 5.0);
    assert.equal(poly.length, walls);
    const bounds = computePolygonBounds(poly);
    assert.ok(Math.abs(bounds.widthM - 6.0) < 0.05, `${walls}-wall width should match 6m`);
    assert.ok(Math.abs(bounds.depthM - 5.0) < 0.05, `${walls}-wall depth should match 5m`);
    assert.equal(isPointInsidePolygon(0, 0, poly), true, `center should be inside ${walls}-wall room`);
  }
});

test('isDefaultRectangularRoom distinguishes standard 4-wall rect from custom/N-wall shapes', () => {
  const rect = generateRoomPolygon(4, 5.4, 5.2, 'rect-4');
  assert.equal(isDefaultRectangularRoom(5.4, 5.2, rect), true);

  const lShape = generateRoomPolygon(6, 6.0, 6.0, 'l-shape-6');
  assert.equal(isDefaultRectangularRoom(6.0, 6.0, lShape), false);

  const oct = generateRoomPolygon(8, 6.0, 6.0, 'octagon-8');
  assert.equal(isDefaultRectangularRoom(6.0, 6.0, oct), false);

  const stretched = movePolygonVertex(rect, 1, 3.6, -2.6, 20.0);
  assert.ok(stretched);
  assert.equal(isDefaultRectangularRoom(5.4, 5.2, stretched), false);
});

test('L-shape 6-wall polygon has accurate reduced area and excludes notch cutout', () => {
  const lPoly = generateRoomPolygon(6, 6.0, 6.0, 'l-shape-6');
  assert.equal(lPoly.length, 6);
  const area = computePolygonAreaSqM(lPoly);
  assert.ok(area > 22 && area < 34, `L-shape area should be less than 36 m², got ${area}`);
  // Notch corner at front-right (+2.4, +2.4) should be outside
  assert.equal(isPointInsidePolygon(2.4, 2.4, lPoly), false);
  // Left wing (-1.5, 0) should be inside
  assert.equal(isPointInsidePolygon(-1.5, 0, lPoly), true);
});

test('movePolygonEdge stretches wall cleanly along outward normal and updates dimensions', () => {
  const rect = generateRoomPolygon(4, 5.0, 5.0, 'rect-4');
  const edges = getPolygonEdges(rect);
  // Edge 1 is right wall (+X), outward normal is (+1, 0)
  assert.ok(edges[1].outwardNormalX > 0.9);
  const stretched = movePolygonEdge(rect, 1, 1.5, 0, 20.0);
  assert.ok(stretched, 'Stretching right wall outward should succeed');
  const rec = recenterPolygon(stretched);
  assert.ok(Math.abs(rec.widthM - 6.5) < 0.05, `Expected width 6.5m, got ${rec.widthM}`);
  assert.ok(Math.abs(rec.depthM - 5.0) < 0.05, `Expected depth 5.0m, got ${rec.depthM}`);
});

test('movePolygonVertex rejects self-intersecting or collapsed room shapes', () => {
  const rect = generateRoomPolygon(4, 5.0, 5.0, 'rect-4');
  // Trying to drag top-left corner diagonally past bottom-right should be rejected
  const invalid = movePolygonVertex(rect, 0, 4.0, 4.0, 20.0);
  assert.equal(invalid, null);

  // Valid drag widening top-left corner outward succeeds
  const valid = movePolygonVertex(rect, 0, -3.4, -3.2, 20.0);
  assert.ok(valid);
  assert.equal(valid.length, 4);
});

test('clampPointInsidePolygon keeps pole inside custom L-shape and reports distance', () => {
  const lPoly = generateRoomPolygon(6, 6.0, 6.0, 'l-shape-6');
  const clamped = clampPointInsidePolygon(2.6, 2.6, lPoly, 0.25);
  assert.equal(clamped.clamped, true);
  assert.equal(isPointInsidePolygon(clamped.x, clamped.z, lPoly), true);
  assert.ok(distanceToPolygonEdges(clamped.x, clamped.z, lPoly) >= 0.2);

  const deep = findDeepestInteriorPoint(lPoly);
  assert.equal(isPointInsidePolygon(deep.x, deep.z, lPoly), true);
  assert.ok(deep.inscribedRadiusM > 1.2);
});

test('computeMaxPolesForRoom calculates exact capacity at X-POLE 6ft (1.83m) clearance', () => {
  // Small room below 2 * 1.83m (3.66m): 0 compliant poles
  const tiny = computeMaxPolesForRoom(3.2, 3.2, 1.83);
  assert.equal(tiny.maxPoles, 0);

  // Single-pole room 4.0m × 4.0m
  const small = computeMaxPolesForRoom(4.0, 4.0, 1.83);
  assert.equal(small.maxPoles, 1);

  // Previous 10.5m × 10.5m studio (4 orthogonal, 6 staggered hex non-overlapping)
  const medium = computeMaxPolesForRoom(10.5, 10.5, 1.83);
  assert.ok(medium.maxPoles >= 16, `10.5m square studio should fit >= 16 poles, got ${medium.maxPoles}`);
  assert.equal(medium.maxPolesNonOverlapping, 6);

  // Expanded 20.0m × 20.0m commercial studio (25 orthogonal, 27 staggered hex non-overlapping)
  const large = computeMaxPolesForRoom(20.0, 20.0, 1.83, undefined, 64);
  assert.equal(large.maxPoles, 64);
  assert.equal(large.maxPolesNonOverlapping, 27);

  // Octagon 10m × 10m has fewer poles than square 10m × 10m
  const oct = generateRoomPolygon(8, 10.0, 10.0, 'octagon-8');
  const octCap = computeMaxPolesForRoom(10.0, 10.0, 1.83, oct, 64);
  assert.ok(octCap.maxPoles >= 8 && octCap.maxPoles <= 16);
});
