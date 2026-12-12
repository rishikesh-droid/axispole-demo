import * as THREE from 'three';
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js';
import type {
  BaseMountId,
  ClearanceAnalysis,
  EnvironmentPreset,
  LightingPreset,
  PoleRigConfig,
  ReplicaRenderMode,
  RoomReplicaScene,
  RoomWallViewMode,
} from '../types/pole';
import {
  analyzeFloorClearance,
  computeEffectiveVaultRad,
  getWallClearanceMarginM,
} from '../utils/poleConfig';
import {
  getPolygonEdges,
  isDefaultRectangularRoom,
} from '../utils/roomPolygon';
import { formatFeetInches } from '../data/xpoleCatalog';
import type { ProceduralTextureSet } from './proceduralTextures';
import { createRoomReplicaRig } from './roomReplicaBuilder';

export interface FloorPoleMarker {
  x: number;
  z: number;
  mount: BaseMountId;
  isSelected: boolean;
  hasClearanceViolation?: boolean;
}

export interface EnvironmentRigHandle {
  group: THREE.Group;
  update: (
    config: PoleRigConfig,
    arTransparentMode: boolean,
    renderer: THREE.WebGLRenderer,
    poleMarkers?: FloorPoleMarker[],
    dragBoundaryState?: { active: boolean; hitWall: boolean; activeMount: BaseMountId },
    roomReplica?: RoomReplicaScene | null,
    showInferredObjects?: boolean,
    replicaRenderMode?: ReplicaRenderMode,
    showReplicaDimensions?: boolean,
    replicaWallViewMode?: RoomWallViewMode
  ) => void;
  dispose: () => void;
}

export function createEnvironmentRig(
  scene: THREE.Scene,
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  onAssetLoaded?: () => void
): EnvironmentRigHandle {
  const group = new THREE.Group();
  group.name = 'AxisPole_StudioEnvironment';

  // --- LIGHTING RIG (1 Primary Shadow Caster + Fill + Rim + Neon / Spotlights) ---
  const hemiLight = new THREE.HemisphereLight(0xe6effc, 0x9c9286, 0.72);
  scene.add(hemiLight);

  // Main key directional light (primary shadow caster for Studio Daylight)
  const keyLight = new THREE.DirectionalLight(0xfff5e6, 1.55);
  keyLight.position.set(3.2, 5.6, 3.8);
  keyLight.castShadow = !isSoftwareGl;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 0.5;
  keyLight.shadow.camera.far = 16;
  keyLight.shadow.camera.left = -3.8;
  keyLight.shadow.camera.right = 3.8;
  keyLight.shadow.camera.top = 5.8;
  keyLight.shadow.camera.bottom = -0.8;
  keyLight.shadow.bias = -0.0005;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);

  // Dedicated Professional Spotlight (overhead theatrical cone onto pole & stage)
  const proSpotLight = new THREE.SpotLight(0xfff1d6, 0, 12, Math.PI / 5.5, 0.48, 1.3);
  proSpotLight.position.set(1.1, 3.4, 1.35);
  proSpotLight.target.position.set(0, 1.15, 0);
  proSpotLight.castShadow = false; // Keep 1 shadow caster budget; keyLight handles crisp shadows
  scene.add(proSpotLight);
  scene.add(proSpotLight.target);

  // Back rim directional light to sculpt pole silhouette
  const rimLight = new THREE.DirectionalLight(0xcbe0ff, 0.95);
  rimLight.position.set(-2.8, 3.2, -3.2);
  scene.add(rimLight);

  // Soft front-overhead fill light so zooming out or viewing large studios never darkens walls/floor
  const fillLight = new THREE.DirectionalLight(0xf6f9ff, 0.8);
  fillLight.position.set(-1.8, 5.2, 5.6);
  scene.add(fillLight);

  // Dual architectural neon accent PointLights (left violet-magenta, right electric cyan)
  const neonLeftLight = new THREE.PointLight(0xd946ef, 0, 14.0, 1.35);
  const neonRightLight = new THREE.PointLight(0x22d3ee, 0, 14.0, 1.35);
  const neonCoveLight = new THREE.PointLight(0x818cf8, 0, 15.0, 1.4);
  scene.add(neonLeftLight, neonRightLight, neonCoveLight);

  // Softbox RectAreaLights on GPU devices for clean vertical specular streaks on brass/steel
  let softboxLeft: THREE.RectAreaLight | null = null;
  let softboxRight: THREE.RectAreaLight | null = null;
  if (!isSoftwareGl) {
    RectAreaLightUniformsLib.init();
    softboxLeft = new THREE.RectAreaLight(0xfff8ee, 1.8, 1.1, 2.5);
    softboxLeft.position.set(-2.1, 1.5, 1.4);
    softboxLeft.lookAt(0, 1.35, 0);
    scene.add(softboxLeft);

    softboxRight = new THREE.RectAreaLight(0xdbeafe, 1.4, 1.1, 2.5);
    softboxRight.position.set(2.2, 1.5, 1.1);
    softboxRight.lookAt(0, 1.35, 0);
    scene.add(softboxRight);
  }

  // --- ARCHITECTURAL MATERIALS ---
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.studioWoodAlbedo,
    bumpMap: textures.woodBump,
    bumpScale: 0.0045,
    roughness: 0.42,
    metalness: 0.04,
  });

  const wallMat = new THREE.MeshStandardMaterial({
    color: 0x24262e,
    roughness: 0.85,
    metalness: 0.02,
  });

  const leftWallMat = new THREE.MeshStandardMaterial({
    color: 0x24262e,
    roughness: 0.85,
    metalness: 0.02,
  });

  const upperWallMat = new THREE.MeshStandardMaterial({
    color: 0x54585e,
    roughness: 0.86,
    metalness: 0.02,
  });

  const ceilingSoffitMat = new THREE.MeshStandardMaterial({
    color: 0x1d1f26,
    roughness: 0.88,
    metalness: 0.02,
  });

  const baseboardMat = new THREE.MeshStandardMaterial({
    color: 0x181a20,
    roughness: 0.52,
    metalness: 0.12,
  });

  const woodSlatMat = new THREE.MeshStandardMaterial({
    color: 0x6f5138,
    roughness: 0.64,
    metalness: 0.03,
  });

  const trackMetalMat = new THREE.MeshStandardMaterial({
    color: 0x17191e,
    metalness: 0.78,
    roughness: 0.3,
  });

  const mirrorGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0xcbd5e1,
    metalness: 0.92,
    roughness: 0.05,
    envMapIntensity: 1.35,
  });

  // Emissive architectural neon tube materials (dynamically tinted by LightingPreset)
  const neonTubeLeftMat = new THREE.MeshStandardMaterial({
    color: 0xf5d0fe,
    emissive: 0xd946ef,
    emissiveIntensity: 2.8,
    roughness: 0.15,
    metalness: 0.0,
  });

  const neonTubeRightMat = new THREE.MeshStandardMaterial({
    color: 0xcffafe,
    emissive: 0x22d3ee,
    emissiveIntensity: 2.8,
    roughness: 0.15,
    metalness: 0.0,
  });

  const neonCoveMat = new THREE.MeshStandardMaterial({
    color: 0xe0e7ff,
    emissive: 0x818cf8,
    emissiveIntensity: 2.2,
    roughness: 0.2,
    metalness: 0.0,
  });

  const spotLensMat = new THREE.MeshStandardMaterial({
    color: 0xfff8e7,
    emissive: 0xffe4b5,
    emissiveIntensity: 2.4,
    roughness: 0.1,
  });

  const contactShadowMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
  });

  const clearanceRingMat = new THREE.MeshBasicMaterial({
    map: textures.clearanceRing,
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.72,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const clearanceRingAlertMat = new THREE.MeshBasicMaterial({
    map: textures.clearanceRing,
    color: 0xef4444,
    transparent: true,
    opacity: 0.9,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  const apronMat = new THREE.MeshStandardMaterial({
    color: 0x111217,
    roughness: 0.95,
    metalness: 0.0,
  });

  // --- FLOOR & SURROUND ---
  const floorMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), floorMat);
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.receiveShadow = true;
  group.add(floorMesh);

  const apronMesh = new THREE.Mesh(new THREE.PlaneGeometry(34, 34), apronMat);
  apronMesh.rotation.x = -Math.PI / 2;
  apronMesh.position.y = -0.025;
  group.add(apronMesh);

  // --- OFFICIAL X-POLE STUDIO BRANDING (Floor Decal + Architectural Wall Signage) ---
  const LOGO_ASPECT = 120 / 38;
  const floorBrandMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    roughness: 0.46,
    metalness: 0.03,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const floorBrandMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), floorBrandMat);
  floorBrandMesh.name = 'XPole_FloorBranding';
  floorBrandMesh.rotation.x = -Math.PI / 2;
  floorBrandMesh.position.y = 0.006;
  floorBrandMesh.visible = false;
  group.add(floorBrandMesh);

  const wallBrandMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0,
    roughness: 0.42,
    metalness: 0.04,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const wallBrandMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), wallBrandMat);
  wallBrandMesh.name = 'XPole_WallBranding';
  wallBrandMesh.visible = false;
  group.add(wallBrandMesh);

  let brandTexLight: THREE.CanvasTexture | null = null;
  let brandTexDarkWall: THREE.CanvasTexture | null = null;
  let brandReady = false;
  let lastWallIsDark = true;
  let shouldShowFloorBrand = false;
  let shouldShowWallBrand = false;

  function applyBrandLightingStyle(isDarkWall: boolean): void {
    lastWallIsDark = isDarkWall;
    if (!brandReady || !brandTexLight || !brandTexDarkWall) return;

    floorBrandMat.map = brandTexLight;
    floorBrandMat.emissive.setHex(isDarkWall ? 0xffffff : 0x000000);
    floorBrandMat.emissiveMap = isDarkWall ? brandTexLight : null;
    floorBrandMat.emissiveIntensity = isDarkWall ? 0.24 : 0;
    floorBrandMat.opacity = isDarkWall ? 0.86 : 0.9;
    floorBrandMat.needsUpdate = true;

    const activeWallTex = isDarkWall ? brandTexDarkWall : brandTexLight;
    wallBrandMat.map = activeWallTex;
    wallBrandMat.emissive.setHex(isDarkWall ? 0xffffff : 0x000000);
    wallBrandMat.emissiveMap = isDarkWall ? activeWallTex : null;
    wallBrandMat.emissiveIntensity = isDarkWall ? 0.68 : 0;
    wallBrandMat.opacity = 0.96;
    wallBrandMat.needsUpdate = true;
  }

  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const logoImg = new Image();
    logoImg.crossOrigin = 'anonymous';
    logoImg.onload = () => {
      const cw = 960;
      const ch = Math.round(cw / LOGO_ASPECT);

      // High-res crisp version for light surfaces (wood floor & daylight white wall)
      const cLight = document.createElement('canvas');
      cLight.width = cw;
      cLight.height = ch;
      const ctxL = cLight.getContext('2d');
      if (ctxL) {
        ctxL.imageSmoothingEnabled = true;
        ctxL.imageSmoothingQuality = 'high';
        ctxL.drawImage(logoImg, 0, 0, cw, ch);
      }
      brandTexLight = new THREE.CanvasTexture(cLight);
      brandTexLight.colorSpace = THREE.SRGBColorSpace;
      brandTexLight.generateMipmaps = true;
      brandTexLight.minFilter = THREE.LinearMipmapLinearFilter;
      brandTexLight.magFilter = THREE.LinearFilter;
      brandTexLight.anisotropy = isSoftwareGl ? 2 : 8;

      // High-contrast version for dark studio walls (keeps official purple X-POLE vibrant, lifts dark tagline to crisp silver-white)
      const cDark = document.createElement('canvas');
      cDark.width = cw;
      cDark.height = ch;
      const ctxD = cDark.getContext('2d');
      if (ctxD) {
        ctxD.imageSmoothingEnabled = true;
        ctxD.imageSmoothingQuality = 'high';
        ctxD.drawImage(logoImg, 0, 0, cw, ch);
        const imgData = ctxD.getImageData(0, 0, cw, ch);
        const d = imgData.data;
        for (let i = 0; i < d.length; i += 4) {
          const a = d[i + 3];
          if (a < 16) continue;
          const r = d[i];
          const g = d[i + 1];
          const b = d[i + 2];
          // Neutral dark gray/black pixels (tagline & ® mark) -> luminous architectural off-white
          const chroma = Math.max(r, g, b) - Math.min(r, g, b);
          if (chroma < 26 && r < 140) {
            d[i] = 240;
            d[i + 1] = 242;
            d[i + 2] = 250;
          } else {
            // Gently brighten the official X-POLE purple for crisp legibility on charcoal walls
            d[i] = Math.min(255, Math.round(r * 1.28 + 26));
            d[i + 1] = Math.min(255, Math.round(g * 1.2 + 16));
            d[i + 2] = Math.min(255, Math.round(b * 1.3 + 28));
          }
        }
        ctxD.putImageData(imgData, 0, 0);
      }
      brandTexDarkWall = new THREE.CanvasTexture(cDark);
      brandTexDarkWall.colorSpace = THREE.SRGBColorSpace;
      brandTexDarkWall.generateMipmaps = true;
      brandTexDarkWall.minFilter = THREE.LinearMipmapLinearFilter;
      brandTexDarkWall.magFilter = THREE.LinearFilter;
      brandTexDarkWall.anisotropy = isSoftwareGl ? 2 : 8;

      brandReady = true;
      applyBrandLightingStyle(lastWallIsDark);
      floorBrandMesh.visible = shouldShowFloorBrand;
      wallBrandMesh.visible = shouldShowWallBrand;
      onAssetLoaded?.();
    };
    logoImg.src = '/assets/aistudio/logo-xpole-removebg-preview_fe7bd6d2.png';
  }

  // Dynamically pooled floor contact shadows & clearance rings (grows lazily as poles are added)
  const shadowPool: THREE.Mesh[] = [];
  const clearancePool: THREE.Mesh[] = [];
  const selectionRingMat = new THREE.MeshBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
  });
  const selectionRingMesh = new THREE.Mesh(
    new THREE.RingGeometry(0.165, 0.2, 40),
    selectionRingMat
  );
  selectionRingMesh.rotation.x = -Math.PI / 2;
  selectionRingMesh.position.y = 0.012;
  selectionRingMesh.visible = false;
  group.add(selectionRingMesh);

  function ensureFloorMarkerPools(neededCount: number): void {
    while (shadowPool.length < neededCount) {
      const sh = new THREE.Mesh(new THREE.CircleGeometry(0.54, 32), contactShadowMat);
      sh.rotation.x = -Math.PI / 2;
      sh.position.y = 0.004;
      sh.visible = false;
      group.add(sh);
      shadowPool.push(sh);

      const cr = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), clearanceRingMat);
      cr.rotation.x = -Math.PI / 2;
      cr.position.y = 0.018;
      cr.visible = false;
      group.add(cr);
      clearancePool.push(cr);
    }
  }
  ensureFloorMarkerPools(2);

  // Safe floor drag perimeter outline (shown cleanly while dragging a pole to visualize min wall clearance)
  const boundaryLineMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.85,
  });
  const boundaryPoints = [
    new THREE.Vector3(-0.5, 0.02, -0.5),
    new THREE.Vector3(0.5, 0.02, -0.5),
    new THREE.Vector3(0.5, 0.02, 0.5),
    new THREE.Vector3(-0.5, 0.02, 0.5),
    new THREE.Vector3(-0.5, 0.02, -0.5),
  ];
  const boundaryLine = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints(boundaryPoints),
    boundaryLineMat
  );
  boundaryLine.visible = false;
  group.add(boundaryLine);

  // --- ARCHITECTURAL ENCLOSURE (Back Gable Wall + Left Wall + Sloped/Flat Ceiling Soffit) ---
  const backWallGeo = new THREE.BoxGeometry(1, 1, 0.12);
  const backWallOrigPos = new Float32Array(
    (backWallGeo.attributes.position as THREE.BufferAttribute).array
  );
  const backWall = new THREE.Mesh(backWallGeo, wallMat);
  backWall.receiveShadow = true;
  const upperWallBand = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 0.014), upperWallMat);
  upperWallBand.receiveShadow = true;
  upperWallBand.visible = false;
  const leftWall = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1, 1), leftWallMat);
  leftWall.receiveShadow = true;
  const backBaseboard = new THREE.Mesh(new THREE.BoxGeometry(1, 0.085, 0.025), baseboardMat);
  const leftBaseboard = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.085, 1), baseboardMat);
  group.add(backWall, upperWallBand, leftWall, backBaseboard, leftBaseboard);

  // Recessed Architectural Ceiling Soffit + Structural Joist Header (cleanly integrated, pitches cleanly for vaulted mounts!)
  const ceilingSlab = new THREE.Mesh(new THREE.BoxGeometry(1, 0.08, 1), ceilingSoffitMat);
  const ceilingBeam = new THREE.Mesh(new THREE.BoxGeometry(1, 0.055, 0.14), woodSlatMat);
  group.add(ceilingSlab, ceilingBeam);

  // Overhead Perimeter LED Cove Strips (back wall & left wall ceiling junction)
  const coveBarBack = new THREE.Mesh(new THREE.BoxGeometry(1, 0.018, 0.022), neonCoveMat);
  const coveBarLeft = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.018, 1), neonCoveMat);
  group.add(coveBarBack, coveBarLeft);

  // Overhead Black Aluminum Track Lighting Rail with 3 Articulated Studio Spotlight Cans
  const trackRigGroup = new THREE.Group();
  const trackRail = new THREE.Mesh(new THREE.BoxGeometry(2.1, 0.028, 0.042), trackMetalMat);
  trackRigGroup.add(trackRail);

  for (const tx of [-0.78, 0, 0.78]) {
    const canGroup = new THREE.Group();
    canGroup.position.set(tx, -0.065, 0);
    canGroup.rotation.x = 0.42;
    canGroup.rotation.z = tx * -0.25;

    const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.055, 10), trackMetalMat);
    stem.position.y = 0.045;
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.04, 0.095, 18), trackMetalMat);
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.031, 16), spotLensMat);
    lens.rotation.x = Math.PI / 2;
    lens.position.y = -0.049;

    canGroup.add(stem, housing, lens);
    trackRigGroup.add(canGroup);
  }
  group.add(trackRigGroup);

  // --- STUDIO ARCHITECTURAL FEATURE WALL (Fluted Acoustic Slats + Full-Height Mirror + Vertical Neon LED Bars) ---
  const studioFeatureGroup = new THREE.Group();

  // Left-wall fluted acoustic wood slat panel (instanced for zero draw-call bloat!)
  const slatCount = 24;
  const slatGeo = new THREE.BoxGeometry(0.024, 1, 0.032);
  const slatInstanced = new THREE.InstancedMesh(slatGeo, woodSlatMat, slatCount);
  slatInstanced.frustumCulled = false;
  studioFeatureGroup.add(slatInstanced);

  // Full-height frameless studio mirror panel on back wall with anodized trim
  const mirrorGroup = new THREE.Group();
  const mirrorFrame = new THREE.Mesh(new THREE.BoxGeometry(2.48, 2.24, 0.026), trackMetalMat);
  const mirrorGlass = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 2.16), mirrorGlassMat);
  mirrorGlass.position.z = 0.015;

  // Dual vertical architectural neon light bars flanking the studio mirror
  const neonBarLeft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 2.22, 14),
    neonTubeLeftMat
  );
  neonBarLeft.position.set(-1.34, 0, 0.028);

  const neonBarRight = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, 2.22, 14),
    neonTubeRightMat
  );
  neonBarRight.position.set(1.34, 0, 0.028);

  // Sleek anodized channel brackets holding neon tubes
  const neonChannelL = new THREE.Mesh(new THREE.BoxGeometry(0.03, 2.26, 0.018), trackMetalMat);
  neonChannelL.position.set(-1.34, 0, 0.012);
  const neonChannelR = neonChannelL.clone();
  neonChannelR.position.x = 1.34;

  // Wall-mounted warm oak studio ballet barre across mirror lower third
  const barreRod = new THREE.Mesh(new THREE.CylinderGeometry(0.017, 0.017, 2.36, 16), woodSlatMat);
  barreRod.rotation.z = Math.PI / 2;
  barreRod.position.set(0, -0.18, 0.13);
  const barreBrkL = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.036, 0.12), trackMetalMat);
  barreBrkL.position.set(-0.9, -0.18, 0.068);
  const barreBrkR = barreBrkL.clone();
  barreBrkR.position.x = 0.9;

  mirrorGroup.add(
    mirrorFrame,
    mirrorGlass,
    neonChannelL,
    neonChannelR,
    neonBarLeft,
    neonBarRight,
    barreRod,
    barreBrkL,
    barreBrkR
  );
  studioFeatureGroup.add(mirrorGroup);

  // Floor perimeter architectural LED wash strip along back baseboard
  const floorNeonStrip = new THREE.Mesh(new THREE.BoxGeometry(2.68, 0.014, 0.016), neonTubeRightMat);
  studioFeatureGroup.add(floorNeonStrip);

  group.add(studioFeatureGroup);

  // --- CUSTOM MULTI-WALL POLYGON ARCHITECTURAL ROOM (5–10 walls or user-dragged corners) ---
  const customPolyGroup = new THREE.Group();
  customPolyGroup.name = 'XPole_CustomPolygonRoom';
  customPolyGroup.visible = false;
  group.add(customPolyGroup);

  const polyWallMat = new THREE.MeshStandardMaterial({
    color: 0xdcd9d1,
    roughness: 0.84,
    metalness: 0.02,
    side: THREE.FrontSide,
  });
  const polyCeilingMat = new THREE.MeshStandardMaterial({
    color: 0xe5e2da,
    roughness: 0.88,
    metalness: 0.02,
    side: THREE.FrontSide,
  });
  const polyFloorMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.studioWoodAlbedo,
    bumpMap: textures.woodBump,
    bumpScale: 0.0045,
    roughness: 0.44,
    metalness: 0.04,
    side: THREE.DoubleSide,
  });
  const polyOutlineMat = new THREE.LineBasicMaterial({
    color: 0x6d28d9,
    transparent: true,
    opacity: 0.38,
  });
  let customPolyKey = '';

  function clearCustomPolyGroup(): void {
    while (customPolyGroup.children.length > 0) {
      const child = customPolyGroup.children[0];
      customPolyGroup.remove(child);
      if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
        child.geometry.dispose();
      }
    }
    customPolyKey = '';
  }

  function rebuildCustomPolyRoom(
    polygon: { x: number; z: number }[],
    H: number
  ): void {
    const key = `${H.toFixed(3)}|${polygon.map((p) => `${p.x.toFixed(3)},${p.z.toFixed(3)}`).join(';')}`;
    if (customPolyKey === key) return;
    clearCustomPolyGroup();
    customPolyKey = key;

    // 1. Wood floor ShapeGeometry in (x, -z) rotated -PI/2 around X -> maps to (x, 0, z)
    const floorShape = new THREE.Shape();
    polygon.forEach((p, idx) => {
      if (idx === 0) floorShape.moveTo(p.x, -p.z);
      else floorShape.lineTo(p.x, -p.z);
    });
    floorShape.closePath();

    const floorGeo = new THREE.ShapeGeometry(floorShape);
    // Normalize UVs in world meters so plank scale matches rectangular studio
    const fPos = floorGeo.attributes.position as THREE.BufferAttribute;
    const fUv = floorGeo.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < fPos.count; i++) {
      fUv.setXY(i, fPos.getX(i) * 0.42, fPos.getY(i) * 0.42);
    }
    fUv.needsUpdate = true;

    const polyFloor = new THREE.Mesh(floorGeo, polyFloorMat);
    polyFloor.rotation.x = -Math.PI / 2;
    polyFloor.receiveShadow = true;
    customPolyGroup.add(polyFloor);

    // 2. Ceiling ShapeGeometry at y = H with downward FrontSide normal (cutaway from above!)
    const ceilShape = new THREE.Shape();
    polygon.forEach((p, idx) => {
      if (idx === 0) ceilShape.moveTo(p.x, p.z);
      else ceilShape.lineTo(p.x, p.z);
    });
    ceilShape.closePath();
    const ceilGeo = new THREE.ShapeGeometry(ceilShape);
    const polyCeil = new THREE.Mesh(ceilGeo, polyCeilingMat);
    polyCeil.rotation.x = Math.PI / 2;
    polyCeil.position.y = H;
    customPolyGroup.add(polyCeil);

    // 3. Per-edge inward-facing architectural walls + baseboards (FrontSide auto-cutaway on front walls!)
    const edges = getPolygonEdges(polygon);
    for (const edge of edges) {
      const wallGeo = new THREE.PlaneGeometry(edge.lengthM, H);
      const wallMesh = new THREE.Mesh(wallGeo, polyWallMat);
      wallMesh.position.set(edge.midX, H * 0.5, edge.midZ);
      wallMesh.rotation.y = Math.atan2(edge.inwardNormalX, edge.inwardNormalZ);
      wallMesh.receiveShadow = true;
      customPolyGroup.add(wallMesh);

      const baseGeo = new THREE.PlaneGeometry(edge.lengthM, 0.085);
      const baseMesh = new THREE.Mesh(baseGeo, baseboardMat);
      baseMesh.position.set(
        edge.midX + edge.inwardNormalX * 0.008,
        0.0425,
        edge.midZ + edge.inwardNormalZ * 0.008
      );
      baseMesh.rotation.y = Math.atan2(edge.inwardNormalX, edge.inwardNormalZ);
      customPolyGroup.add(baseMesh);
    }

    // 4. Crisp architectural floor & ceiling perimeter outlines
    const floorPts = polygon.map((p) => new THREE.Vector3(p.x, 0.008, p.z));
    floorPts.push(floorPts[0].clone());
    const topPts = polygon.map((p) => new THREE.Vector3(p.x, H, p.z));
    topPts.push(topPts[0].clone());
    customPolyGroup.add(
      new THREE.Line(new THREE.BufferGeometry().setFromPoints(floorPts), polyOutlineMat),
      new THREE.Line(new THREE.BufferGeometry().setFromPoints(topPts), polyOutlineMat)
    );
  }

  // --- SCANNED 3D ROOM REPLICA FURNITURE & ARCHITECTURAL RIG ---
  const roomReplicaRig = createRoomReplicaRig(group, onAssetLoaded, textures);

  // --- SUBTLE ARCHITECTURAL 3D ROOM DIMENSION ARROWS (Width, Length, Height) ---
  const roomDimGroup = new THREE.Group();
  roomDimGroup.name = 'XPole_RoomDimensionArrows';

  const dimLineMat = new THREE.LineBasicMaterial({
    color: 0x4c4660,
    transparent: true,
    opacity: 0.58,
  });
  const dimConeMat = new THREE.MeshBasicMaterial({
    color: 0x4c4660,
    transparent: true,
    opacity: 0.72,
  });

  const makeUnitLine = () =>
    new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(-0.5, 0, 0),
        new THREE.Vector3(0.5, 0, 0),
      ]),
      dimLineMat
    );

  const arrowConeGeo = new THREE.ConeGeometry(0.024, 0.088, 10);

  // Width (X axis along front floor edge)
  const dimWidthShaft = makeUnitLine();
  const dimWidthTickL = makeUnitLine();
  const dimWidthTickR = makeUnitLine();
  dimWidthTickL.rotation.y = Math.PI / 2;
  dimWidthTickR.rotation.y = Math.PI / 2;
  const dimWidthHeadL = new THREE.Mesh(arrowConeGeo, dimConeMat);
  dimWidthHeadL.rotation.z = Math.PI / 2;
  const dimWidthHeadR = new THREE.Mesh(arrowConeGeo, dimConeMat);
  dimWidthHeadR.rotation.z = -Math.PI / 2;

  // Length / Depth (Z axis along right floor edge)
  const dimDepthShaft = makeUnitLine();
  dimDepthShaft.rotation.y = Math.PI / 2;
  const dimDepthTickB = makeUnitLine();
  const dimDepthTickF = makeUnitLine();
  const dimDepthHeadB = new THREE.Mesh(arrowConeGeo, dimConeMat);
  dimDepthHeadB.rotation.x = -Math.PI / 2;
  const dimDepthHeadF = new THREE.Mesh(arrowConeGeo, dimConeMat);
  dimDepthHeadF.rotation.x = Math.PI / 2;

  // Height (Y axis along outer back-right vertical edge)
  const dimHeightShaft = makeUnitLine();
  dimHeightShaft.rotation.z = Math.PI / 2;
  const dimHeightTickBot = makeUnitLine();
  const dimHeightTickTop = makeUnitLine();
  const dimHeightHeadBot = new THREE.Mesh(arrowConeGeo, dimConeMat);
  dimHeightHeadBot.rotation.z = Math.PI;
  const dimHeightHeadTop = new THREE.Mesh(arrowConeGeo, dimConeMat);

  function createDimLabelSprite(): THREE.Sprite {
    const mat = new THREE.SpriteMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      opacity: 0.92,
    });
    const sprite = new THREE.Sprite(mat);
    sprite.renderOrder = 15;
    return sprite;
  }

  const dimWidthSprite = createDimLabelSprite();
  const dimDepthSprite = createDimLabelSprite();
  const dimHeightSprite = createDimLabelSprite();

  const dimLabelCache: Record<'w' | 'd' | 'h', { key: string; tex: THREE.CanvasTexture | null }> = {
    w: { key: '', tex: null },
    d: { key: '', tex: null },
    h: { key: '', tex: null },
  };

  function updateDimLabelSprite(
    slot: 'w' | 'd' | 'h',
    sprite: THREE.Sprite,
    text: string,
    isLightBg: boolean
  ): void {
    if (typeof document === 'undefined') return;
    const cacheKey = `${text}|${isLightBg ? 'L' : 'D'}`;
    if (dimLabelCache[slot].key === cacheKey) return;

    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 84;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      const padX = 16;
      const padY = 14;
      const rw = canvas.width - padX * 2;
      const rh = canvas.height - padY * 2;
      const radius = 20;

      ctx.beginPath();
      ctx.roundRect(padX, padY, rw, rh, radius);
      ctx.fillStyle = isLightBg ? 'rgba(255, 255, 255, 0.84)' : 'rgba(15, 17, 26, 0.72)';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = isLightBg ? 'rgba(109, 40, 217, 0.24)' : 'rgba(196, 181, 253, 0.28)';
      ctx.stroke();

      ctx.font = '600 28px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isLightBg ? '#3b3355' : '#e4e7f5';
      ctx.fillText(text, canvas.width / 2, canvas.height / 2 + 1);
    }

    const nextTex = new THREE.CanvasTexture(canvas);
    nextTex.colorSpace = THREE.SRGBColorSpace;
    nextTex.minFilter = THREE.LinearFilter;
    nextTex.magFilter = THREE.LinearFilter;

    dimLabelCache[slot].tex?.dispose();
    dimLabelCache[slot] = { key: cacheKey, tex: nextTex };
    const mat = sprite.material as THREE.SpriteMaterial;
    mat.map = nextTex;
    mat.needsUpdate = true;
  }

  roomDimGroup.add(
    dimWidthShaft,
    dimWidthTickL,
    dimWidthTickR,
    dimWidthHeadL,
    dimWidthHeadR,
    dimWidthSprite,
    dimDepthShaft,
    dimDepthTickB,
    dimDepthTickF,
    dimDepthHeadB,
    dimDepthHeadF,
    dimDepthSprite,
    dimHeightShaft,
    dimHeightTickBot,
    dimHeightTickTop,
    dimHeightHeadBot,
    dimHeightHeadTop,
    dimHeightSprite
  );
  group.add(roomDimGroup);

  scene.add(group);

  // Reusable dummy for instanced acoustic wood slats
  const _dummy = new THREE.Object3D();

  function applyLightingPreset(
    env: EnvironmentPreset,
    preset: LightingPreset,
    H: number,
    W: number,
    D: number,
    renderer: THREE.WebGLRenderer
  ): void {
    const isHome = env === 'home';
    const span = Math.max(W, D);
    const fogNear = Math.max(38, span * 3.8);
    const fogFar = Math.max(120, span * 9.5);

    // Scale shadow camera frustum and surround apron dynamically for large studios (up to 20m × 20m)
    const shHalf = Math.max(4.6, span * 0.72);
    keyLight.shadow.camera.left = -shHalf;
    keyLight.shadow.camera.right = shHalf;
    keyLight.shadow.camera.top = Math.max(6.4, H + span * 0.55);
    keyLight.shadow.camera.bottom = -shHalf * 0.55;
    keyLight.shadow.camera.far = Math.max(24, span * 2.8);
    keyLight.shadow.camera.updateProjectionMatrix();

    const apronScale = Math.max(1.8, (span * 4.5) / 34);
    apronMesh.scale.set(apronScale, apronScale, 1);

    const lightDist = Math.max(14, span * 1.45);
    neonLeftLight.distance = lightDist;
    neonRightLight.distance = lightDist;
    neonCoveLight.distance = lightDist + 2;
    proSpotLight.distance = Math.max(18, span * 1.65);

    // Position architectural neon point lights near the mirror light tubes & ceiling cove
    const lightMirrorScaleX = Math.max(0.38, Math.min(1.0, (W - 0.34) / 2.74));
    neonLeftLight.position.set(-1.35 * lightMirrorScaleX, H * 0.52, -D / 2 + 0.45);
    neonRightLight.position.set(1.35 * lightMirrorScaleX, H * 0.52, -D / 2 + 0.45);
    neonCoveLight.position.set(-W / 2 + 0.5, H - 0.28, 0.2);

    if (preset === 'studio-daylight') {
      const bg = isHome ? 0xe6e2da : 0xe3e0d9;
      scene.background = new THREE.Color(bg);
      // Zero fog in daylight so zooming out NEVER dims or darkens the studio!
      scene.fog = null;
      renderer.toneMappingExposure = 1.09;

      apronMat.color.setHex(isHome ? 0xd8d3c9 : 0xd5d2ca);
      wallMat.color.setHex(isHome ? 0xece7de : 0xdedbd3);
      ceilingSoffitMat.color.setHex(isHome ? 0xf3efe8 : 0xe8e5dd);
      baseboardMat.color.setHex(isHome ? 0xd3cbbd : 0xc4bfb6);

      hemiLight.color.setHex(0xf2f7ff);
      hemiLight.groundColor.setHex(isHome ? 0xb5a693 : 0xa99e90);
      hemiLight.intensity = 0.95;

      keyLight.color.setHex(0xfff7ec);
      keyLight.intensity = 1.78;
      keyLight.position.set(Math.max(3.6, span * 0.72), Math.max(5.6, H + span * 0.45), Math.max(4.0, span * 0.76));
      keyLight.shadow.intensity = 0.7;

      fillLight.color.setHex(0xf6f9ff);
      fillLight.intensity = 0.88;
      fillLight.position.set(-Math.max(2.2, span * 0.45), Math.max(4.8, H + 2.2), Math.max(5.0, span * 0.95));

      rimLight.color.setHex(0xd8e9ff);
      rimLight.intensity = 0.95;

      proSpotLight.intensity = 0;

      // Subtle architectural warm-white daylight LED strip glow
      neonTubeLeftMat.color.setHex(0xfffbeb);
      neonTubeLeftMat.emissive.setHex(0xfde68a);
      neonTubeLeftMat.emissiveIntensity = 0.95;
      neonTubeRightMat.color.setHex(0xfffbeb);
      neonTubeRightMat.emissive.setHex(0xfde68a);
      neonTubeRightMat.emissiveIntensity = 0.95;
      neonCoveMat.color.setHex(0xffffff);
      neonCoveMat.emissive.setHex(0xfef3c7);
      neonCoveMat.emissiveIntensity = 0.8;
      spotLensMat.emissiveIntensity = 0.45;

      neonLeftLight.intensity = 0;
      neonRightLight.intensity = 0;
      neonCoveLight.intensity = 0;

      if (softboxLeft) {
        softboxLeft.color.setHex(0xfff8ee);
        softboxLeft.intensity = 2.0;
      }
      if (softboxRight) {
        softboxRight.color.setHex(0xdbeafe);
        softboxRight.intensity = 1.5;
      }
    } else if (preset === 'mood-neon') {
      // Luxury Mood / Night Neon Studio (brightened so zoomed-out views stay rich & readable)
      const bg = 0x10131c;
      scene.background = new THREE.Color(bg);
      scene.fog = new THREE.Fog(bg, fogNear, fogFar);
      renderer.toneMappingExposure = 1.18;

      apronMat.color.setHex(0x0d1018);
      wallMat.color.setHex(isHome ? 0x242330 : 0x1e2130);
      ceilingSoffitMat.color.setHex(0x181b27);
      baseboardMat.color.setHex(0x141620);

      hemiLight.color.setHex(0x818cf8);
      hemiLight.groundColor.setHex(0x362442);
      hemiLight.intensity = 0.72;

      keyLight.color.setHex(0xf3e8ff);
      keyLight.intensity = 1.25;
      keyLight.position.set(Math.max(2.6, span * 0.55), Math.max(4.8, H + span * 0.4), Math.max(3.6, span * 0.7));
      keyLight.shadow.intensity = 0.65;

      fillLight.color.setHex(0xdbeafe);
      fillLight.intensity = 0.56;
      fillLight.position.set(-Math.max(2.0, span * 0.4), Math.max(4.5, H + 1.8), Math.max(4.5, span * 0.85));

      rimLight.color.setHex(0x38bdf8);
      rimLight.intensity = 1.55;

      proSpotLight.color.setHex(0xf5d0fe);
      proSpotLight.intensity = 2.2;
      proSpotLight.position.set(0.4, H - 0.12, 1.25);
      proSpotLight.target.position.set(0, H * 0.45, 0);

      neonTubeLeftMat.color.setHex(0xf5d0fe);
      neonTubeLeftMat.emissive.setHex(0xd946ef);
      neonTubeLeftMat.emissiveIntensity = 3.2;
      neonTubeRightMat.color.setHex(0xcffafe);
      neonTubeRightMat.emissive.setHex(0x22d3ee);
      neonTubeRightMat.emissiveIntensity = 3.2;
      neonCoveMat.color.setHex(0xe0e7ff);
      neonCoveMat.emissive.setHex(0x8b5cf6);
      neonCoveMat.emissiveIntensity = 2.4;
      spotLensMat.emissive.setHex(0xe9d5ff);
      spotLensMat.emissiveIntensity = 1.6;

      neonLeftLight.color.setHex(0xd946ef);
      neonLeftLight.intensity = 4.2;
      neonRightLight.color.setHex(0x22d3ee);
      neonRightLight.intensity = 4.2;
      neonCoveLight.color.setHex(0x8b5cf6);
      neonCoveLight.intensity = 2.5;

      if (softboxLeft) {
        softboxLeft.color.setHex(0xe879f9);
        softboxLeft.intensity = 3.6;
      }
      if (softboxRight) {
        softboxRight.color.setHex(0x22d3ee);
        softboxRight.intensity = 3.4;
      }
    } else if (preset === 'sunset-flow') {
      // Sunset Flow: Warm golden-hour boutique pole-fitness & flexibility studio
      const bg = 0x1d1419;
      scene.background = new THREE.Color(bg);
      scene.fog = new THREE.Fog(bg, fogNear, fogFar);
      renderer.toneMappingExposure = 1.18;

      apronMat.color.setHex(0x171015);
      wallMat.color.setHex(isHome ? 0x332425 : 0x2f2126);
      ceilingSoffitMat.color.setHex(0x251a1f);
      baseboardMat.color.setHex(0x1e1519);

      hemiLight.color.setHex(0xfecdd3);
      hemiLight.groundColor.setHex(0x522227);
      hemiLight.intensity = 0.82;

      keyLight.color.setHex(0xffd2a6);
      keyLight.intensity = 1.95;
      keyLight.position.set(Math.max(3.6, span * 0.65), Math.max(4.4, H + span * 0.35), Math.max(3.6, span * 0.68));
      keyLight.shadow.intensity = 0.7;

      fillLight.color.setHex(0xffedd5);
      fillLight.intensity = 0.58;
      fillLight.position.set(-Math.max(2.0, span * 0.4), Math.max(4.4, H + 1.8), Math.max(4.5, span * 0.85));

      rimLight.color.setHex(0xfb7185);
      rimLight.intensity = 1.4;

      proSpotLight.color.setHex(0xffedd5);
      proSpotLight.intensity = 2.6;
      proSpotLight.position.set(0.65, H - 0.12, 1.3);
      proSpotLight.target.position.set(0, H * 0.44, 0);

      neonTubeLeftMat.color.setHex(0xffe4e6);
      neonTubeLeftMat.emissive.setHex(0xf43f5e);
      neonTubeLeftMat.emissiveIntensity = 2.9;
      neonTubeRightMat.color.setHex(0xffedd5);
      neonTubeRightMat.emissive.setHex(0xf97316);
      neonTubeRightMat.emissiveIntensity = 2.9;
      neonCoveMat.color.setHex(0xfef3c7);
      neonCoveMat.emissive.setHex(0xfb923c);
      neonCoveMat.emissiveIntensity = 2.1;
      spotLensMat.emissive.setHex(0xfed7aa);
      spotLensMat.emissiveIntensity = 2.0;

      neonLeftLight.color.setHex(0xf43f5e);
      neonLeftLight.intensity = 3.8;
      neonRightLight.color.setHex(0xfb923c);
      neonRightLight.intensity = 4.0;
      neonCoveLight.color.setHex(0xf59e0b);
      neonCoveLight.intensity = 2.1;

      if (softboxLeft) {
        softboxLeft.color.setHex(0xfda4af);
        softboxLeft.intensity = 3.1;
      }
      if (softboxRight) {
        softboxRight.color.setHex(0xfdba74);
        softboxRight.intensity = 3.3;
      }
    } else if (preset === 'cyber-pulse') {
      // Cyber Pulse: High-energy athletic pole-fitness club (emerald-mint & glacier cyan)
      const bg = 0x0e171c;
      scene.background = new THREE.Color(bg);
      scene.fog = new THREE.Fog(bg, fogNear, fogFar);
      renderer.toneMappingExposure = 1.16;

      apronMat.color.setHex(0x0b1217);
      wallMat.color.setHex(isHome ? 0x1c2830 : 0x19252d);
      ceilingSoffitMat.color.setHex(0x131d24);
      baseboardMat.color.setHex(0x11191f);

      hemiLight.color.setHex(0x86efac);
      hemiLight.groundColor.setHex(0x16333a);
      hemiLight.intensity = 0.78;

      keyLight.color.setHex(0xecfffb);
      keyLight.intensity = 1.88;
      keyLight.position.set(Math.max(3.0, span * 0.58), Math.max(4.8, H + span * 0.4), Math.max(3.6, span * 0.7));
      keyLight.shadow.intensity = 0.72;

      fillLight.color.setHex(0xd1fae5);
      fillLight.intensity = 0.56;
      fillLight.position.set(-Math.max(2.0, span * 0.4), Math.max(4.4, H + 1.8), Math.max(4.5, span * 0.85));

      rimLight.color.setHex(0x2dd4bf);
      rimLight.intensity = 1.65;

      proSpotLight.color.setHex(0xccfbf1);
      proSpotLight.intensity = 3.0;
      proSpotLight.position.set(0.5, H - 0.1, 1.3);
      proSpotLight.target.position.set(0, H * 0.44, 0);

      neonTubeLeftMat.color.setHex(0xd1fae5);
      neonTubeLeftMat.emissive.setHex(0x10b981);
      neonTubeLeftMat.emissiveIntensity = 3.1;
      neonTubeRightMat.color.setHex(0xcffafe);
      neonTubeRightMat.emissive.setHex(0x06b6d4);
      neonTubeRightMat.emissiveIntensity = 3.1;
      neonCoveMat.color.setHex(0x99f6e4);
      neonCoveMat.emissive.setHex(0x14b8a6);
      neonCoveMat.emissiveIntensity = 2.2;
      spotLensMat.emissive.setHex(0xd1fae5);
      spotLensMat.emissiveIntensity = 2.1;

      neonLeftLight.color.setHex(0x10b981);
      neonLeftLight.intensity = 4.0;
      neonRightLight.color.setHex(0x06b6d4);
      neonRightLight.intensity = 4.0;
      neonCoveLight.color.setHex(0x14b8a6);
      neonCoveLight.intensity = 2.3;

      if (softboxLeft) {
        softboxLeft.color.setHex(0x34d399);
        softboxLeft.intensity = 3.0;
      }
      if (softboxRight) {
        softboxRight.color.setHex(0x38bdf8);
        softboxRight.intensity = 3.3;
      }
    } else {
      // Professional Spotlight (Theatrical high-contrast architectural stage, clearly lit even zoomed out)
      const bg = 0x15161b;
      scene.background = new THREE.Color(bg);
      scene.fog = new THREE.Fog(bg, fogNear, fogFar);
      renderer.toneMappingExposure = 1.16;

      apronMat.color.setHex(0x101116);
      wallMat.color.setHex(0x23252c);
      ceilingSoffitMat.color.setHex(0x1b1d23);
      baseboardMat.color.setHex(0x16181d);

      hemiLight.color.setHex(0xcbd5e1);
      hemiLight.groundColor.setHex(0x342c24);
      hemiLight.intensity = 0.56;

      keyLight.color.setHex(0xffe9c8);
      keyLight.intensity = 2.65;
      keyLight.position.set(Math.max(2.2, span * 0.45), Math.max(5.0, H + span * 0.4), Math.max(3.0, span * 0.6));
      keyLight.shadow.intensity = 0.86;

      fillLight.color.setHex(0xf1f5f9);
      fillLight.intensity = 0.48;
      fillLight.position.set(-Math.max(2.0, span * 0.4), Math.max(4.4, H + 1.8), Math.max(4.5, span * 0.85));

      rimLight.color.setHex(0xbae6fd);
      rimLight.intensity = 1.65;

      proSpotLight.color.setHex(0xfff0d4);
      proSpotLight.intensity = 6.5;
      proSpotLight.position.set(0.75, H - 0.1, 1.35);
      proSpotLight.target.position.set(0, H * 0.42, 0);

      neonTubeLeftMat.color.setHex(0xfef3c7);
      neonTubeLeftMat.emissive.setHex(0xd97706);
      neonTubeLeftMat.emissiveIntensity = 1.6;
      neonTubeRightMat.color.setHex(0xfef3c7);
      neonTubeRightMat.emissive.setHex(0xd97706);
      neonTubeRightMat.emissiveIntensity = 1.6;
      neonCoveMat.color.setHex(0xfde68a);
      neonCoveMat.emissive.setHex(0xb45309);
      neonCoveMat.emissiveIntensity = 0.95;
      spotLensMat.emissive.setHex(0xfff3d1);
      spotLensMat.emissiveIntensity = 3.5;

      neonLeftLight.color.setHex(0xf59e0b);
      neonLeftLight.intensity = 1.6;
      neonRightLight.color.setHex(0xf59e0b);
      neonRightLight.intensity = 1.6;
      neonCoveLight.intensity = 0.6;

      if (softboxLeft) {
        softboxLeft.color.setHex(0xffe6bd);
        softboxLeft.intensity = 3.6;
      }
      if (softboxRight) {
        softboxRight.color.setHex(0xcbe0ff);
        softboxRight.intensity = 1.8;
      }
    }
  }

  function updateClearanceColor(
    analysis: ClearanceAnalysis,
    preset: LightingPreset,
    enforceMinClearance: boolean
  ): void {
    if (!enforceMinClearance) {
      clearanceRingMat.color.setHex(0x94a3b8);
      clearanceRingMat.opacity = 0.36;
      return;
    }
    clearanceRingMat.opacity = 0.72;
    if (analysis.status === 'optimal') {
      clearanceRingMat.color.setHex(
        preset === 'mood-neon'
          ? 0x22d3ee
          : preset === 'cyber-pulse'
            ? 0x10b981
            : preset === 'sunset-flow'
              ? 0xfb923c
              : 0x0f766e
      );
    } else if (analysis.status === 'caution') {
      clearanceRingMat.color.setHex(0xf59e0b);
    } else {
      clearanceRingMat.color.setHex(0xef4444);
    }
  }

  function update(
    config: PoleRigConfig,
    arTransparentMode: boolean,
    renderer: THREE.WebGLRenderer,
    poleMarkers?: FloorPoleMarker[],
    dragBoundaryState?: { active: boolean; hitWall: boolean; activeMount: BaseMountId },
    roomReplica?: RoomReplicaScene | null,
    showInferredObjects = true,
    replicaRenderMode: ReplicaRenderMode = 'wireframe',
    showReplicaDimensions = false,
    replicaWallViewMode: RoomWallViewMode = 'full'
  ): void {
    const W = config.roomWidthM;
    const D = config.roomDepthM;
    const H = config.ceilingHeightCm / 100;

    if (arTransparentMode) {
      group.visible = false;
      scene.background = null;
      scene.fog = null;
      return;
    }

    const isReplica = config.environment === 'replica' && Boolean(roomReplica);
    const hasGlbReplica = isReplica && Boolean(roomReplica?.glbRoom);
    const hasFourWallReplica = isReplica && !hasGlbReplica && Boolean(roomReplica?.fourWallRoom);
    const hasDepthMeshReplica = isReplica && !hasGlbReplica && Boolean(roomReplica?.depthMesh);
    const hasCustomReplicaShell = hasGlbReplica || hasFourWallReplica || hasDepthMeshReplica;

    group.visible = true;
    applyLightingPreset(config.environment, config.lighting, H, W, D, renderer);

    if (hasCustomReplicaShell) {
      const bgHex =
        hasGlbReplica
          ? 0xe4e8f0
          : replicaRenderMode === 'blueprint'
            ? 0x0a1120
            : replicaRenderMode === 'textured'
              ? 0xe7e9ee
              : 0xf4f6f9;
      scene.background = new THREE.Color(bgHex);
      scene.fog = null;
      renderer.toneMappingExposure = hasGlbReplica
        ? 0.94
        : replicaRenderMode === 'blueprint'
          ? 1.06
          : 1.02;
    }

    // Determine whether to render standard rectangular Studio/Home cutaway or custom N-wall 3D polygon room
    const useCustomPolyShell =
      !hasCustomReplicaShell &&
      Boolean(config.roomPolygon && config.roomPolygon.length >= 4) &&
      !isDefaultRectangularRoom(W, D, config.roomPolygon);
    const showBoxShell = !hasCustomReplicaShell && !useCustomPolyShell;

    floorMesh.visible = showBoxShell;
    apronMesh.visible = !hasCustomReplicaShell;
    backWall.visible = showBoxShell;
    leftWall.visible = showBoxShell;
    backBaseboard.visible = showBoxShell;
    leftBaseboard.visible = showBoxShell;
    customPolyGroup.visible = useCustomPolyShell;

    // Floor scale & material/plank/tile tiling (respects scanned replica material & color!)
    floorMesh.scale.set(W, D, 1);
    if (isReplica && roomReplica) {
      const matKind = roomReplica.floorMaterial;
      if (matKind === 'wood-light' || matKind === 'wood-dark') {
        const activeWood =
          matKind === 'wood-dark' ? textures.homeWoodAlbedo : textures.studioWoodAlbedo;
        floorMat.map = activeWood;
        floorMat.bumpMap = textures.woodBump;
        floorMat.bumpScale = 0.0045;
        floorMat.color.set(roomReplica.floorColor).lerp(new THREE.Color(0xffffff), 0.45);
        floorMat.roughness = 0.48;
        floorMat.metalness = 0.04;
        activeWood.repeat.set(Math.max(2, W * 0.95), Math.max(2, D * 0.95));
        textures.woodBump.repeat.set(Math.max(2, W * 0.95), Math.max(2, D * 0.95));
      } else if (matKind === 'tile') {
        floorMat.map = textures.tileAlbedo;
        floorMat.bumpMap = textures.tileBump;
        floorMat.bumpScale = 0.003;
        floorMat.color.set(roomReplica.floorColor);
        floorMat.roughness = 0.24;
        floorMat.metalness = 0.05;
        textures.tileAlbedo.repeat.set(Math.max(1.5, W / 1.2), Math.max(1.5, D / 1.2));
        textures.tileBump.repeat.set(Math.max(1.5, W / 1.2), Math.max(1.5, D / 1.2));
      } else {
        floorMat.map = null;
        floorMat.bumpMap = null;
        floorMat.color.set(roomReplica.floorColor);
        floorMat.roughness = matKind === 'carpet' ? 0.94 : 0.78;
        floorMat.metalness = 0.02;
      }

      // Apply authentic scanned room colors per wall (blended subtly under dark mood presets so lighting still pops)
      const darkFactor = config.lighting === 'studio-daylight' ? 0 : 0.42;
      const darkTint = new THREE.Color(0x1a1c24);
      wallMat.color.set(roomReplica.wallColor).lerp(darkTint, darkFactor);
      leftWallMat.color
        .set(roomReplica.leftWallColor ?? roomReplica.wallColor)
        .lerp(darkTint, darkFactor);
      upperWallMat.color
        .set(roomReplica.upperWallColor ?? roomReplica.wallColor)
        .lerp(darkTint, darkFactor);
      ceilingSoffitMat.color.set(roomReplica.ceilingColor).lerp(darkTint, darkFactor);
      baseboardMat.color.set(roomReplica.trimColor).lerp(darkTint, darkFactor * 0.85);
    } else {
      const activeWood =
        config.environment === 'home' ? textures.homeWoodAlbedo : textures.studioWoodAlbedo;
      floorMat.map = activeWood;
      floorMat.bumpMap = textures.woodBump;
      floorMat.bumpScale = 0.0045;
      floorMat.color.setHex(0xffffff);
      floorMat.roughness =
        config.lighting === 'mood-neon' || config.lighting === 'cyber-pulse' ? 0.34 : 0.45;
      floorMat.metalness = 0.04;
      leftWallMat.color.copy(wallMat.color);
      activeWood.repeat.set(Math.max(2, W * 0.95), Math.max(2, D * 0.95));
      textures.woodBump.repeat.set(Math.max(2, W * 0.95), Math.max(2, D * 0.95));
    }
    floorMat.needsUpdate = true;

    if (useCustomPolyShell && config.roomPolygon) {
      polyWallMat.color.copy(wallMat.color);
      polyCeilingMat.color.copy(ceilingSoffitMat.color);
      polyFloorMat.map =
        config.environment === 'home' ? textures.homeWoodAlbedo : textures.studioWoodAlbedo;
      polyFloorMat.roughness = floorMat.roughness;
      polyFloorMat.needsUpdate = true;
      polyOutlineMat.color.setHex(config.lighting === 'studio-daylight' ? 0x6d28d9 : 0xc4b5fd);
      rebuildCustomPolyRoom(config.roomPolygon, H);
    }

    // Compute safe vaulted ceiling slope from global room ceilingType (Flat vs Tilted/Vaulted)
    const isVaulted = config.ceilingType === 'vaulted';
    const vaultRad = computeEffectiveVaultRad(H, W, config.ceilingType, config.vaultAngleDeg);
    const cosV = Math.cos(vaultRad);
    const sinV = Math.sin(vaultRad);
    const tanV = Math.tan(vaultRad);
    const leftEaveH = H - (W / 2) * tanV;

    // Back wall (z = -D/2): morphs smoothly into a watertight sloped gable wall when vaulted
    const backPos = backWallGeo.attributes.position as THREE.BufferAttribute;
    const xLeftWallOuter = -W / 2 - 0.12;
    const xRightWallEdge = W / 2;
    const roofTopOffset = isVaulted ? 0.135 / cosV : 0.08;
    for (let i = 0; i < backPos.count; i++) {
      const ox = backWallOrigPos[i * 3];
      const oy = backWallOrigPos[i * 3 + 1];
      const oz = backWallOrigPos[i * 3 + 2];
      const wx = ox < 0 ? xLeftWallOuter : xRightWallEdge;
      const wy = oy < 0 ? 0 : Math.max(1.5, H + wx * tanV + roofTopOffset);
      backPos.setXYZ(i, wx, wy, oz);
    }
    backPos.needsUpdate = true;
    backWallGeo.computeVertexNormals();
    backWall.position.set(0, 0, -D / 2 - 0.06);

    const hasDistinctUpperWall =
      showBoxShell &&
      isReplica &&
      Boolean(roomReplica?.upperWallColor) &&
      roomReplica!.upperWallColor !== roomReplica!.wallColor &&
      !isVaulted;
    upperWallBand.visible = hasDistinctUpperWall;
    if (hasDistinctUpperWall) {
      const bandBaseY = Math.min(H * 0.62, 1.48);
      const bandH = Math.max(0.35, H - bandBaseY);
      upperWallBand.scale.set(W, bandH, 1);
      upperWallBand.position.set(0, bandBaseY + bandH / 2, -D / 2 + 0.005);
    }

    // Left wall terminates cleanly at exact left eave height under sloped ceiling
    const leftWallH = Math.max(1.5, leftEaveH + (isVaulted ? 0.13 / cosV : 0.08));
    leftWall.scale.set(1, leftWallH, D);
    leftWall.position.set(-W / 2 - 0.06, leftWallH / 2, 0);

    backBaseboard.scale.set(W, 1, 1);
    backBaseboard.position.set(0, 0.042, -D / 2 + 0.012);

    leftBaseboard.scale.set(1, 1, D);
    leftBaseboard.position.set(-W / 2 + 0.012, 0.042, 0);

    // Architectural Ceiling Soffit + Integrated Structural Timber Beam (zero protrusion!)
    const slopedSpanW = (W + 0.14) / cosV;
    const beamSpanW = (W - 0.04) / cosV;
    const slabNormalOffset = isVaulted ? 0.095 : 0.04;
    const beamNormalOffset = isVaulted ? 0.0275 : 0.008;

    ceilingSlab.scale.set(slopedSpanW, 1, D + 0.12);
    ceilingSlab.rotation.set(0, 0, vaultRad);
    ceilingSlab.position.set(
      -0.06 * cosV - slabNormalOffset * sinV,
      H + slabNormalOffset * cosV - 0.06 * sinV,
      -0.06
    );
    ceilingSlab.visible = showBoxShell;

    ceilingBeam.scale.set(beamSpanW, 1, 1);
    ceilingBeam.rotation.set(0, 0, vaultRad);
    ceilingBeam.position.set(-beamNormalOffset * sinV, H + beamNormalOffset * cosV, 0);
    ceilingBeam.visible = showBoxShell && (!isReplica || isVaulted);

    // Recessed perimeter ceiling LED cove strips follow exact flat or vaulted ceiling angle
    const coveNormalOffset = isVaulted ? 0.042 : -0.018;
    coveBarBack.scale.set((W - 0.14) / cosV, 1, 1);
    coveBarBack.rotation.set(0, 0, vaultRad);
    coveBarBack.position.set(
      -coveNormalOffset * sinV,
      H + coveNormalOffset * cosV,
      -D / 2 + 0.025
    );
    coveBarBack.visible = showBoxShell && (!isReplica || config.lighting !== 'studio-daylight');

    coveBarLeft.scale.set(1, 1, D - 0.16);
    coveBarLeft.position.set(-W / 2 + 0.025, leftEaveH + (isVaulted ? 0.035 : -0.018), 0);
    coveBarLeft.visible = showBoxShell && (!isReplica || config.lighting !== 'studio-daylight');

    // Overhead black aluminum studio spotlight track tilts cleanly along sloped ceiling & scales for compact rooms
    const trackNormalOffset = isVaulted ? 0.035 : -0.02;
    const trackScaleX = Math.max(0.45, Math.min(1.0, (W - 0.36) / 2.1));
    trackRigGroup.scale.set(trackScaleX, 1, 1);
    trackRigGroup.rotation.set(0, 0, vaultRad);
    trackRigGroup.position.set(
      -trackNormalOffset * sinV,
      H + trackNormalOffset * cosV,
      Math.min(0.95, D * 0.32)
    );
    trackRigGroup.visible = showBoxShell && !isReplica;

    // Studio feature wall (fluted acoustic wood slats on left wall + mirror + neon tubes)
    studioFeatureGroup.visible = showBoxShell && config.environment === 'studio';
    if (showBoxShell && config.environment === 'studio') {
      const slatSpanZ = Math.max(0.85, Math.min(2.4, D - 0.55));
      const slatHeight = Math.max(1.35, Math.min(H, leftEaveH) - 0.24);
      for (let i = 0; i < slatCount; i++) {
        const frac = i / (slatCount - 1) - 0.5;
        _dummy.position.set(-W / 2 + 0.022, slatHeight / 2 + 0.1, frac * slatSpanZ);
        _dummy.scale.set(1, slatHeight, 1);
        _dummy.rotation.set(0, 0, 0);
        _dummy.updateMatrix();
        slatInstanced.setMatrixAt(i, _dummy.matrix);
      }
      slatInstanced.instanceMatrix.needsUpdate = true;

      const mirrorScaleX = Math.max(0.38, Math.min(1.0, (W - 0.34) / 2.74));
      const mirrorMaxH = Math.max(1.25, Math.min(H, H - 1.24 * mirrorScaleX * tanV) - 0.62);
      const mirrorScaleY = Math.max(0.55, Math.min(0.88, mirrorMaxH / 2.24));
      mirrorGroup.scale.set(mirrorScaleX, mirrorScaleY, 1);
      mirrorGroup.position.set(0, (2.24 * mirrorScaleY) / 2 + 0.12, -D / 2 + 0.016);

      floorNeonStrip.scale.set(Math.max(0.35, Math.min(1.0, (W - 0.28) / 2.68)), 1, 1);
      floorNeonStrip.position.set(0, 0.014, -D / 2 + 0.028);
    }

    const isDarkWall = config.lighting !== 'studio-daylight';

    // Official X-POLE Studio Branding (Floor Decal + Architectural Wall Signage — Studio backdrop only)
    const allowBranding = showBoxShell && config.environment === 'studio';
    if (lastWallIsDark !== isDarkWall || !brandReady) {
      applyBrandLightingStyle(isDarkWall);
    }

    // 1. Floor branding decal centered cleanly in the forward wood floor apron facing the camera
    shouldShowFloorBrand = allowBranding;
    floorBrandMesh.visible = brandReady && shouldShowFloorBrand;
    if (allowBranding) {
      const floorLogoW = Math.max(0.95, Math.min(1.48, W * 0.3));
      const floorLogoH = floorLogoW / LOGO_ASPECT;
      floorBrandMesh.scale.set(floorLogoW, floorLogoH, 1);
      floorBrandMesh.position.set(0, 0.006, Math.min(D * 0.34, Math.max(1.0, D / 2 - 0.62)));
    }

    // 2. Architectural back-wall branding (centered header above studio mirror)
    if (allowBranding) {
      const mirrorScaleX = Math.max(0.38, Math.min(1.0, (W - 0.34) / 2.74));
      const mirrorMaxH = Math.max(1.25, Math.min(H, H - 1.24 * mirrorScaleX * tanV) - 0.62);
      const mirrorScaleY = Math.max(0.55, Math.min(0.88, mirrorMaxH / 2.24));
      const mirrorTopY = 0.12 + 2.24 * mirrorScaleY;
      const headerCeilingY = H - 0.52 * Math.abs(tanV) - 0.05;
      const headerBandH = headerCeilingY - mirrorTopY;

      if (headerBandH >= 0.26) {
        const wallLogoH = Math.max(0.2, Math.min(0.36, headerBandH * 0.64));
        const wallLogoW = Math.min(W * 0.56, wallLogoH * LOGO_ASPECT);
        const fittedH = wallLogoW / LOGO_ASPECT;
        const wallLogoY = mirrorTopY + headerBandH * 0.5;
        shouldShowWallBrand = true;
        wallBrandMesh.scale.set(wallLogoW, fittedH, 1);
        wallBrandMesh.position.set(0, wallLogoY, -D / 2 + 0.012);
      } else {
        shouldShowWallBrand = false;
      }
      wallBrandMesh.visible = brandReady && shouldShowWallBrand;
    } else {
      shouldShowWallBrand = false;
      wallBrandMesh.visible = false;
    }

    // Scanned 3D Room Replica (4-Wall Architectural Wireframe, Depth Mesh, or Procedural Fallback)
    const syncedReplica =
      roomReplica && hasFourWallReplica
        ? {
            ...roomReplica,
            roomWidthM: W,
            roomDepthM: D,
            ceilingHeightCm: config.ceilingHeightCm,
          }
        : roomReplica ?? null;
    roomReplicaRig.update(
      syncedReplica,
      isReplica,
      showInferredObjects,
      replicaRenderMode,
      showReplicaDimensions,
      renderer.capabilities.getMaxAnisotropy(),
      replicaWallViewMode
    );

    // Contact shadows, clearance safety rings & active-pole base ring
    const markers: FloorPoleMarker[] =
      poleMarkers && poleMarkers.length > 0
        ? poleMarkers
        : [{ x: 0, z: 0, mount: config.mount, isSelected: false }];

    const clearance = analyzeFloorClearance(
      W,
      D,
      config.mount,
      config.enforceMinClearance,
      config.clearanceRadiusM
    );
    updateClearanceColor(clearance, config.lighting, config.enforceMinClearance);

    const accentHex =
      config.lighting === 'mood-neon'
        ? 0x22d3ee
        : config.lighting === 'cyber-pulse'
          ? 0x10b981
          : config.lighting === 'sunset-flow'
            ? 0xfb7185
            : 0xd97706;

    ensureFloorMarkerPools(markers.length);
    selectionRingMesh.visible = false;
    for (let i = 0; i < shadowPool.length; i++) {
      const m = markers[i];
      const sh = shadowPool[i];
      const cr = clearancePool[i];
      if (!m) {
        sh.visible = false;
        cr.visible = false;
        continue;
      }
      sh.visible = true;
      sh.position.set(m.x, 0.004, m.z);
      sh.scale.set(0.72, 0.72, 1);

      const isViolated = Boolean(m.hasClearanceViolation) || clearance.status === 'restricted';
      cr.visible = config.showClearanceRing || isViolated;
      cr.material = isViolated ? clearanceRingAlertMat : clearanceRingMat;
      cr.position.set(m.x, 0.018, m.z);
      const rad = Math.max(1.83, config.clearanceRadiusM || 1.83);
      cr.scale.set(rad * 2, rad * 2, 1);

      if (m.isSelected && (markers.length > 1 || dragBoundaryState?.active)) {
        selectionRingMesh.visible = true;
        selectionRingMesh.position.set(m.x, 0.012, m.z);
        selectionRingMesh.scale.set(1.0, 1.0, 1);
        selectionRingMat.color.setHex(
          isViolated ? 0xef4444 : dragBoundaryState?.hitWall ? 0xf59e0b : accentHex
        );
      }
    }

    // Safe floor drag perimeter boundary guide (shows exact wall clearance margin!)
    if (dragBoundaryState?.active) {
      const margin = getWallClearanceMarginM(
        dragBoundaryState.activeMount,
        config.enforceMinClearance,
        config.clearanceRadiusM
      );
      const safeSpanW = Math.max(0.15, W - margin * 2);
      const safeSpanD = Math.max(0.15, D - margin * 2);
      boundaryLine.visible = true;
      boundaryLine.scale.set(safeSpanW, 1, safeSpanD);
      boundaryLineMat.color.setHex(
        dragBoundaryState.hitWall
          ? 0xf59e0b
          : config.lighting === 'studio-daylight'
            ? 0x0f766e
            : accentHex
      );
    } else {
      boundaryLine.visible = false;
    }

    // Subtle Architectural 3D Dimension Arrows around room exterior (Width, Length, Height)
    const isLightDimBg = hasCustomReplicaShell
      ? replicaRenderMode !== 'blueprint'
      : config.lighting === 'studio-daylight';
    dimLineMat.color.setHex(isLightDimBg ? 0x52486b : 0xc4c9de);
    dimLineMat.opacity = isLightDimBg ? 0.56 : 0.46;
    dimConeMat.color.setHex(isLightDimBg ? 0x6d28d9 : 0xc4b5fd);
    dimConeMat.opacity = isLightDimBg ? 0.68 : 0.6;

    const dimOffset = Math.max(0.2, Math.min(0.3, Math.min(W, D) * 0.06));
    const tickLen = 0.14;
    const arrowY = 0.025;
    const labelScale = Math.max(0.68, Math.min(0.96, Math.max(W, D) * 0.16));

    // Width arrow along front exterior (z = +D/2 + dimOffset)
    const frontZ = D / 2 + dimOffset;
    dimWidthShaft.position.set(0, arrowY, frontZ);
    dimWidthShaft.scale.set(Math.max(0.2, W - 0.08), 1, 1);
    dimWidthTickL.position.set(-W / 2, arrowY, frontZ - dimOffset * 0.35);
    dimWidthTickL.scale.set(tickLen, 1, 1);
    dimWidthTickR.position.set(W / 2, arrowY, frontZ - dimOffset * 0.35);
    dimWidthTickR.scale.set(tickLen, 1, 1);
    dimWidthHeadL.position.set(-W / 2 + 0.044, arrowY, frontZ);
    dimWidthHeadR.position.set(W / 2 - 0.044, arrowY, frontZ);

    const widthText =
      config.heightUnit === 'ft'
        ? `W · ${(W * 3.28084).toFixed(1)} ft`
        : `W · ${W.toFixed(2)} m`;
    updateDimLabelSprite('w', dimWidthSprite, widthText, isLightDimBg);
    dimWidthSprite.position.set(0, arrowY + 0.1, frontZ + 0.04);
    dimWidthSprite.scale.set(labelScale, labelScale * (84 / 320), 1);

    // Length arrow along right exterior (x = +W/2 + dimOffset)
    const rightX = W / 2 + dimOffset;
    dimDepthShaft.position.set(rightX, arrowY, 0);
    dimDepthShaft.scale.set(Math.max(0.2, D - 0.08), 1, 1);
    dimDepthTickB.position.set(rightX - dimOffset * 0.35, arrowY, -D / 2);
    dimDepthTickB.scale.set(tickLen, 1, 1);
    dimDepthTickF.position.set(rightX - dimOffset * 0.35, arrowY, D / 2);
    dimDepthTickF.scale.set(tickLen, 1, 1);
    dimDepthHeadB.position.set(rightX, arrowY, -D / 2 + 0.044);
    dimDepthHeadF.position.set(rightX, arrowY, D / 2 - 0.044);

    const depthText =
      config.heightUnit === 'ft'
        ? `L · ${(D * 3.28084).toFixed(1)} ft`
        : `L · ${D.toFixed(2)} m`;
    updateDimLabelSprite('d', dimDepthSprite, depthText, isLightDimBg);
    dimDepthSprite.position.set(rightX + 0.16, arrowY + 0.1, 0);
    dimDepthSprite.scale.set(labelScale, labelScale * (84 / 320), 1);

    // Ceiling Height vertical arrow along back-right exterior corner
    const heightX = W / 2 + dimOffset;
    const heightZ = -D / 2 - 0.06;
    dimHeightShaft.position.set(heightX, H / 2, heightZ);
    dimHeightShaft.scale.set(Math.max(0.2, H - 0.08), 1, 1);
    dimHeightTickBot.position.set(heightX - dimOffset * 0.35, 0.015, heightZ);
    dimHeightTickBot.scale.set(tickLen, 1, 1);
    dimHeightTickTop.position.set(heightX - dimOffset * 0.35, H, heightZ);
    dimHeightTickTop.scale.set(tickLen, 1, 1);
    dimHeightHeadBot.position.set(heightX, 0.044, heightZ);
    dimHeightHeadTop.position.set(heightX, H - 0.044, heightZ);

    const heightText =
      config.heightUnit === 'ft'
        ? `H · ${formatFeetInches(config.ceilingHeightCm)}`
        : `H · ${Math.round(config.ceilingHeightCm * 10)} mm`;
    updateDimLabelSprite('h', dimHeightSprite, heightText, isLightDimBg);
    dimHeightSprite.position.set(heightX + 0.24, H * 0.52, heightZ);
    dimHeightSprite.scale.set(labelScale, labelScale * (84 / 320), 1);
  }

  return {
    group,
    update,
    dispose: () => {
      clearCustomPolyGroup();
      roomReplicaRig.dispose();
      group.traverse((obj) => {
        if (
          obj instanceof THREE.Mesh ||
          obj instanceof THREE.InstancedMesh ||
          obj instanceof THREE.Line
        ) {
          obj.geometry.dispose();
        }
      });
      floorMat.dispose();
      wallMat.dispose();
      leftWallMat.dispose();
      upperWallMat.dispose();
      ceilingSoffitMat.dispose();
      baseboardMat.dispose();
      woodSlatMat.dispose();
      trackMetalMat.dispose();
      mirrorGlassMat.dispose();
      neonTubeLeftMat.dispose();
      neonTubeRightMat.dispose();
      neonCoveMat.dispose();
      spotLensMat.dispose();
      contactShadowMat.dispose();
      clearanceRingMat.dispose();
      clearanceRingAlertMat.dispose();
      polyWallMat.dispose();
      polyCeilingMat.dispose();
      polyFloorMat.dispose();
      polyOutlineMat.dispose();
      selectionRingMat.dispose();
      boundaryLineMat.dispose();
      apronMat.dispose();
      floorBrandMat.dispose();
      wallBrandMat.dispose();
      brandTexLight?.dispose();
      brandTexDarkWall?.dispose();
      dimLineMat.dispose();
      dimConeMat.dispose();
      arrowConeGeo.dispose();
      (dimWidthSprite.material as THREE.SpriteMaterial).dispose();
      (dimDepthSprite.material as THREE.SpriteMaterial).dispose();
      (dimHeightSprite.material as THREE.SpriteMaterial).dispose();
      dimLabelCache.w.tex?.dispose();
      dimLabelCache.d.tex?.dispose();
      dimLabelCache.h.tex?.dispose();
      scene.remove(group);
      scene.remove(
        hemiLight,
        keyLight,
        fillLight,
        proSpotLight,
        proSpotLight.target,
        rimLight,
        neonLeftLight,
        neonRightLight,
        neonCoveLight
      );
      if (softboxLeft) scene.remove(softboxLeft);
      if (softboxRight) scene.remove(softboxRight);
    },
  };
}
