import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clampPointInsidePolygon,
  clipPolygonToXBand,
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

test('computeMaxPolesForRoom calculates exact official X-POLE capacity at 6ft (1.8288m) clearance', () => {
  const FT = 0.3048;
  const SIX_FT = 6 * FT;

  // Small room below 2 * 6ft (12ft / 3.6576m): 0 compliant poles
  const tiny = computeMaxPolesForRoom(3.2, 3.2, SIX_FT);
  assert.equal(tiny.maxPoles, 0);

  // Single-pole room 4.0m × 4.0m
  const small = computeMaxPolesForRoom(4.0, 4.0, SIX_FT);
  assert.equal(small.maxPoles, 1);

  // Official X-POLE benchmark: 30 ft × 30 ft @ 6 ft clearance = exact 16 poles (4 × 4)
  const studio30 = computeMaxPolesForRoom(30 * FT, 30 * FT, SIX_FT);
  assert.equal(studio30.maxPoles, 16);

  // Official X-POLE benchmark: 60 ft × 60 ft @ 6 ft clearance = exact 81 poles (9 × 9)
  const studio60 = computeMaxPolesForRoom(60 * FT, 60 * FT, SIX_FT);
  assert.equal(studio60.maxPoles, 81);

  // 10.5m × 10.5m studio fits 16 poles orthogonally (4 non-overlapping 2C spacing)
  const medium = computeMaxPolesForRoom(10.5, 10.5, SIX_FT);
  assert.ok(medium.maxPoles >= 16, `10.5m square studio should fit >= 16 poles, got ${medium.maxPoles}`);
  assert.equal(medium.maxPolesNonOverlapping, 4);

  // 20.0m × 20.0m commercial studio capped cleanly at 64 when maxStudioCap=64
  const large = computeMaxPolesForRoom(20.0, 20.0, SIX_FT, undefined, 64);
  assert.equal(large.maxPoles, 64);
  assert.equal(large.maxPolesNonOverlapping, 25);

  // Octagon 10m × 10m has fewer poles than square 10m × 10m
  const oct = generateRoomPolygon(8, 10.0, 10.0, 'octagon-8');
  const octCap = computeMaxPolesForRoom(10.0, 10.0, SIX_FT, oct, 64);
  assert.ok(octCap.maxPoles >= 8 && octCap.maxPoles <= 16);

  // 100ft × 100ft (30.48m × 30.48m) studio hits default 100 studio cap cleanly
  const mega = computeMaxPolesForRoom(30.48, 30.48, SIX_FT);
  assert.equal(mega.maxPoles, 100);
});

test('movePolygonEdge supports stretching up to 100ft (30.48m) and clipPolygonToXBand slices multi-wall vaulted bays cleanly', () => {
  const bigRect = generateRoomPolygon(4, 28.0, 28.0, 'rect-4');
  const stretched = movePolygonEdge(bigRect, 1, 2.0, 0, 30.48);
  assert.ok(stretched, 'Should allow stretching to 30.0m within 30.48m max');
  const overMax = movePolygonEdge(bigRect, 1, 4.0, 0, 30.48);
  assert.ok(overMax, 'Stretching against 100 ft limit should clamp smoothly');
  const overBounds = computePolygonBounds(overMax);
  assert.ok(overBounds.widthM <= 30.48 + 1e-3, `Clamped width ${overBounds.widthM} must not exceed 30.48m`);

  // Clip an octagon across 3 equal X bands and verify sum of band areas equals total area
  const oct = generateRoomPolygon(8, 12.0, 12.0, 'octagon-8');
  const totalArea = computePolygonAreaSqM(oct);
  const band1 = clipPolygonToXBand(oct, -6.0, -2.0);
  const band2 = clipPolygonToXBand(oct, -2.0, 2.0);
  const band3 = clipPolygonToXBand(oct, 2.0, 6.0);
  assert.ok(band1.length >= 3 && band2.length >= 3 && band3.length >= 3);
  const sumArea =
    computePolygonAreaSqM(band1) +
    computePolygonAreaSqM(band2) +
    computePolygonAreaSqM(band3);
  assert.ok(Math.abs(sumArea - totalArea) < 0.05, `Clipped bay sum (${sumArea}) should equal octagon area (${totalArea})`);
});

