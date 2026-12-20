import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export type ProceduralModelOptions = {
  wireframe?: boolean;
  castShadow?: boolean;
  receiveShadow?: boolean;
  textureSize?: number;
  textureAnisotropy?: number;
  qualityPriority?: 'reference-fidelity' | 'balanced';
};

export type ProceduralModelRuntime = {
  nodes: Record<string, THREE.Object3D>;
  meshes: Record<string, THREE.Mesh>;
  sockets: Record<string, THREE.Object3D>;
  colliders: Record<string, unknown>;
  destructionGroups: Record<string, THREE.Object3D[]>;
};

type SculptMaterialSpec = Record<string, any>;

function buildTubeGeometry(
  path: { points: [number, number, number][]; radius?: number; radialSegments?: number; closed?: boolean },
): THREE.TubeGeometry {
  const vectors = path.points.map(([x, y, z]) => new THREE.Vector3(x, y, z));
  const curve = new THREE.CatmullRomCurve3(vectors, path.closed ?? false);
  const tubularSegments = Math.max(8, path.points.length * 6);
  return new THREE.TubeGeometry(curve, tubularSegments, path.radius ?? 0.05, path.radialSegments ?? 8, path.closed ?? false);
}

function hashString(value: string): number {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function readLayerNumber(value: unknown, keys: string[], fallback: number): number {
  if (typeof value === 'number') return value;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of keys) {
      if (typeof record[key] === 'number') return record[key] as number;
    }
  }
  return fallback;
}

function hexToRgb(hex: string): [number, number, number] {
  const normalized = /^#[0-9a-f]{3}$/i.test(hex)
    ? '#' + hex.slice(1).split('').map((part) => part + part).join('')
    : hex;
  const value = /^#[0-9a-f]{6}$/i.test(normalized) ? Number.parseInt(normalized.slice(1), 16) : 0x8a7a5f;
  return [clampAlbedoChannel((value >> 16) & 255), clampAlbedoChannel((value >> 8) & 255), clampAlbedoChannel(value & 255)];
}

function materialPalette(spec: SculptMaterialSpec): string[] {
  const palette = spec.colorVariation?.palette;
  if (Array.isArray(palette) && palette.length > 0) return palette.filter((value) => typeof value === 'string');
  const secondary = spec.albedo?.secondary;
  const colors = [spec.baseColor ?? spec.color ?? spec.albedo?.dominant, ...(Array.isArray(secondary) ? secondary : [])];
  return colors.filter((value): value is string => typeof value === 'string' && value.startsWith('#'));
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

function clampAlbedoChannel(value: number): number {
  return Math.max(30, Math.min(240, Math.round(value)));
}

function clampPbrF0(value: number): number {
  return Math.max(0.02, Math.min(1, value));
}

function clampPbrIor(value: number): number {
  return Math.max(1, Math.min(2.5, value));
}

function clampPbrMetalness(value: number): number {
  return value >= 0.5 ? 1 : 0;
}

function clampedAlbedoColor(spec: SculptMaterialSpec): THREE.Color {
  const source = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  // setStyle with an explicit SRGBColorSpace, NOT the numeric constructor.
  //
  // `new THREE.Color(r, g, b)` treats its arguments as LINEAR working-space components,
  // while an authored `baseColor` hex is sRGB. Feeding one to the other skipped the
  // transfer function and lifted every dark albedo: #2e2a28, authored as a near-black
  // vinyl, rendered at roughly sRGB 0.46 — a mid grey. The error is largest exactly where
  // it matters most, because the transfer curve is steepest near black.
  return new THREE.Color().setStyle(source, THREE.SRGBColorSpace);
}

function smoothCurve(value: number): number {
  return value * value * (3 - 2 * value);
}

function periodicHash(x: number, y: number, seed: number, periodX: number, periodY: number): number {
  const wrappedX = ((x % periodX) + periodX) % periodX;
  const wrappedY = ((y % periodY) + periodY) % periodY;
  let value = Math.imul(wrappedX + seed * 17, 374761393) ^ Math.imul(wrappedY + seed * 31, 668265263);
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967295;
}

function periodicValueNoise(u: number, v: number, seed: number, periodX: number, periodY: number): number {
  const x = u * periodX;
  const y = v * periodY;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smoothCurve(x - x0);
  const ty = smoothCurve(y - y0);
  const a = periodicHash(x0, y0, seed, periodX, periodY);
  const b = periodicHash(x0 + 1, y0, seed, periodX, periodY);
  const c = periodicHash(x0, y0 + 1, seed, periodX, periodY);
  const d = periodicHash(x0 + 1, y0 + 1, seed, periodX, periodY);
  return THREE.MathUtils.lerp(THREE.MathUtils.lerp(a, b, tx), THREE.MathUtils.lerp(c, d, tx), ty);
}

type SurfaceBand = {
  frequency: number;
  amplitude: number;
  stretchX: number;
  stretchY: number;
  ridge: boolean;
};

function surfaceBands(spec: SculptMaterialSpec): SurfaceBand[] {
  const source = Array.isArray(spec.surfaceFrequencyBands) ? spec.surfaceFrequencyBands : [];
  const parsed = source.flatMap((item: unknown) => {
    if (!item || typeof item !== 'object') return [];
    const band = item as Record<string, unknown>;
    const frequency = typeof band.frequency === 'number' ? band.frequency : 0;
    const amplitude = typeof band.amplitude === 'number' ? band.amplitude : 0;
    if (frequency <= 0 || amplitude <= 0) return [];
    const stretch = Array.isArray(band.stretch) ? band.stretch : [1, 1];
    const description = `${String(band.pattern ?? '')} ${String(band.role ?? '')}`.toLowerCase();
    return [{
      frequency,
      amplitude,
      stretchX: typeof stretch[0] === 'number' ? Math.max(0.1, stretch[0]) : 1,
      stretchY: typeof stretch[1] === 'number' ? Math.max(0.1, stretch[1]) : 1,
      ridge: /(ridge|groove|grain|fiber|striated|crack)/.test(description),
    }];
  });
  return parsed.length > 0 ? parsed : [
    { frequency: 2, amplitude: 0.42, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 12, amplitude: 0.22, stretchX: 1, stretchY: 1, ridge: false },
    { frequency: 56, amplitude: 0.08, stretchX: 1, stretchY: 1, ridge: false },
  ];
}

function sampleSurface(u: number, v: number, bands: SurfaceBand[], seed: number): number {
  let value = 0;
  let weight = 0;
  for (let index = 0; index < bands.length; index += 1) {
    const band = bands[index];
    const periodX = Math.max(1, Math.round(band.frequency * band.stretchX));
    const periodY = Math.max(1, Math.round(band.frequency * band.stretchY));
    let sample = periodicValueNoise(u, v, seed + index * 1013, periodX, periodY);
    if (band.ridge) sample = 1 - Math.abs(sample * 2 - 1);
    value += sample * band.amplitude;
    weight += band.amplitude;
  }
  return weight > 0 ? clamp01(value / weight) : 0.5;
}

function mixPalette(colors: [number, number, number][], value: number): [number, number, number] {
  if (colors.length === 1) return colors[0];
  const scaled = clamp01(value) * (colors.length - 1);
  const index = Math.min(colors.length - 2, Math.floor(scaled));
  const mix = scaled - index;
  const a = colors[index];
  const b = colors[index + 1];
  return [
    Math.round(THREE.MathUtils.lerp(a[0], b[0], mix)),
    Math.round(THREE.MathUtils.lerp(a[1], b[1], mix)),
    Math.round(THREE.MathUtils.lerp(a[2], b[2], mix)),
  ];
}

type ColorGradientStop = { offset: number; color: string };
type ColorGradientSpec = {
  type: 'linear' | 'radial';
  axis: [number, number];
  stops: ColorGradientStop[];
};

function parseRgba(value: string): [number, number, number] {
  const match = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/.exec(value);
  if (!match) return [138, 122, 95];
  return [clampAlbedoChannel(Number(match[1])), clampAlbedoChannel(Number(match[2])), clampAlbedoChannel(Number(match[3]))];
}

// Analytical per-pixel gradient sample. The extraction schema's colorGradient carries
// exact rgba(...) stop colors (see extract_part_color_recipe.py), so this samples the
// same trend directly in JS math rather than round-tripping through a Canvas 2D
// createLinearGradient/createRadialGradient object — same visual result, and it composes
// directly with the existing noise/height-correlated colorVariation blend below.
function sampleColorGradient(gradient: ColorGradientSpec, u: number, v: number): [number, number, number] {
  const stops = gradient.stops.length >= 2 ? gradient.stops : [{ offset: 0, color: 'rgba(138,122,95,1)' }, { offset: 1, color: 'rgba(138,122,95,1)' }];
  let t: number;
  if (gradient.type === 'radial') {
    const [cx, cy] = gradient.axis;
    const dx = u - cx;
    const dy = v - cy;
    const maxRadius = Math.max(0.001, Math.hypot(Math.max(cx, 1 - cx), Math.max(cy, 1 - cy)));
    t = clamp01(Math.hypot(dx, dy) / maxRadius);
  } else {
    const [ax, ay] = gradient.axis;
    const projection = (u - 0.5) * ax + (v - 0.5) * ay;
    const maxProjection = 0.5 * (Math.abs(ax) + Math.abs(ay)) || 0.5;
    t = clamp01(projection / maxProjection + 0.5);
  }
  const scaled = t * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.max(0, Math.floor(scaled)));
  const mix = scaled - index;
  const a = parseRgba(stops[index].color);
  const b = parseRgba(stops[index + 1].color);
  return [
    THREE.MathUtils.lerp(a[0], b[0], mix),
    THREE.MathUtils.lerp(a[1], b[1], mix),
    THREE.MathUtils.lerp(a[2], b[2], mix),
  ];
}

function writePixel(data: Uint8ClampedArray, offset: number, red: number, green: number, blue: number): void {
  data[offset] = Math.max(0, Math.min(255, Math.round(red)));
  data[offset + 1] = Math.max(0, Math.min(255, Math.round(green)));
  data[offset + 2] = Math.max(0, Math.min(255, Math.round(blue)));
  data[offset + 3] = 255;
}

function makeCanvas(size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  return canvas;
}

function createMapTexture(
  canvas: HTMLCanvasElement,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [2, 2];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 2,
    typeof repeat[1] === 'number' ? repeat[1] : 2,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

type ProceduralTextureSet = {
  albedo: THREE.Texture;
  roughness: THREE.Texture;
  height: THREE.Texture;
  normal: THREE.Texture;
  ao: THREE.Texture;
  source: 'reference-pixel-extraction' | 'procedural';
};

function referenceMapUrl(spec: SculptMaterialSpec, channel: string): string | null {
  const reference = spec.referencePbr;
  if (!reference || typeof reference !== 'object') return null;
  if (reference.usable === false) return null;
  const confidence = typeof reference.confidence === 'number'
    ? reference.confidence
    : (typeof reference.estimatedFidelity === 'number' ? reference.estimatedFidelity : 0);
  const threshold = typeof reference.targetThreshold === 'number' ? reference.targetThreshold : 0.7;
  if (confidence < threshold) return null;
  const maps = reference.maps;
  if (!maps || typeof maps !== 'object') return null;
  const map = (maps as Record<string, unknown>)[channel];
  if (!map || typeof map !== 'object') return null;
  const record = map as Record<string, unknown>;
  const url = typeof record.url === 'string' && record.url.trim() ? record.url : record.path;
  return typeof url === 'string' && url.trim() ? url : null;
}

function createLoadedMapTexture(
  url: string,
  colorSpace: THREE.ColorSpace,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): THREE.Texture {
  const texture = new THREE.TextureLoader().load(url);
  const projection = spec.textureProjection && typeof spec.textureProjection === 'object' ? spec.textureProjection : {};
  const repeat = Array.isArray(projection.repeat) ? projection.repeat : [1, 1];
  texture.colorSpace = colorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(
    typeof repeat[0] === 'number' ? repeat[0] : 1,
    typeof repeat[1] === 'number' ? repeat[1] : 1,
  );
  texture.anisotropy = Math.max(1, Math.round(options.textureAnisotropy ?? projection.anisotropy ?? 8));
  texture.needsUpdate = true;
  return texture;
}

function makeReferenceTextureSet(spec: SculptMaterialSpec, options: ProceduralModelOptions): ProceduralTextureSet | null {
  const albedo = referenceMapUrl(spec, 'albedo');
  const roughness = referenceMapUrl(spec, 'roughness');
  const height = referenceMapUrl(spec, 'height');
  const normal = referenceMapUrl(spec, 'normal');
  const ao = referenceMapUrl(spec, 'ao');
  if (!albedo || !roughness || !height || !normal || !ao) return null;
  return {
    albedo: createLoadedMapTexture(albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createLoadedMapTexture(roughness, THREE.NoColorSpace, spec, options),
    height: createLoadedMapTexture(height, THREE.NoColorSpace, spec, options),
    normal: createLoadedMapTexture(normal, THREE.NoColorSpace, spec, options),
    ao: createLoadedMapTexture(ao, THREE.NoColorSpace, spec, options),
    source: 'reference-pixel-extraction',
  };
}

function makeProceduralTextureSet(
  id: string,
  spec: SculptMaterialSpec,
  options: ProceduralModelOptions,
): ProceduralTextureSet | null {
  if (typeof document === 'undefined') return null;
  const qualityFirst = (options.qualityPriority ?? 'reference-fidelity') === 'reference-fidelity';
  const requested = options.textureSize ?? spec.textureResolution;
  const requestedSize = typeof requested === 'number' && Number.isFinite(requested)
    ? requested
    : (qualityFirst ? 1024 : 512);
  const size = Math.max(256, Math.min(2048, 2 ** Math.round(Math.log2(requestedSize))));
  const canvases = {
    albedo: makeCanvas(size),
    roughness: makeCanvas(size),
    height: makeCanvas(size),
    normal: makeCanvas(size),
    ao: makeCanvas(size),
  };
  const contexts = {
    albedo: canvases.albedo.getContext('2d'),
    roughness: canvases.roughness.getContext('2d'),
    height: canvases.height.getContext('2d'),
    normal: canvases.normal.getContext('2d'),
    ao: canvases.ao.getContext('2d'),
  };
  if (!contexts.albedo || !contexts.roughness || !contexts.height || !contexts.normal || !contexts.ao) return null;
  const images = {
    albedo: contexts.albedo.createImageData(size, size),
    roughness: contexts.roughness.createImageData(size, size),
    height: contexts.height.createImageData(size, size),
    normal: contexts.normal.createImageData(size, size),
    ao: contexts.ao.createImageData(size, size),
  };
  const seed = hashString(id);
  const bands = surfaceBands(spec);
  const heightField = new Float32Array(size * size);
  const roughnessField = new Float32Array(size * size);
  const palette = materialPalette(spec);
  const fallback = typeof spec.baseColor === 'string' ? spec.baseColor : '#8A7A5F';
  const colors = (palette.length >= 2 ? palette : [fallback, '#6E614B', '#A08F70']).map(hexToRgb);
  const baseRoughness = clamp01(readLayerNumber(spec.roughness, ['base'], 0.76));
  const roughnessVariation = clamp01(readLayerNumber(spec.roughness, ['variation'], 0.18));
  const colorAmplitude = clamp01(readLayerNumber(spec.colorVariation, ['amplitude', 'variation'], 0.18));
  const heightCorrelation = clamp01(readLayerNumber(spec.colorVariation, ['heightCorrelation'], 0.3));
  const colorGradient: ColorGradientSpec | undefined = spec.colorGradient;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const height = sampleSurface(u, v, bands, seed + 101);
      const roughNoise = sampleSurface(u, v, bands, seed + 7001);
      const colorNoise = sampleSurface(u, v, bands, seed + 15013);
      heightField[index] = height;
      roughnessField[index] = clamp01(baseRoughness + (roughNoise - 0.5) * roughnessVariation * 2);
      let color: [number, number, number];
      if (colorGradient) {
        // Evidence-derived spatial gradient (Plan 1.3 Workstream C) takes priority
        // over the noise-based palette blend below — it is a measured trend, not a guess.
        color = sampleColorGradient(colorGradient, u, v);
      } else {
        const paletteValue = clamp01(
          0.5 + (colorNoise - 0.5) * colorAmplitude * 2 + (height - 0.5) * heightCorrelation
        );
        color = mixPalette(colors, paletteValue);
      }
      writePixel(images.albedo.data, index * 4, color[0], color[1], color[2]);
    }
  }
  const normalStrength = Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35));
  const aoStrength = clamp01(readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35));
  for (let y = 0; y < size; y += 1) {
    const up = ((y - 1 + size) % size) * size;
    const down = ((y + 1) % size) * size;
    for (let x = 0; x < size; x += 1) {
      const left = (x - 1 + size) % size;
      const right = (x + 1) % size;
      const index = y * size + x;
      const center = heightField[index];
      const dx = (heightField[y * size + right] - heightField[y * size + left]) * normalStrength * 6;
      const dy = (heightField[down + x] - heightField[up + x]) * normalStrength * 6;
      const inverseLength = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const normalX = -dx * inverseLength;
      const normalY = -dy * inverseLength;
      const normalZ = inverseLength;
      const neighborAverage = (
        heightField[y * size + left] + heightField[y * size + right]
        + heightField[up + x] + heightField[down + x]
      ) * 0.25;
      const cavity = Math.max(0, neighborAverage - center);
      const ao = clamp01(1 - aoStrength * (cavity * 12 + (1 - center) * 0.16));
      const offset = index * 4;
      const heightByte = center * 255;
      const roughnessByte = roughnessField[index] * 255;
      writePixel(images.height.data, offset, heightByte, heightByte, heightByte);
      writePixel(images.roughness.data, offset, roughnessByte, roughnessByte, roughnessByte);
      writePixel(
        images.normal.data, offset,
        (normalX * 0.5 + 0.5) * 255,
        (normalY * 0.5 + 0.5) * 255,
        (normalZ * 0.5 + 0.5) * 255,
      );
      writePixel(images.ao.data, offset, ao * 255, ao * 255, ao * 255);
    }
  }
  contexts.albedo.putImageData(images.albedo, 0, 0);
  contexts.roughness.putImageData(images.roughness, 0, 0);
  contexts.height.putImageData(images.height, 0, 0);
  contexts.normal.putImageData(images.normal, 0, 0);
  contexts.ao.putImageData(images.ao, 0, 0);
  return {
    albedo: createMapTexture(canvases.albedo, THREE.SRGBColorSpace, spec, options),
    roughness: createMapTexture(canvases.roughness, THREE.NoColorSpace, spec, options),
    height: createMapTexture(canvases.height, THREE.NoColorSpace, spec, options),
    normal: createMapTexture(canvases.normal, THREE.NoColorSpace, spec, options),
    ao: createMapTexture(canvases.ao, THREE.NoColorSpace, spec, options),
    source: 'procedural',
  };
}

function createSculptMaterial(id: string, spec: SculptMaterialSpec, options: ProceduralModelOptions, denseComponent = false): THREE.MeshPhysicalMaterial {
  // A material that declares -- with evidence -- that its subject carries no texture
  // detail gets NO texture set. Synthesising one anyway is not a harmless default: the
  // branch below then forces color to white and roughness to 1 and reads both from the
  // generated maps, so the authored albedo and the reference-derived roughness are both
  // discarded, and the model gains mottling the reference does not have. Measured on the
  // tuxedo cat, whose black fur rendered as speckled grey-and-white from a palette that
  // only ever described two flat regions.
  const textureless = (spec.textureless as { declared?: boolean } | undefined)?.declared === true;
  const textures = textureless
    ? null
    : makeReferenceTextureSet(spec, options) ?? makeProceduralTextureSet(id, spec, options);
  const material = new THREE.MeshPhysicalMaterial({
    color: textures ? 0xffffff : clampedAlbedoColor(spec),
    roughness: textures ? 1 : clamp01(readLayerNumber(spec.roughness, ['base'], 0.76)),
    metalness: clampPbrMetalness(readLayerNumber(spec.metalness, ['base'], 0.0)),
    clearcoat: clamp01(readLayerNumber(spec.clearcoat, ['base', 'amount'], 0)),
    clearcoatRoughness: clamp01(readLayerNumber(spec.clearcoatRoughness, ['base'], 0.25)),
    transmission: clamp01(readLayerNumber(spec.transmission, ['base', 'amount'], 0)),
    ior: clampPbrIor(readLayerNumber(spec.ior, ['base', 'value'], 1.5)),
    thickness: Math.max(0, readLayerNumber(spec.thickness, ['base', 'amount'], 0)),
    attenuationDistance: Math.max(0.001, readLayerNumber(spec.attenuationDistance, ['base', 'value'], Infinity)),
    attenuationColor: new THREE.Color(typeof spec.attenuationColor === 'string' ? spec.attenuationColor : '#ffffff'),
    sheen: clamp01(readLayerNumber(spec.sheen, ['base', 'amount'], 0)),
    sheenColor: new THREE.Color(typeof spec.sheenColor === 'string' ? spec.sheenColor : '#ffffff'),
    sheenRoughness: clamp01(readLayerNumber(spec.sheenRoughness, ['base'], 1.0)),
    iridescence: clamp01(readLayerNumber(spec.iridescence, ['base', 'amount'], 0)),
    iridescenceIOR: clampPbrIor(readLayerNumber(spec.iridescenceIOR, ['base', 'value'], 1.3)),
    anisotropy: clamp01(readLayerNumber(spec.anisotropy, ['base', 'amount'], 0)),
    anisotropyRotation: readLayerNumber(spec.anisotropy, ['rotation'], 0),
    specularIntensity: clampPbrF0(readLayerNumber(spec.specularF0 ?? spec.f0 ?? spec.specularIntensity, ['base', 'value'], 1.0)),
    specularColor: new THREE.Color(typeof spec.specularColor === 'string' ? spec.specularColor : '#ffffff'),
    emissive: new THREE.Color(typeof spec.emissive === 'string' ? spec.emissive : '#000000'),
    emissiveIntensity: Math.max(0, readLayerNumber(spec.emissiveIntensity, ['base'], 1.0)),
    opacity: clamp01(readLayerNumber(spec.opacity, ['base'], 1)),
    transparent: readLayerNumber(spec.transmission, ['base', 'amount'], 0) > 0 || readLayerNumber(spec.opacity, ['base'], 1) < 1,
    alphaTest: Math.max(0, readLayerNumber(spec.alpha, ['cutoff', 'alphaTest'], 0)),
    wireframe: options.wireframe ?? false,
    side: spec.doubleSided === true ? THREE.DoubleSide : THREE.FrontSide,
    flatShading: spec.flatShading === true,
  });
  if (textures) {
    material.map = textures.albedo;
    material.roughnessMap = textures.roughness;
    material.normalMap = textures.normal;
    material.normalScale.setScalar(Math.max(0.05, readLayerNumber(spec.normal, ['strength', 'amplitude'], 0.35)));
    material.aoMap = textures.ao;
    material.aoMap.channel = 0;
    material.aoMapIntensity = readLayerNumber(spec.ambientOcclusion, ['cavityStrength', 'strength'], 0.35);
    const denseMesh = denseComponent || spec.denseMesh === true || spec.geometryDensity === 'dense' || spec.topologyClass === 'dense';
    const bumpScale = Math.max(0, readLayerNumber(spec.bump, ['amplitude', 'strength'], 0));
    const effectiveBumpScale = denseMesh ? Math.max(0.05, bumpScale) : bumpScale;
    if (effectiveBumpScale > 0) {
      material.bumpMap = textures.height;
      material.bumpScale = effectiveBumpScale;
    }
    const displacementScale = Math.max(0, readLayerNumber(spec.displacement, ['amplitude', 'strength'], 0));
    const effectiveDisplacementScale = denseMesh ? Math.max(0.005, displacementScale) : displacementScale;
    if (effectiveDisplacementScale > 0) {
      material.displacementMap = textures.height;
      material.displacementScale = effectiveDisplacementScale;
      material.displacementBias = -effectiveDisplacementScale * 0.5;
    }
  }
  material.envMapIntensity = readLayerNumber(spec, ['envMapIntensity'], 0.8);
  material.userData.sculptMaterial = spec;
  material.userData.proceduralMapsIndependent = true;
  material.userData.pbrConstraints = { albedoRange: [30, 240], binaryMetalness: true, f0Range: [0.02, 1], iorRange: [1, 2.5] };
  material.userData.pbrTextureSource = textures?.source ?? 'flat-fallback';
  material.userData.referencePbr = spec.referencePbr ?? null;
  material.userData.referenceMaterialId = spec.referenceMaterialId ?? spec.materialReference?.profileId ?? null;
  material.userData.materialEvidence = spec.materialEvidence ?? null;
  material.userData.validationViews = spec.materialReference?.validationViews ?? [];
  material.needsUpdate = true;
  return material;
}

type AttachmentEndpoint = {
  start: THREE.Vector3;
  midpoint: THREE.Vector3;
  quaternion: THREE.Quaternion;
  length: number;
  baseRadius: number;
  endRadius: number;
};

function readVector3(value: unknown, fallback: [number, number, number]): THREE.Vector3 {
  if (Array.isArray(value) && value.length === 3 && value.every((item) => typeof item === 'number')) {
    return new THREE.Vector3(value[0], value[1], value[2]);
  }
  return new THREE.Vector3(fallback[0], fallback[1], fallback[2]);
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function makeAttachmentEndpoint(attachment: unknown): AttachmentEndpoint | null {
  if (!attachment || typeof attachment !== 'object') return null;
  const record = attachment as Record<string, unknown>;
  const start = readVector3(record.localStart, [0, 0, 0]);
  const end = readVector3(record.localEnd, [0, 1, 0]);
  const delta = end.clone().sub(start);
  const length = delta.length();
  if (length <= 0.0001) return null;
  const direction = delta.clone().normalize();
  const quaternion = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
  const baseRadius = Math.max(0.005, readNumber(record.baseRadius, 0.06));
  const endRadius = Math.max(0.003, readNumber(record.endRadius, baseRadius * 0.55));
  return {
    start,
    midpoint: delta.multiplyScalar(0.5),
    quaternion,
    length,
    baseRadius,
    endRadius,
  };
}

// Generated from ObjectSculptSpec target: animatronic fox head
// Sculpt build pass: blockout
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createAnimatronicFoxHeadModel(options: ProceduralModelOptions = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = "animatronic fox head";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0}, "positionHint": [0.0, 0.0, 3.0], "note": "For likeness work, solve the reference camera (forge/stage1_intake/solve_camera_pose.py) so the review render aligns with the photo and the reference can be projected. Confirm by overlay review."}, "approximationNotes": []};
  root.userData.materialPipeline = {};
  root.userData.materialReferenceRegistry = null;

  const materialMap: Record<string, THREE.Material> = {};
  materialMap["fur"] = createSculptMaterial(
    "fur",
    {"id": "fur", "name": "Worn olive felt fur", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#948a19", "color": "#948a19", "albedo": {"dominant": "#948a19", "secondary": ["#6f6a12", "#9b9875", "#40340c"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#948a19", "#6f6a12", "#9b9875", "#40340c"], "pattern": "mottled", "amplitude": 0.15, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.9, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fur-felt-mottle", "amplitude": 0.4, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [{"id": "fur-mottle", "region": "whole shell", "effect": "darker olive blotches and lighter patinated patches, low-frequency", "roughness": 0.95, "evidenceRefs": ["full-object"]}, {"id": "ear-inner-dark", "region": "ear inner dish", "albedo": "#40340c", "evidenceRefs": ["ear-evidence"]}, {"id": "muzzle-highlight", "region": "snout top", "albedo": "#9b9875", "evidenceRefs": ["face-evidence"]}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["eyepatch-cloth"] = createSculptMaterial(
    "eyepatch-cloth",
    {"id": "eyepatch-cloth", "name": "Indigo printed cloth", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#3a2a86", "color": "#3a2a86", "albedo": {"dominant": "#3a2a86", "secondary": ["#2a1d66", "#5a4aa8", "#b8b4d8"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#3a2a86", "#2a1d66", "#5a4aa8", "#b8b4d8"], "pattern": "mottled", "amplitude": 0.15, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.8, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fur-felt-mottle", "amplitude": 0.4, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [{"id": "star-print-linework", "region": "patch surface", "effect": "pale outline stars, ~10 of them, random rotation", "albedo": "#b8b4d8", "evidenceRefs": ["patch-evidence"]}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["nose-gloss"] = createSculptMaterial(
    "nose-gloss",
    {"id": "nose-gloss", "name": "Glossy black nose", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#1e1f1a", "color": "#1e1f1a", "albedo": {"dominant": "#1e1f1a", "secondary": ["#0c0c0a", "#5a5a50"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#1e1f1a", "#0c0c0a", "#5a5a50"], "pattern": "none", "amplitude": 0.02, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.25, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "clearcoat": 0.6},
    options
  );
  materialMap["teeth"] = createSculptMaterial(
    "teeth",
    {"id": "teeth", "name": "Glossy off-white teeth", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#e8eaf0", "color": "#e8eaf0", "albedo": {"dominant": "#e8eaf0", "secondary": ["#c9ccd6", "#f6f7fb"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#e8eaf0", "#c9ccd6", "#f6f7fb"], "pattern": "none", "amplitude": 0.03, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.35, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "clearcoat": 0.3},
    options
  );
  materialMap["sclera-eye"] = createSculptMaterial(
    "sclera-eye",
    {"id": "sclera-eye", "name": "Eye sclera", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#c8c6a8", "color": "#c8c6a8", "albedo": {"dominant": "#c8c6a8", "secondary": ["#a8a58a"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#c8c6a8", "#a8a58a"], "pattern": "none", "amplitude": 0.03, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.3, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "clearcoat": 0.5},
    options
  );
  materialMap["iris-amber"] = createSculptMaterial(
    "iris-amber",
    {"id": "iris-amber", "name": "Amber iris and black pupil", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#c9a85a", "color": "#c9a85a", "albedo": {"dominant": "#c9a85a", "secondary": ["#8a6a28", "#0a0a08"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#c9a85a", "#8a6a28", "#0a0a08"], "pattern": "radial", "amplitude": 0.2, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.25, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}, "clearcoat": 0.5},
    options
  );
  materialMap["mouth-dark"] = createSculptMaterial(
    "mouth-dark",
    {"id": "mouth-dark", "name": "Dark mouth interior", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#14140f", "color": "#14140f", "albedo": {"dominant": "#14140f", "secondary": ["#0a0a08", "#2a2e3a"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#14140f", "#0a0a08", "#2a2e3a"], "pattern": "none", "amplitude": 0.02, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.7, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["rod-metal"] = createSculptMaterial(
    "rod-metal",
    {"id": "rod-metal", "name": "Pale brushed metal rod", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#c8d0dc", "color": "#c8d0dc", "albedo": {"dominant": "#c8d0dc", "secondary": ["#8d9bb0", "#e6ecf4"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#c8d0dc", "#8d9bb0", "#e6ecf4"], "pattern": "streaked", "amplitude": 0.05, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.4, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.8, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["endo-steel"] = createSculptMaterial(
    "endo-steel",
    {"id": "endo-steel", "name": "Blue-grey endoskeleton steel", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#4a5266", "color": "#4a5266", "albedo": {"dominant": "#4a5266", "secondary": ["#2a2e3a", "#8d9bb0"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#4a5266", "#2a2e3a", "#8d9bb0"], "pattern": "none", "amplitude": 0.04, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.45, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.7, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fine-grain", "amplitude": 0.05, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["bowtie-purple"] = createSculptMaterial(
    "bowtie-purple",
    {"id": "bowtie-purple", "name": "Purple satin bow tie", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#3a1a5a", "color": "#3a1a5a", "albedo": {"dominant": "#3a1a5a", "secondary": ["#4c2a78", "#24103c"], "samplingNotes": "sampled from reference crop of this region"}, "colorVariation": {"palette": ["#3a1a5a", "#4c2a78", "#24103c"], "pattern": "mottled", "amplitude": 0.15, "heightCorrelation": 0.4}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [2.0, 2.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world/object-scale detail; do not stretch micro detail with component scale."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.35, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.6, "variation": 0.12, "map": "independent-procedural-field", "localResponse": "rougher in creases, smoother on raised ridges"}, "metalness": {"base": 0.0, "variation": 0.05}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "fur-felt-mottle", "amplitude": 0.4, "scale": 18.0}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.3, "contactShadowBias": 0.35, "notes": "darken creases, jaw rim, mouth interior and seams"}, "wear": {"edgeWear": 0.1, "scratches": [], "chips": []}, "dirt": {"amount": 0.1, "cavityBias": 0.7, "color": "#2a2410"}, "localOverrides": [{"id": "bowtie-fold-sheen", "region": "fold ridges", "roughness": 0.45, "evidenceRefs": ["bowtie-evidence"]}], "shaderNotes": ["Prefer MeshPhysicalMaterial when clearcoat, sheen, transmission, or thin-surface response is observed; otherwise use MeshStandardMaterial-compatible PBR channels.", "Generate albedo, roughness, height/normal, and AO independently; never alias albedo into roughness.", "Use normal/bump/displacement only when they map to observed surface relief.", "Use displacement geometry when the observed relief changes the close-up silhouette; texture-only relief is insufficient there.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "notes": "Replace with image-derived color, roughness, noise, and edge-wear notes.", "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_albedo.png", "url": "fur_albedo.png", "channel": "albedo", "source": "reference-pixel-extraction"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_roughness.png", "url": "fur_roughness.png", "channel": "roughness", "source": "reference-pixel-extraction"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_height.png", "url": "fur_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_normal.png", "url": "fur_normal.png", "channel": "normal", "source": "reference-pixel-extraction"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/pbr/fur/fur_ao.png", "url": "fur_ao.png", "channel": "ao", "source": "reference-pixel-extraction"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1308, "mapSize": 1024, "cropBBoxPixels": {"x": 0, "y": 0, "width": 736, "height": 1308}, "mask": {"backgroundColor": "#FEFEFE", "backgroundNoise": 1.732, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.7054}, "mapStats": {"valueRange": 0.5777, "heightP90Gradient": 0.06969, "roughnessBase": 0.721, "roughnessVariation": 0.13, "normalStrength": 0.238, "blurRadius": 21}, "palette": ["#766F2C", "#403A15", "#090907", "#2F2A5D", "#989F90"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );

  const nodes: Record<string, THREE.Object3D> = { root };
  const meshes: Record<string, THREE.Mesh> = {};
  const sockets: Record<string, THREE.Object3D> = {};
  const colliders: Record<string, unknown> = {};
  const destructionGroups: Record<string, THREE.Object3D[]> = {};

  const endpoint_head_root_0 = makeAttachmentEndpoint(null);
  const node_head_root_0 = new THREE.Group();
  node_head_root_0.name = "Head root group__pivot";
  node_head_root_0.scale.set(1, 1, 1);
  if (endpoint_head_root_0) {
    node_head_root_0.position.copy(endpoint_head_root_0.start);
    node_head_root_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_head_root_0.position.set(0.0, 0.0, 0.0);
    node_head_root_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_head_root_0.userData.sculptComponent = {"id": "head-root", "name": "Head root group", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "skull dome reads as one continuous felted surface with no seams in the reference", "geometryDescriptor": {"topologyIntent": "squashed-sphere skull 1.0 wide : 0.85 tall, yaw -20deg", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 2.0, "height": 1.75, "depth": 2.0, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "brow-ridge-above-visible-eye", "description": "raised brow ridge arching over visible eye", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object", "face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_head_root_0.userData.actionProfile = {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["root"] ?? root).add(node_head_root_0);
  nodes["head-root"] = node_head_root_0;
  const mesh_head_root_0Geometry = endpoint_head_root_0
    ? new THREE.CylinderGeometry(endpoint_head_root_0.endRadius, endpoint_head_root_0.baseRadius, endpoint_head_root_0.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_head_root_0) {
    mesh_head_root_0Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_head_root_0 = new THREE.Mesh(
    mesh_head_root_0Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_head_root_0.name = "Head root group";
  if (endpoint_head_root_0) {
    mesh_head_root_0.position.copy(endpoint_head_root_0.midpoint);
    mesh_head_root_0.quaternion.copy(endpoint_head_root_0.quaternion);
  }
  mesh_head_root_0.castShadow = options.castShadow ?? true;
  mesh_head_root_0.receiveShadow = options.receiveShadow ?? true;
  mesh_head_root_0.userData.sculptComponent = {"id": "head-root", "name": "Head root group", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "skull dome reads as one continuous felted surface with no seams in the reference", "geometryDescriptor": {"topologyIntent": "squashed-sphere skull 1.0 wide : 0.85 tall, yaw -20deg", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 2.0, "height": 1.75, "depth": 2.0, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "root", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "brow-ridge-above-visible-eye", "description": "raised brow ridge arching over visible eye", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object", "face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_head_root_0.add(mesh_head_root_0);
  meshes["head-root"] = mesh_head_root_0;
  colliders["head-root"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_head_root_0);

  const endpoint_snout_1 = makeAttachmentEndpoint(null);
  const node_snout_1 = new THREE.Group();
  node_snout_1.name = "Wedge snout__pivot";
  node_snout_1.scale.set(1, 1, 1);
  if (endpoint_snout_1) {
    node_snout_1.position.copy(endpoint_snout_1.start);
    node_snout_1.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_snout_1.position.set(0.05, -0.7, 0.9);
    node_snout_1.rotation.set(0.0, 0.0, 0.0);
  }
  node_snout_1.userData.sculptComponent = {"id": "snout", "name": "Wedge snout", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "snout is a single smooth tapering mass sculpted into the skull", "geometryDescriptor": {"topologyIntent": "long wedge snout tapering to nose, lofted ellipsoid with cheek bulge", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-snout", "localStart": [0, 0, 0], "localEnd": [0.05, -0.7, 0.9], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5, "height": 0.8, "depth": 1.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.05, -0.7, 0.9], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "body", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "whisker-dot-cluster-viewer-right", "description": "4-5 black whisker dots right of nose", "kind": "decal"}, {"id": "whisker-dot-cluster-viewer-left", "description": "3-4 black whisker dots left of nose", "kind": "decal"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_snout_1.userData.actionProfile = {"animationRole": "body", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_snout_1);
  nodes["snout"] = node_snout_1;
  const mesh_snout_1Geometry = endpoint_snout_1
    ? new THREE.CylinderGeometry(endpoint_snout_1.endRadius, endpoint_snout_1.baseRadius, endpoint_snout_1.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_snout_1) {
    mesh_snout_1Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_snout_1 = new THREE.Mesh(
    mesh_snout_1Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_snout_1.name = "Wedge snout";
  if (endpoint_snout_1) {
    mesh_snout_1.position.copy(endpoint_snout_1.midpoint);
    mesh_snout_1.quaternion.copy(endpoint_snout_1.quaternion);
  }
  mesh_snout_1.castShadow = options.castShadow ?? true;
  mesh_snout_1.receiveShadow = options.receiveShadow ?? true;
  mesh_snout_1.userData.sculptComponent = {"id": "snout", "name": "Wedge snout", "level": "macro", "role": "body", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "snout is a single smooth tapering mass sculpted into the skull", "geometryDescriptor": {"topologyIntent": "long wedge snout tapering to nose, lofted ellipsoid with cheek bulge", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-snout", "localStart": [0, 0, 0], "localEnd": [0.05, -0.7, 0.9], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5, "height": 0.8, "depth": 1.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.05, -0.7, 0.9], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "body", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "whisker-dot-cluster-viewer-right", "description": "4-5 black whisker dots right of nose", "kind": "decal"}, {"id": "whisker-dot-cluster-viewer-left", "description": "3-4 black whisker dots left of nose", "kind": "decal"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_snout_1.add(mesh_snout_1);
  meshes["snout"] = mesh_snout_1;
  colliders["snout"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_snout_1);

  const endpoint_jaw_2 = makeAttachmentEndpoint(null);
  const node_jaw_2 = new THREE.Group();
  node_jaw_2.name = "Hinged lower jaw__pivot";
  node_jaw_2.scale.set(1, 1, 1);
  if (endpoint_jaw_2) {
    node_jaw_2.position.copy(endpoint_jaw_2.start);
    node_jaw_2.rotation.set(0.2, 0.0, 0.0);
  } else {
    node_jaw_2.position.set(-0.17, -1.55, 0.5);
    node_jaw_2.rotation.set(0.2, 0.0, 0.0);
  }
  node_jaw_2.userData.sculptComponent = {"id": "jaw", "name": "Hinged lower jaw", "level": "macro", "role": "jaw", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "lower jaw is a shell with visible hollow interior and rim", "geometryDescriptor": {"topologyIntent": "open hinge jaw ~25deg, shell with rim lip", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-jaw", "localStart": [0, 0, 0], "localEnd": [-0.17, -1.55, 0.5], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.05, "height": 1.35, "depth": 1.5, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.17, -1.55, 0.5], "rotation": [0.2, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "jaw", "pivot": {"mode": "custom", "localPosition": [0, 0.3, -0.6], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "lower-teeth-row", "description": "lower row of ~8 rounded teeth", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_jaw_2.userData.actionProfile = {"animationRole": "jaw", "pivot": {"mode": "custom", "localPosition": [0, 0.3, -0.6], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_jaw_2);
  nodes["jaw"] = node_jaw_2;
  const mesh_jaw_2Geometry = endpoint_jaw_2
    ? new THREE.CylinderGeometry(endpoint_jaw_2.endRadius, endpoint_jaw_2.baseRadius, endpoint_jaw_2.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_jaw_2) {
    mesh_jaw_2Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_jaw_2 = new THREE.Mesh(
    mesh_jaw_2Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_jaw_2.name = "Hinged lower jaw";
  if (endpoint_jaw_2) {
    mesh_jaw_2.position.copy(endpoint_jaw_2.midpoint);
    mesh_jaw_2.quaternion.copy(endpoint_jaw_2.quaternion);
  }
  mesh_jaw_2.castShadow = options.castShadow ?? true;
  mesh_jaw_2.receiveShadow = options.receiveShadow ?? true;
  mesh_jaw_2.userData.sculptComponent = {"id": "jaw", "name": "Hinged lower jaw", "level": "macro", "role": "jaw", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "lower jaw is a shell with visible hollow interior and rim", "geometryDescriptor": {"topologyIntent": "open hinge jaw ~25deg, shell with rim lip", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-jaw", "localStart": [0, 0, 0], "localEnd": [-0.17, -1.55, 0.5], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.05, "height": 1.35, "depth": 1.5, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.17, -1.55, 0.5], "rotation": [0.2, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "jaw", "pivot": {"mode": "custom", "localPosition": [0, 0.3, -0.6], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "lower-teeth-row", "description": "lower row of ~8 rounded teeth", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_jaw_2.add(mesh_jaw_2);
  meshes["jaw"] = mesh_jaw_2;
  colliders["jaw"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_jaw_2);

  const endpoint_ear_left_3 = makeAttachmentEndpoint(null);
  const node_ear_left_3 = new THREE.Group();
  node_ear_left_3.name = "Ear disc viewer-left__pivot";
  node_ear_left_3.scale.set(1, 1, 1);
  if (endpoint_ear_left_3) {
    node_ear_left_3.position.copy(endpoint_ear_left_3.start);
    node_ear_left_3.rotation.set(0.0, 0.0, 0.35);
  } else {
    node_ear_left_3.position.set(-1.25, 1.35, -0.3);
    node_ear_left_3.rotation.set(0.0, 0.0, 0.35);
  }
  node_ear_left_3.userData.sculptComponent = {"id": "ear-left", "name": "Ear disc viewer-left", "level": "macro", "role": "ear", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "conforming-shell", "topologyRationale": "ear is a rolled-rim concave disc with inner dish seen in reference", "geometryDescriptor": {"topologyIntent": "large round concave disc with thick rolled rim", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-ear-left", "localStart": [0, 0, 0], "localEnd": [-1.25, 1.35, -0.3], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.15, "height": 1.3, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [-1.25, 1.35, -0.3], "rotation": [0, 0, 0.35], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "left-round-ear-disc", "description": "large concave round ear disc, inner dish darker", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_left_3.userData.actionProfile = {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_ear_left_3);
  nodes["ear-left"] = node_ear_left_3;
  const mesh_ear_left_3Geometry = endpoint_ear_left_3
    ? new THREE.CylinderGeometry(endpoint_ear_left_3.endRadius, endpoint_ear_left_3.baseRadius, endpoint_ear_left_3.length, 32, 12)
    : new THREE.TorusGeometry(0.45, 0.08, 24, 96);
  if (!endpoint_ear_left_3) {
    mesh_ear_left_3Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_ear_left_3 = new THREE.Mesh(
    mesh_ear_left_3Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_ear_left_3.name = "Ear disc viewer-left";
  if (endpoint_ear_left_3) {
    mesh_ear_left_3.position.copy(endpoint_ear_left_3.midpoint);
    mesh_ear_left_3.quaternion.copy(endpoint_ear_left_3.quaternion);
  }
  mesh_ear_left_3.castShadow = options.castShadow ?? true;
  mesh_ear_left_3.receiveShadow = options.receiveShadow ?? true;
  mesh_ear_left_3.userData.sculptComponent = {"id": "ear-left", "name": "Ear disc viewer-left", "level": "macro", "role": "ear", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "conforming-shell", "topologyRationale": "ear is a rolled-rim concave disc with inner dish seen in reference", "geometryDescriptor": {"topologyIntent": "large round concave disc with thick rolled rim", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-ear-left", "localStart": [0, 0, 0], "localEnd": [-1.25, 1.35, -0.3], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.15, "height": 1.3, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [-1.25, 1.35, -0.3], "rotation": [0, 0, 0.35], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "left-round-ear-disc", "description": "large concave round ear disc, inner dish darker", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_left_3.add(mesh_ear_left_3);
  meshes["ear-left"] = mesh_ear_left_3;
  colliders["ear-left"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_ear_left_3);

  const endpoint_ear_right_4 = makeAttachmentEndpoint(null);
  const node_ear_right_4 = new THREE.Group();
  node_ear_right_4.name = "Ear disc viewer-right__pivot";
  node_ear_right_4.scale.set(1, 1, 1);
  if (endpoint_ear_right_4) {
    node_ear_right_4.position.copy(endpoint_ear_right_4.start);
    node_ear_right_4.rotation.set(0.0, 0.0, -0.3);
  } else {
    node_ear_right_4.position.set(1.4, 0.85, -0.4);
    node_ear_right_4.rotation.set(0.0, 0.0, -0.3);
  }
  node_ear_right_4.userData.sculptComponent = {"id": "ear-right", "name": "Ear disc viewer-right", "level": "macro", "role": "ear", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "conforming-shell", "topologyRationale": "mirror ear disc, foreshortened by yaw", "geometryDescriptor": {"topologyIntent": "second ear disc, foreshortened", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-ear-right", "localStart": [0, 0, 0], "localEnd": [1.4, 0.85, -0.4], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 1.2, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [1.4, 0.85, -0.4], "rotation": [0, 0, -0.3], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "right-round-ear-disc", "description": "foreshortened concave ear disc viewer-right", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_right_4.userData.actionProfile = {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_ear_right_4);
  nodes["ear-right"] = node_ear_right_4;
  const mesh_ear_right_4Geometry = endpoint_ear_right_4
    ? new THREE.CylinderGeometry(endpoint_ear_right_4.endRadius, endpoint_ear_right_4.baseRadius, endpoint_ear_right_4.length, 32, 12)
    : new THREE.TorusGeometry(0.45, 0.08, 24, 96);
  if (!endpoint_ear_right_4) {
    mesh_ear_right_4Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_ear_right_4 = new THREE.Mesh(
    mesh_ear_right_4Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_ear_right_4.name = "Ear disc viewer-right";
  if (endpoint_ear_right_4) {
    mesh_ear_right_4.position.copy(endpoint_ear_right_4.midpoint);
    mesh_ear_right_4.quaternion.copy(endpoint_ear_right_4.quaternion);
  }
  mesh_ear_right_4.castShadow = options.castShadow ?? true;
  mesh_ear_right_4.receiveShadow = options.receiveShadow ?? true;
  mesh_ear_right_4.userData.sculptComponent = {"id": "ear-right", "name": "Ear disc viewer-right", "level": "macro", "role": "ear", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "conforming-shell", "topologyRationale": "mirror ear disc, foreshortened by yaw", "geometryDescriptor": {"topologyIntent": "second ear disc, foreshortened", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-ear-right", "localStart": [0, 0, 0], "localEnd": [1.4, 0.85, -0.4], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 1.2, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [1.4, 0.85, -0.4], "rotation": [0, 0, -0.3], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "ear", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "right-round-ear-disc", "description": "foreshortened concave ear disc viewer-right", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_right_4.add(mesh_ear_right_4);
  meshes["ear-right"] = mesh_ear_right_4;
  colliders["ear-right"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_ear_right_4);

  const attachment_eyepatch_5 = {"parentId": "head-root", "parentSocket": "head-root-socket-eyepatch", "localStart": [0, 0, 0], "localEnd": [-0.25, 0.25, 0.9], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]};
  const endpoint_eyepatch_5 = makeAttachmentEndpoint(attachment_eyepatch_5);
  const node_eyepatch_5 = new THREE.Group();
  node_eyepatch_5.name = "Star-print eyepatch band__pivot";
  node_eyepatch_5.scale.set(1, 1, 1);
  if (endpoint_eyepatch_5) {
    node_eyepatch_5.position.copy(endpoint_eyepatch_5.start);
    node_eyepatch_5.rotation.set(0.0, 0.0, 0.35);
  } else {
    node_eyepatch_5.position.set(-0.25, 0.25, 0.9);
    node_eyepatch_5.rotation.set(0.0, 0.0, 0.35);
  }
  node_eyepatch_5.userData.sculptComponent = {"id": "eyepatch", "name": "Star-print eyepatch band", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "tube", "topologyClass": "conforming-shell", "topologyRationale": "cloth band bends around skull and is lit as a separate surface", "geometryDescriptor": {"topologyIntent": "curved band hugging the skull over left eye", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-eyepatch", "localStart": [0, 0, 0], "localEnd": [-0.25, 0.25, 0.9], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.8, "height": 0.5, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.25, 0.25, 0.9], "rotation": [0, 0, 0.35], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "eyepatch-cloth", "materialLayers": ["eyepatch-cloth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "purple-star-eyepatch", "description": "indigo cloth band with ~10 pale star outlines", "kind": "linework"}], "surfaceDetail": {"macroRoughness": 0.8, "microRoughness": 0.8500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["patch-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 42, 134, 1.0)", "secondaryAlbedo": "rgba(42, 29, 102, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_eyepatch_5.userData.actionProfile = {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_eyepatch_5);
  nodes["eyepatch"] = node_eyepatch_5;
  const mesh_eyepatch_5Geometry = endpoint_eyepatch_5
    ? new THREE.CylinderGeometry(endpoint_eyepatch_5.endRadius, endpoint_eyepatch_5.baseRadius, endpoint_eyepatch_5.length, 32, 12)
    : buildTubeGeometry({"points": [[0.0, -0.5, 0.0], [0.0, 0.5, 0.0]], "radius": 0.05, "closed": false});
  if (!endpoint_eyepatch_5) {
    mesh_eyepatch_5Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_eyepatch_5 = new THREE.Mesh(
    mesh_eyepatch_5Geometry,
    materialMap["eyepatch-cloth"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eyepatch_5.name = "Star-print eyepatch band";
  if (endpoint_eyepatch_5) {
    mesh_eyepatch_5.position.copy(endpoint_eyepatch_5.midpoint);
    mesh_eyepatch_5.quaternion.copy(endpoint_eyepatch_5.quaternion);
  }
  mesh_eyepatch_5.castShadow = options.castShadow ?? true;
  mesh_eyepatch_5.receiveShadow = options.receiveShadow ?? true;
  mesh_eyepatch_5.userData.sculptComponent = {"id": "eyepatch", "name": "Star-print eyepatch band", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "tube", "topologyClass": "conforming-shell", "topologyRationale": "cloth band bends around skull and is lit as a separate surface", "geometryDescriptor": {"topologyIntent": "curved band hugging the skull over left eye", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-eyepatch", "localStart": [0, 0, 0], "localEnd": [-0.25, 0.25, 0.9], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.8, "height": 0.5, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.25, 0.25, 0.9], "rotation": [0, 0, 0.35], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "eyepatch-cloth", "materialLayers": ["eyepatch-cloth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "purple-star-eyepatch", "description": "indigo cloth band with ~10 pale star outlines", "kind": "linework"}], "surfaceDetail": {"macroRoughness": 0.8, "microRoughness": 0.8500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["patch-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 42, 134, 1.0)", "secondaryAlbedo": "rgba(42, 29, 102, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_eyepatch_5.add(mesh_eyepatch_5);
  meshes["eyepatch"] = mesh_eyepatch_5;
  colliders["eyepatch"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_eyepatch_5);

  const endpoint_eye_6 = makeAttachmentEndpoint(null);
  const node_eye_6 = new THREE.Group();
  node_eye_6.name = "Visible eye assembly__pivot";
  node_eye_6.scale.set(1, 1, 1);
  if (endpoint_eye_6) {
    node_eye_6.position.copy(endpoint_eye_6.start);
    node_eye_6.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_eye_6.position.set(0.5, -0.27, 0.85);
    node_eye_6.rotation.set(0.0, 0.0, 0.0);
  }
  node_eye_6.userData.sculptComponent = {"id": "eye", "name": "Visible eye assembly", "level": "meso", "role": "eye", "importance": 1.0, "confidence": 0.5, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Visible eye assembly: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "sclera sphere seated in socket under brow", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-eye", "localStart": [0, 0, 0], "localEnd": [0.5, -0.27, 0.85], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.35, "height": 0.35, "depth": 0.35, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.5, -0.27, 0.85], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "sclera-eye", "materialLayers": ["sclera-eye"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "eye-socket-lids", "description": "upper lid and lower lash ridge", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.3, "microRoughness": 0.35, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 198, 168, 1.0)", "secondaryAlbedo": "rgba(168, 165, 138, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_eye_6.userData.actionProfile = {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_eye_6);
  nodes["eye"] = node_eye_6;
  const mesh_eye_6Geometry = endpoint_eye_6
    ? new THREE.CylinderGeometry(endpoint_eye_6.endRadius, endpoint_eye_6.baseRadius, endpoint_eye_6.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_eye_6) {
    mesh_eye_6Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_eye_6 = new THREE.Mesh(
    mesh_eye_6Geometry,
    materialMap["sclera-eye"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eye_6.name = "Visible eye assembly";
  if (endpoint_eye_6) {
    mesh_eye_6.position.copy(endpoint_eye_6.midpoint);
    mesh_eye_6.quaternion.copy(endpoint_eye_6.quaternion);
  }
  mesh_eye_6.castShadow = options.castShadow ?? true;
  mesh_eye_6.receiveShadow = options.receiveShadow ?? true;
  mesh_eye_6.userData.sculptComponent = {"id": "eye", "name": "Visible eye assembly", "level": "meso", "role": "eye", "importance": 1.0, "confidence": 0.5, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Visible eye assembly: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "sclera sphere seated in socket under brow", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-eye", "localStart": [0, 0, 0], "localEnd": [0.5, -0.27, 0.85], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.35, "height": 0.35, "depth": 0.35, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.5, -0.27, 0.85], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "sclera-eye", "materialLayers": ["sclera-eye"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "eye-socket-lids", "description": "upper lid and lower lash ridge", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.3, "microRoughness": 0.35, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 198, 168, 1.0)", "secondaryAlbedo": "rgba(168, 165, 138, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_eye_6.add(mesh_eye_6);
  meshes["eye"] = mesh_eye_6;
  colliders["eye"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_eye_6);

  const endpoint_nose_7 = makeAttachmentEndpoint(null);
  const node_nose_7 = new THREE.Group();
  node_nose_7.name = "Glossy nose__pivot";
  node_nose_7.scale.set(1, 1, 1);
  if (endpoint_nose_7) {
    node_nose_7.position.copy(endpoint_nose_7.start);
    node_nose_7.rotation.set(0.0, 0.0, -0.2);
  } else {
    node_nose_7.position.set(0.25, 0.2, 0.6);
    node_nose_7.rotation.set(0.0, 0.0, -0.2);
  }
  node_nose_7.userData.sculptComponent = {"id": "nose", "name": "Glossy nose", "level": "meso", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Glossy nose: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "glossy black ellipsoid nose pad with specular highlight", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-nose", "localStart": [0, 0, 0], "localEnd": [0.25, 0.2, 0.6], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.55, "height": 0.3, "depth": 0.45, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.25, 0.2, 0.6], "rotation": [0.0, 0.0, -0.2], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "nose-gloss", "materialLayers": ["nose-gloss"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "glossy-black-nose", "description": "black high-gloss nose pad", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.25, "microRoughness": 0.3, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(30, 31, 26, 1.0)", "secondaryAlbedo": "rgba(12, 12, 10, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_nose_7.userData.actionProfile = {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["snout"] ?? root).add(node_nose_7);
  nodes["nose"] = node_nose_7;
  const mesh_nose_7Geometry = endpoint_nose_7
    ? new THREE.CylinderGeometry(endpoint_nose_7.endRadius, endpoint_nose_7.baseRadius, endpoint_nose_7.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_nose_7) {
    mesh_nose_7Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_nose_7 = new THREE.Mesh(
    mesh_nose_7Geometry,
    materialMap["nose-gloss"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_nose_7.name = "Glossy nose";
  if (endpoint_nose_7) {
    mesh_nose_7.position.copy(endpoint_nose_7.midpoint);
    mesh_nose_7.quaternion.copy(endpoint_nose_7.quaternion);
  }
  mesh_nose_7.castShadow = options.castShadow ?? true;
  mesh_nose_7.receiveShadow = options.receiveShadow ?? true;
  mesh_nose_7.userData.sculptComponent = {"id": "nose", "name": "Glossy nose", "level": "meso", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Glossy nose: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "glossy black ellipsoid nose pad with specular highlight", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-nose", "localStart": [0, 0, 0], "localEnd": [0.25, 0.2, 0.6], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.55, "height": 0.3, "depth": 0.45, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.25, 0.2, 0.6], "rotation": [0.0, 0.0, -0.2], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "nose-gloss", "materialLayers": ["nose-gloss"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "glossy-black-nose", "description": "black high-gloss nose pad", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.25, "microRoughness": 0.3, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(30, 31, 26, 1.0)", "secondaryAlbedo": "rgba(12, 12, 10, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_nose_7.add(mesh_nose_7);
  meshes["nose"] = mesh_nose_7;
  colliders["nose"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_nose_7);

  const endpoint_cheek_left_8 = makeAttachmentEndpoint(null);
  const node_cheek_left_8 = new THREE.Group();
  node_cheek_left_8.name = "Cheek flap viewer-left__pivot";
  node_cheek_left_8.scale.set(1, 1, 1);
  if (endpoint_cheek_left_8) {
    node_cheek_left_8.position.copy(endpoint_cheek_left_8.start);
    node_cheek_left_8.rotation.set(0.0, 0.0, 0.05);
  } else {
    node_cheek_left_8.position.set(-1.2, -0.5, 0.2);
    node_cheek_left_8.rotation.set(0.0, 0.0, 0.05);
  }
  node_cheek_left_8.userData.sculptComponent = {"id": "cheek-left", "name": "Cheek flap viewer-left", "level": "meso", "role": "flap", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "conforming-shell", "topologyRationale": "Cheek flap viewer-left: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "wing-like flap sweeping outward", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-cheek-left", "localStart": [0, 0, 0], "localEnd": [-1.2, -0.5, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5, "height": 0.3, "depth": 0.9, "units": "relative", "confidence": 0.6}, "transform": {"position": [-1.2, -0.5, 0.2], "rotation": [0, 0, 0.05], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cheek-flap-viewer-left", "description": "cheek flap sweeping outward-left", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_cheek_left_8.userData.actionProfile = {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_cheek_left_8);
  nodes["cheek-left"] = node_cheek_left_8;
  const mesh_cheek_left_8Geometry = endpoint_cheek_left_8
    ? new THREE.CylinderGeometry(endpoint_cheek_left_8.endRadius, endpoint_cheek_left_8.baseRadius, endpoint_cheek_left_8.length, 32, 12)
    : new THREE.PlaneGeometry(1, 1, 24, 24);
  if (!endpoint_cheek_left_8) {
    mesh_cheek_left_8Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_cheek_left_8 = new THREE.Mesh(
    mesh_cheek_left_8Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_cheek_left_8.name = "Cheek flap viewer-left";
  if (endpoint_cheek_left_8) {
    mesh_cheek_left_8.position.copy(endpoint_cheek_left_8.midpoint);
    mesh_cheek_left_8.quaternion.copy(endpoint_cheek_left_8.quaternion);
  }
  mesh_cheek_left_8.castShadow = options.castShadow ?? true;
  mesh_cheek_left_8.receiveShadow = options.receiveShadow ?? true;
  mesh_cheek_left_8.userData.sculptComponent = {"id": "cheek-left", "name": "Cheek flap viewer-left", "level": "meso", "role": "flap", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "conforming-shell", "topologyRationale": "Cheek flap viewer-left: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "wing-like flap sweeping outward", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-cheek-left", "localStart": [0, 0, 0], "localEnd": [-1.2, -0.5, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5, "height": 0.3, "depth": 0.9, "units": "relative", "confidence": 0.6}, "transform": {"position": [-1.2, -0.5, 0.2], "rotation": [0, 0, 0.05], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cheek-flap-viewer-left", "description": "cheek flap sweeping outward-left", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_cheek_left_8.add(mesh_cheek_left_8);
  meshes["cheek-left"] = mesh_cheek_left_8;
  colliders["cheek-left"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_cheek_left_8);

  const endpoint_cheek_right_9 = makeAttachmentEndpoint(null);
  const node_cheek_right_9 = new THREE.Group();
  node_cheek_right_9.name = "Cheek flap viewer-right__pivot";
  node_cheek_right_9.scale.set(1, 1, 1);
  if (endpoint_cheek_right_9) {
    node_cheek_right_9.position.copy(endpoint_cheek_right_9.start);
    node_cheek_right_9.rotation.set(0.0, 0.0, -0.2);
  } else {
    node_cheek_right_9.position.set(1.25, -0.9, 0.1);
    node_cheek_right_9.rotation.set(0.0, 0.0, -0.2);
  }
  node_cheek_right_9.userData.sculptComponent = {"id": "cheek-right", "name": "Cheek flap viewer-right", "level": "meso", "role": "flap", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "conforming-shell", "topologyRationale": "Cheek flap viewer-right: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "wing-like flap sweeping outward-right", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-cheek-right", "localStart": [0, 0, 0], "localEnd": [1.25, -0.9, 0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.95, "height": 0.3, "depth": 0.8, "units": "relative", "confidence": 0.6}, "transform": {"position": [1.25, -0.9, 0.1], "rotation": [0, 0, -0.2], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cheek-flap-viewer-right", "description": "cheek flap sweeping outward-right", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_cheek_right_9.userData.actionProfile = {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_cheek_right_9);
  nodes["cheek-right"] = node_cheek_right_9;
  const mesh_cheek_right_9Geometry = endpoint_cheek_right_9
    ? new THREE.CylinderGeometry(endpoint_cheek_right_9.endRadius, endpoint_cheek_right_9.baseRadius, endpoint_cheek_right_9.length, 32, 12)
    : new THREE.PlaneGeometry(1, 1, 24, 24);
  if (!endpoint_cheek_right_9) {
    mesh_cheek_right_9Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_cheek_right_9 = new THREE.Mesh(
    mesh_cheek_right_9Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_cheek_right_9.name = "Cheek flap viewer-right";
  if (endpoint_cheek_right_9) {
    mesh_cheek_right_9.position.copy(endpoint_cheek_right_9.midpoint);
    mesh_cheek_right_9.quaternion.copy(endpoint_cheek_right_9.quaternion);
  }
  mesh_cheek_right_9.castShadow = options.castShadow ?? true;
  mesh_cheek_right_9.receiveShadow = options.receiveShadow ?? true;
  mesh_cheek_right_9.userData.sculptComponent = {"id": "cheek-right", "name": "Cheek flap viewer-right", "level": "meso", "role": "flap", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "conforming-shell", "topologyRationale": "Cheek flap viewer-right: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "wing-like flap sweeping outward-right", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-cheek-right", "localStart": [0, 0, 0], "localEnd": [1.25, -0.9, 0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.95, "height": 0.3, "depth": 0.8, "units": "relative", "confidence": 0.6}, "transform": {"position": [1.25, -0.9, 0.1], "rotation": [0, 0, -0.2], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "flap", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "cheek-flap-viewer-right", "description": "cheek flap sweeping outward-right", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_cheek_right_9.add(mesh_cheek_right_9);
  meshes["cheek-right"] = mesh_cheek_right_9;
  colliders["cheek-right"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_cheek_right_9);

  const attachment_rod_left_10 = {"parentId": "head-root", "parentSocket": "head-root-socket-rod-left", "localStart": [0, 0, 0], "localEnd": [-0.85, 0.75, -0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]};
  const endpoint_rod_left_10 = makeAttachmentEndpoint(attachment_rod_left_10);
  const node_rod_left_10 = new THREE.Group();
  node_rod_left_10.name = "Ear support rod left__pivot";
  node_rod_left_10.scale.set(1, 1, 1);
  if (endpoint_rod_left_10) {
    node_rod_left_10.position.copy(endpoint_rod_left_10.start);
    node_rod_left_10.rotation.set(0.0, 0.0, 0.6);
  } else {
    node_rod_left_10.position.set(-0.85, 0.75, -0.1);
    node_rod_left_10.rotation.set(0.0, 0.0, 0.6);
  }
  node_rod_left_10.userData.sculptComponent = {"id": "rod-left", "name": "Ear support rod left", "level": "meso", "role": "connector", "importance": 1.0, "confidence": 0.5, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Ear support rod left: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale metal rod", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-rod-left", "localStart": [0, 0, 0], "localEnd": [-0.85, 0.75, -0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.5, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.85, 0.75, -0.1], "rotation": [0, 0, 0.6], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "ear-support-rods", "description": "thin pale metal rods holding ears", "kind": "fastener"}], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_rod_left_10.userData.actionProfile = {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_rod_left_10);
  nodes["rod-left"] = node_rod_left_10;
  const mesh_rod_left_10Geometry = endpoint_rod_left_10
    ? new THREE.CylinderGeometry(endpoint_rod_left_10.endRadius, endpoint_rod_left_10.baseRadius, endpoint_rod_left_10.length, 32, 12)
    : new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 16);
  if (!endpoint_rod_left_10) {
    mesh_rod_left_10Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rod_left_10 = new THREE.Mesh(
    mesh_rod_left_10Geometry,
    materialMap["rod-metal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rod_left_10.name = "Ear support rod left";
  if (endpoint_rod_left_10) {
    mesh_rod_left_10.position.copy(endpoint_rod_left_10.midpoint);
    mesh_rod_left_10.quaternion.copy(endpoint_rod_left_10.quaternion);
  }
  mesh_rod_left_10.castShadow = options.castShadow ?? true;
  mesh_rod_left_10.receiveShadow = options.receiveShadow ?? true;
  mesh_rod_left_10.userData.sculptComponent = {"id": "rod-left", "name": "Ear support rod left", "level": "meso", "role": "connector", "importance": 1.0, "confidence": 0.5, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Ear support rod left: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale metal rod", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-rod-left", "localStart": [0, 0, 0], "localEnd": [-0.85, 0.75, -0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.5, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.85, 0.75, -0.1], "rotation": [0, 0, 0.6], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "ear-support-rods", "description": "thin pale metal rods holding ears", "kind": "fastener"}], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_rod_left_10.add(mesh_rod_left_10);
  meshes["rod-left"] = mesh_rod_left_10;
  colliders["rod-left"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_rod_left_10);

  const attachment_rod_right_11 = {"parentId": "head-root", "parentSocket": "head-root-socket-rod-right", "localStart": [0, 0, 0], "localEnd": [0.9, 0.5, -0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]};
  const endpoint_rod_right_11 = makeAttachmentEndpoint(attachment_rod_right_11);
  const node_rod_right_11 = new THREE.Group();
  node_rod_right_11.name = "Ear support rod right__pivot";
  node_rod_right_11.scale.set(1, 1, 1);
  if (endpoint_rod_right_11) {
    node_rod_right_11.position.copy(endpoint_rod_right_11.start);
    node_rod_right_11.rotation.set(0.0, 0.0, -0.6);
  } else {
    node_rod_right_11.position.set(0.9, 0.5, -0.2);
    node_rod_right_11.rotation.set(0.0, 0.0, -0.6);
  }
  node_rod_right_11.userData.sculptComponent = {"id": "rod-right", "name": "Ear support rod right", "level": "meso", "role": "connector", "importance": 1.0, "confidence": 0.5, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Ear support rod right: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale metal rod", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-rod-right", "localStart": [0, 0, 0], "localEnd": [0.9, 0.5, -0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.5, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.9, 0.5, -0.2], "rotation": [0, 0, -0.6], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_rod_right_11.userData.actionProfile = {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_rod_right_11);
  nodes["rod-right"] = node_rod_right_11;
  const mesh_rod_right_11Geometry = endpoint_rod_right_11
    ? new THREE.CylinderGeometry(endpoint_rod_right_11.endRadius, endpoint_rod_right_11.baseRadius, endpoint_rod_right_11.length, 32, 12)
    : new THREE.CylinderGeometry(0.5, 0.5, 1, 48, 16);
  if (!endpoint_rod_right_11) {
    mesh_rod_right_11Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_rod_right_11 = new THREE.Mesh(
    mesh_rod_right_11Geometry,
    materialMap["rod-metal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_rod_right_11.name = "Ear support rod right";
  if (endpoint_rod_right_11) {
    mesh_rod_right_11.position.copy(endpoint_rod_right_11.midpoint);
    mesh_rod_right_11.quaternion.copy(endpoint_rod_right_11.quaternion);
  }
  mesh_rod_right_11.castShadow = options.castShadow ?? true;
  mesh_rod_right_11.receiveShadow = options.receiveShadow ?? true;
  mesh_rod_right_11.userData.sculptComponent = {"id": "rod-right", "name": "Ear support rod right", "level": "meso", "role": "connector", "importance": 1.0, "confidence": 0.5, "primitive": "cylinder", "topologyClass": "assembled-solid", "topologyRationale": "Ear support rod right: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale metal rod", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-rod-right", "localStart": [0, 0, 0], "localEnd": [0.9, 0.5, -0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.05, "height": 0.5, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.9, 0.5, -0.2], "rotation": [0, 0, -0.6], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "connector", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_rod_right_11.add(mesh_rod_right_11);
  meshes["rod-right"] = mesh_rod_right_11;
  colliders["rod-right"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_rod_right_11);

  const endpoint_mouth_interior_12 = makeAttachmentEndpoint(null);
  const node_mouth_interior_12 = new THREE.Group();
  node_mouth_interior_12.name = "Dark mouth lining shell__pivot";
  node_mouth_interior_12.scale.set(1, 1, 1);
  if (endpoint_mouth_interior_12) {
    node_mouth_interior_12.position.copy(endpoint_mouth_interior_12.start);
    node_mouth_interior_12.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_mouth_interior_12.position.set(0.1, 0.3, 0.0);
    node_mouth_interior_12.rotation.set(0.0, 0.0, 0.0);
  }
  node_mouth_interior_12.userData.sculptComponent = {"id": "mouth-interior", "name": "Dark mouth lining shell", "level": "meso", "role": "interior", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "Dark mouth lining shell: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "dark lining visible between open jaws", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-mouth-interior", "localStart": [0, 0, 0], "localEnd": [0.1, 0.3, 0.0], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.7, "height": 0.9, "depth": 1.0, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.1, 0.3, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "mouth-dark", "materialLayers": ["mouth-dark"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "mouth-endoskeleton-ribs", "description": "steel rib bands along inner jaw", "kind": "groove"}], "surfaceDetail": {"macroRoughness": 0.7, "microRoughness": 0.75, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 15, 1.0)", "secondaryAlbedo": "rgba(10, 10, 8, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_mouth_interior_12.userData.actionProfile = {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["jaw"] ?? root).add(node_mouth_interior_12);
  nodes["mouth-interior"] = node_mouth_interior_12;
  const mesh_mouth_interior_12Geometry = endpoint_mouth_interior_12
    ? new THREE.CylinderGeometry(endpoint_mouth_interior_12.endRadius, endpoint_mouth_interior_12.baseRadius, endpoint_mouth_interior_12.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_mouth_interior_12) {
    mesh_mouth_interior_12Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_mouth_interior_12 = new THREE.Mesh(
    mesh_mouth_interior_12Geometry,
    materialMap["mouth-dark"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouth_interior_12.name = "Dark mouth lining shell";
  if (endpoint_mouth_interior_12) {
    mesh_mouth_interior_12.position.copy(endpoint_mouth_interior_12.midpoint);
    mesh_mouth_interior_12.quaternion.copy(endpoint_mouth_interior_12.quaternion);
  }
  mesh_mouth_interior_12.castShadow = options.castShadow ?? true;
  mesh_mouth_interior_12.receiveShadow = options.receiveShadow ?? true;
  mesh_mouth_interior_12.userData.sculptComponent = {"id": "mouth-interior", "name": "Dark mouth lining shell", "level": "meso", "role": "interior", "importance": 1.0, "confidence": 0.5, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "Dark mouth lining shell: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "dark lining visible between open jaws", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-mouth-interior", "localStart": [0, 0, 0], "localEnd": [0.1, 0.3, 0.0], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.7, "height": 0.9, "depth": 1.0, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.1, 0.3, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "mouth-dark", "materialLayers": ["mouth-dark"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "mouth-endoskeleton-ribs", "description": "steel rib bands along inner jaw", "kind": "groove"}], "surfaceDetail": {"macroRoughness": 0.7, "microRoughness": 0.75, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 15, 1.0)", "secondaryAlbedo": "rgba(10, 10, 8, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_mouth_interior_12.add(mesh_mouth_interior_12);
  meshes["mouth-interior"] = mesh_mouth_interior_12;
  colliders["mouth-interior"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_mouth_interior_12);

  const endpoint_upper_teeth_13 = makeAttachmentEndpoint(null);
  const node_upper_teeth_13 = new THREE.Group();
  node_upper_teeth_13.name = "Upper teeth row__pivot";
  node_upper_teeth_13.scale.set(1, 1, 1);
  if (endpoint_upper_teeth_13) {
    node_upper_teeth_13.position.copy(endpoint_upper_teeth_13.start);
    node_upper_teeth_13.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_upper_teeth_13.position.set(0.0, -0.28, 0.2);
    node_upper_teeth_13.rotation.set(0.0, 0.0, 0.0);
  }
  node_upper_teeth_13.userData.sculptComponent = {"id": "upper-teeth", "name": "Upper teeth row", "level": "meso", "role": "teeth", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Upper teeth row: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "row of fang-like conical teeth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-upper-teeth", "localStart": [0, 0, 0], "localEnd": [0.0, -0.28, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.3, "height": 0.25, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, -0.28, 0.2], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "teeth", "materialLayers": ["teeth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "upper-teeth-row", "description": "upper row of ~9 pointed teeth with long fangs", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.35, "microRoughness": 0.39999999999999997, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 234, 240, 1.0)", "secondaryAlbedo": "rgba(201, 204, 214, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_upper_teeth_13.userData.actionProfile = {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["snout"] ?? root).add(node_upper_teeth_13);
  nodes["upper-teeth"] = node_upper_teeth_13;
  const mesh_upper_teeth_13Geometry = endpoint_upper_teeth_13
    ? new THREE.CylinderGeometry(endpoint_upper_teeth_13.endRadius, endpoint_upper_teeth_13.baseRadius, endpoint_upper_teeth_13.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_upper_teeth_13) {
    mesh_upper_teeth_13Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_upper_teeth_13 = new THREE.Mesh(
    mesh_upper_teeth_13Geometry,
    materialMap["teeth"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_upper_teeth_13.name = "Upper teeth row";
  if (endpoint_upper_teeth_13) {
    mesh_upper_teeth_13.position.copy(endpoint_upper_teeth_13.midpoint);
    mesh_upper_teeth_13.quaternion.copy(endpoint_upper_teeth_13.quaternion);
  }
  mesh_upper_teeth_13.castShadow = options.castShadow ?? true;
  mesh_upper_teeth_13.receiveShadow = options.receiveShadow ?? true;
  mesh_upper_teeth_13.userData.sculptComponent = {"id": "upper-teeth", "name": "Upper teeth row", "level": "meso", "role": "teeth", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Upper teeth row: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "row of fang-like conical teeth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-upper-teeth", "localStart": [0, 0, 0], "localEnd": [0.0, -0.28, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.3, "height": 0.25, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, -0.28, 0.2], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "teeth", "materialLayers": ["teeth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "upper-teeth-row", "description": "upper row of ~9 pointed teeth with long fangs", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.35, "microRoughness": 0.39999999999999997, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 234, 240, 1.0)", "secondaryAlbedo": "rgba(201, 204, 214, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_upper_teeth_13.add(mesh_upper_teeth_13);
  meshes["upper-teeth"] = mesh_upper_teeth_13;
  colliders["upper-teeth"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_upper_teeth_13);

  const endpoint_lower_teeth_14 = makeAttachmentEndpoint(null);
  const node_lower_teeth_14 = new THREE.Group();
  node_lower_teeth_14.name = "Lower teeth row__pivot";
  node_lower_teeth_14.scale.set(1, 1, 1);
  if (endpoint_lower_teeth_14) {
    node_lower_teeth_14.position.copy(endpoint_lower_teeth_14.start);
    node_lower_teeth_14.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_lower_teeth_14.position.set(0.0, 0.15, 0.5);
    node_lower_teeth_14.rotation.set(0.0, 0.0, 0.0);
  }
  node_lower_teeth_14.userData.sculptComponent = {"id": "lower-teeth", "name": "Lower teeth row", "level": "meso", "role": "teeth", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Lower teeth row: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "row of rounded teeth in jaw", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-lower-teeth", "localStart": [0, 0, 0], "localEnd": [0.0, 0.15, 0.5], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.3, "height": 0.22, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, 0.15, 0.5], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "teeth", "materialLayers": ["teeth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.35, "microRoughness": 0.39999999999999997, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 234, 240, 1.0)", "secondaryAlbedo": "rgba(201, 204, 214, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_lower_teeth_14.userData.actionProfile = {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["jaw"] ?? root).add(node_lower_teeth_14);
  nodes["lower-teeth"] = node_lower_teeth_14;
  const mesh_lower_teeth_14Geometry = endpoint_lower_teeth_14
    ? new THREE.CylinderGeometry(endpoint_lower_teeth_14.endRadius, endpoint_lower_teeth_14.baseRadius, endpoint_lower_teeth_14.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_lower_teeth_14) {
    mesh_lower_teeth_14Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_lower_teeth_14 = new THREE.Mesh(
    mesh_lower_teeth_14Geometry,
    materialMap["teeth"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_lower_teeth_14.name = "Lower teeth row";
  if (endpoint_lower_teeth_14) {
    mesh_lower_teeth_14.position.copy(endpoint_lower_teeth_14.midpoint);
    mesh_lower_teeth_14.quaternion.copy(endpoint_lower_teeth_14.quaternion);
  }
  mesh_lower_teeth_14.castShadow = options.castShadow ?? true;
  mesh_lower_teeth_14.receiveShadow = options.receiveShadow ?? true;
  mesh_lower_teeth_14.userData.sculptComponent = {"id": "lower-teeth", "name": "Lower teeth row", "level": "meso", "role": "teeth", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Lower teeth row: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "row of rounded teeth in jaw", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-lower-teeth", "localStart": [0, 0, 0], "localEnd": [0.0, 0.15, 0.5], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.3, "height": 0.22, "depth": 0.3, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, 0.15, 0.5], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "teeth", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "teeth", "materialLayers": ["teeth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.35, "microRoughness": 0.39999999999999997, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(232, 234, 240, 1.0)", "secondaryAlbedo": "rgba(201, 204, 214, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_lower_teeth_14.add(mesh_lower_teeth_14);
  meshes["lower-teeth"] = mesh_lower_teeth_14;
  colliders["lower-teeth"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_lower_teeth_14);

  const endpoint_collar_15 = makeAttachmentEndpoint(null);
  const node_collar_15 = new THREE.Group();
  node_collar_15.name = "Collar ring__pivot";
  node_collar_15.scale.set(1, 1, 1);
  if (endpoint_collar_15) {
    node_collar_15.position.copy(endpoint_collar_15.start);
    node_collar_15.rotation.set(1.57, 0.0, 0.0);
  } else {
    node_collar_15.position.set(0.0, -2.45, -0.2);
    node_collar_15.rotation.set(1.57, 0.0, 0.0);
  }
  node_collar_15.userData.sculptComponent = {"id": "collar", "name": "Collar ring", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "assembled-solid", "topologyRationale": "Collar ring: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale blue-grey ring below jaw", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-collar", "localStart": [0, 0, 0], "localEnd": [0.0, -2.45, -0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.15, "depth": 0.9, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, -2.45, -0.2], "rotation": [1.57, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "collar-ring", "description": "pale blue-grey collar ring", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_collar_15.userData.actionProfile = {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_collar_15);
  nodes["collar"] = node_collar_15;
  const mesh_collar_15Geometry = endpoint_collar_15
    ? new THREE.CylinderGeometry(endpoint_collar_15.endRadius, endpoint_collar_15.baseRadius, endpoint_collar_15.length, 32, 12)
    : new THREE.TorusGeometry(0.45, 0.08, 24, 96);
  if (!endpoint_collar_15) {
    mesh_collar_15Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_collar_15 = new THREE.Mesh(
    mesh_collar_15Geometry,
    materialMap["rod-metal"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_collar_15.name = "Collar ring";
  if (endpoint_collar_15) {
    mesh_collar_15.position.copy(endpoint_collar_15.midpoint);
    mesh_collar_15.quaternion.copy(endpoint_collar_15.quaternion);
  }
  mesh_collar_15.castShadow = options.castShadow ?? true;
  mesh_collar_15.receiveShadow = options.receiveShadow ?? true;
  mesh_collar_15.userData.sculptComponent = {"id": "collar", "name": "Collar ring", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "assembled-solid", "topologyRationale": "Collar ring: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin pale blue-grey ring below jaw", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-collar", "localStart": [0, 0, 0], "localEnd": [0.0, -2.45, -0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.15, "depth": 0.9, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, -2.45, -0.2], "rotation": [1.57, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "rod-metal", "materialLayers": ["rod-metal"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "collar-ring", "description": "pale blue-grey collar ring", "kind": "ridge"}], "surfaceDetail": {"macroRoughness": 0.4, "microRoughness": 0.45, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["full-object"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(200, 208, 220, 1.0)", "secondaryAlbedo": "rgba(141, 155, 176, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_collar_15.add(mesh_collar_15);
  meshes["collar"] = mesh_collar_15;
  colliders["collar"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_collar_15);

  const endpoint_bowtie_16 = makeAttachmentEndpoint(null);
  const node_bowtie_16 = new THREE.Group();
  node_bowtie_16.name = "Purple bow tie__pivot";
  node_bowtie_16.scale.set(1, 1, 1);
  if (endpoint_bowtie_16) {
    node_bowtie_16.position.copy(endpoint_bowtie_16.start);
    node_bowtie_16.rotation.set(0.0, 0.1, 0.1);
  } else {
    node_bowtie_16.position.set(-0.8, -2.6, 0.3);
    node_bowtie_16.rotation.set(0.0, 0.1, 0.1);
  }
  node_bowtie_16.userData.sculptComponent = {"id": "bowtie", "name": "Purple bow tie", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "box", "topologyClass": "conforming-shell", "topologyRationale": "Purple bow tie: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "bow tie two wings and knot", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-bowtie", "localStart": [0, 0, 0], "localEnd": [-0.8, -2.6, 0.3], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.4, "depth": 0.25, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.8, -2.6, 0.3], "rotation": [0, 0.1, 0.1], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bowtie-purple", "materialLayers": ["bowtie-purple"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "purple-bow-tie", "description": "satin purple bow tie with fold ridges", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.65, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["bowtie-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 26, 90, 1.0)", "secondaryAlbedo": "rgba(76, 42, 120, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_bowtie_16.userData.actionProfile = {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["head-root"] ?? root).add(node_bowtie_16);
  nodes["bowtie"] = node_bowtie_16;
  const mesh_bowtie_16Geometry = endpoint_bowtie_16
    ? new THREE.CylinderGeometry(endpoint_bowtie_16.endRadius, endpoint_bowtie_16.baseRadius, endpoint_bowtie_16.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_bowtie_16) {
    mesh_bowtie_16Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_bowtie_16 = new THREE.Mesh(
    mesh_bowtie_16Geometry,
    materialMap["bowtie-purple"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_bowtie_16.name = "Purple bow tie";
  if (endpoint_bowtie_16) {
    mesh_bowtie_16.position.copy(endpoint_bowtie_16.midpoint);
    mesh_bowtie_16.quaternion.copy(endpoint_bowtie_16.quaternion);
  }
  mesh_bowtie_16.castShadow = options.castShadow ?? true;
  mesh_bowtie_16.receiveShadow = options.receiveShadow ?? true;
  mesh_bowtie_16.userData.sculptComponent = {"id": "bowtie", "name": "Purple bow tie", "level": "meso", "role": "accessory", "importance": 1.0, "confidence": 0.5, "primitive": "box", "topologyClass": "conforming-shell", "topologyRationale": "Purple bow tie: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "bow tie two wings and knot", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "head-root", "attachment": {"parentId": "head-root", "parentSocket": "head-root-socket-bowtie", "localStart": [0, 0, 0], "localEnd": [-0.8, -2.6, 0.3], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.4, "depth": 0.25, "units": "relative", "confidence": 0.6}, "transform": {"position": [-0.8, -2.6, 0.3], "rotation": [0, 0.1, 0.1], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "accessory", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "bowtie-purple", "materialLayers": ["bowtie-purple"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "purple-bow-tie", "description": "satin purple bow tie with fold ridges", "kind": "contour"}], "surfaceDetail": {"macroRoughness": 0.6, "microRoughness": 0.65, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["bowtie-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 26, 90, 1.0)", "secondaryAlbedo": "rgba(76, 42, 120, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_bowtie_16.add(mesh_bowtie_16);
  meshes["bowtie"] = mesh_bowtie_16;
  colliders["bowtie"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_bowtie_16);

  const endpoint_iris_17 = makeAttachmentEndpoint(null);
  const node_iris_17 = new THREE.Group();
  node_iris_17.name = "Iris and pupil__pivot";
  node_iris_17.scale.set(1, 1, 1);
  if (endpoint_iris_17) {
    node_iris_17.position.copy(endpoint_iris_17.start);
    node_iris_17.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_iris_17.position.set(0.0, 0.0, 0.15);
    node_iris_17.rotation.set(0.0, 0.0, 0.0);
  }
  node_iris_17.userData.sculptComponent = {"id": "iris", "name": "Iris and pupil", "level": "micro", "role": "eye", "importance": 1.0, "confidence": 0.5, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Iris and pupil: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "amber disc with black pupil", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eye", "attachment": {"parentId": "eye", "parentSocket": "eye-socket-iris", "localStart": [0, 0, 0], "localEnd": [0.0, 0.0, 0.15], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.18, "height": 0.18, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, 0.0, 0.15], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "iris-amber", "materialLayers": ["iris-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "amber-iris-+-black-pupil", "description": "amber iris, black pupil, tiny catchlight", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.25, "microRoughness": 0.3, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 168, 90, 1.0)", "secondaryAlbedo": "rgba(138, 106, 40, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_iris_17.userData.actionProfile = {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["eye"] ?? root).add(node_iris_17);
  nodes["iris"] = node_iris_17;
  const mesh_iris_17Geometry = endpoint_iris_17
    ? new THREE.CylinderGeometry(endpoint_iris_17.endRadius, endpoint_iris_17.baseRadius, endpoint_iris_17.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_iris_17) {
    mesh_iris_17Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_iris_17 = new THREE.Mesh(
    mesh_iris_17Geometry,
    materialMap["iris-amber"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_iris_17.name = "Iris and pupil";
  if (endpoint_iris_17) {
    mesh_iris_17.position.copy(endpoint_iris_17.midpoint);
    mesh_iris_17.quaternion.copy(endpoint_iris_17.quaternion);
  }
  mesh_iris_17.castShadow = options.castShadow ?? true;
  mesh_iris_17.receiveShadow = options.receiveShadow ?? true;
  mesh_iris_17.userData.sculptComponent = {"id": "iris", "name": "Iris and pupil", "level": "micro", "role": "eye", "importance": 1.0, "confidence": 0.5, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Iris and pupil: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "amber disc with black pupil", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eye", "attachment": {"parentId": "eye", "parentSocket": "eye-socket-iris", "localStart": [0, 0, 0], "localEnd": [0.0, 0.0, 0.15], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.18, "height": 0.18, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.0, 0.0, 0.15], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "eye", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "iris-amber", "materialLayers": ["iris-amber"], "deformations": [], "joints": [], "seams": [], "localFeatures": [{"id": "amber-iris-+-black-pupil", "description": "amber iris, black pupil, tiny catchlight", "kind": "gloss"}], "surfaceDetail": {"macroRoughness": 0.25, "microRoughness": 0.3, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(201, 168, 90, 1.0)", "secondaryAlbedo": "rgba(138, 106, 40, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.7}};
  node_iris_17.add(mesh_iris_17);
  meshes["iris"] = mesh_iris_17;
  colliders["iris"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_iris_17);

  const endpoint_whisker_dots_18 = makeAttachmentEndpoint(null);
  const node_whisker_dots_18 = new THREE.Group();
  node_whisker_dots_18.name = "Whisker dots__pivot";
  node_whisker_dots_18.scale.set(1, 1, 1);
  if (endpoint_whisker_dots_18) {
    node_whisker_dots_18.position.copy(endpoint_whisker_dots_18.start);
    node_whisker_dots_18.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_whisker_dots_18.position.set(0.1, -0.05, 1.6);
    node_whisker_dots_18.rotation.set(0.0, 0.0, 0.0);
  }
  node_whisker_dots_18.userData.sculptComponent = {"id": "whisker-dots", "name": "Whisker dots", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "surface-relief", "topologyRationale": "Whisker dots: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "black raised dots", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-whisker-dots", "localStart": [0, 0, 0], "localEnd": [0.1, -0.05, 1.6], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.3, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.1, -0.05, 1.6], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "endo-steel", "materialLayers": ["endo-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(74, 82, 102, 1.0)", "secondaryAlbedo": "rgba(42, 46, 58, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_whisker_dots_18.userData.actionProfile = {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["snout"] ?? root).add(node_whisker_dots_18);
  nodes["whisker-dots"] = node_whisker_dots_18;
  const mesh_whisker_dots_18Geometry = endpoint_whisker_dots_18
    ? new THREE.CylinderGeometry(endpoint_whisker_dots_18.endRadius, endpoint_whisker_dots_18.baseRadius, endpoint_whisker_dots_18.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_whisker_dots_18) {
    mesh_whisker_dots_18Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_whisker_dots_18 = new THREE.Mesh(
    mesh_whisker_dots_18Geometry,
    materialMap["endo-steel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_whisker_dots_18.name = "Whisker dots";
  if (endpoint_whisker_dots_18) {
    mesh_whisker_dots_18.position.copy(endpoint_whisker_dots_18.midpoint);
    mesh_whisker_dots_18.quaternion.copy(endpoint_whisker_dots_18.quaternion);
  }
  mesh_whisker_dots_18.castShadow = options.castShadow ?? true;
  mesh_whisker_dots_18.receiveShadow = options.receiveShadow ?? true;
  mesh_whisker_dots_18.userData.sculptComponent = {"id": "whisker-dots", "name": "Whisker dots", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "surface-relief", "topologyRationale": "Whisker dots: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "black raised dots", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "snout", "attachment": {"parentId": "snout", "parentSocket": "snout-socket-whisker-dots", "localStart": [0, 0, 0], "localEnd": [0.1, -0.05, 1.6], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.3, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0.1, -0.05, 1.6], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "endo-steel", "materialLayers": ["endo-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["face-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(74, 82, 102, 1.0)", "secondaryAlbedo": "rgba(42, 46, 58, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_whisker_dots_18.add(mesh_whisker_dots_18);
  meshes["whisker-dots"] = mesh_whisker_dots_18;
  colliders["whisker-dots"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_whisker_dots_18);

  const endpoint_star_prints_19 = makeAttachmentEndpoint(null);
  const node_star_prints_19 = new THREE.Group();
  node_star_prints_19.name = "Eyepatch star prints__pivot";
  node_star_prints_19.scale.set(1, 1, 1);
  if (endpoint_star_prints_19) {
    node_star_prints_19.position.copy(endpoint_star_prints_19.start);
    node_star_prints_19.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_star_prints_19.position.set(0.0, 0.0, 0.11);
    node_star_prints_19.rotation.set(0.0, 0.0, 0.0);
  }
  node_star_prints_19.userData.sculptComponent = {"id": "star-prints", "name": "Eyepatch star prints", "level": "micro", "role": "decal", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "surface-relief", "topologyRationale": "Eyepatch star prints: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "pale star outlines on cloth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eyepatch", "attachment": {"parentId": "eyepatch", "parentSocket": "eyepatch-socket-star-prints", "localStart": [0, 0, 0], "localEnd": [0, 0, 0.11], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.4, "height": 0.4, "depth": 0.01, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0.11], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "eyepatch-cloth", "materialLayers": ["eyepatch-cloth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.8, "microRoughness": 0.8500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["patch-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 42, 134, 1.0)", "secondaryAlbedo": "rgba(42, 29, 102, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_star_prints_19.userData.actionProfile = {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["eyepatch"] ?? root).add(node_star_prints_19);
  nodes["star-prints"] = node_star_prints_19;
  const mesh_star_prints_19Geometry = endpoint_star_prints_19
    ? new THREE.CylinderGeometry(endpoint_star_prints_19.endRadius, endpoint_star_prints_19.baseRadius, endpoint_star_prints_19.length, 32, 12)
    : new THREE.PlaneGeometry(1, 1, 24, 24);
  if (!endpoint_star_prints_19) {
    mesh_star_prints_19Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_star_prints_19 = new THREE.Mesh(
    mesh_star_prints_19Geometry,
    materialMap["eyepatch-cloth"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_star_prints_19.name = "Eyepatch star prints";
  if (endpoint_star_prints_19) {
    mesh_star_prints_19.position.copy(endpoint_star_prints_19.midpoint);
    mesh_star_prints_19.quaternion.copy(endpoint_star_prints_19.quaternion);
  }
  mesh_star_prints_19.castShadow = options.castShadow ?? true;
  mesh_star_prints_19.receiveShadow = options.receiveShadow ?? true;
  mesh_star_prints_19.userData.sculptComponent = {"id": "star-prints", "name": "Eyepatch star prints", "level": "micro", "role": "decal", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "surface-relief", "topologyRationale": "Eyepatch star prints: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "pale star outlines on cloth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eyepatch", "attachment": {"parentId": "eyepatch", "parentSocket": "eyepatch-socket-star-prints", "localStart": [0, 0, 0], "localEnd": [0, 0, 0.11], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.4, "height": 0.4, "depth": 0.01, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0.11], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "eyepatch-cloth", "materialLayers": ["eyepatch-cloth"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.8, "microRoughness": 0.8500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["patch-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(58, 42, 134, 1.0)", "secondaryAlbedo": "rgba(42, 29, 102, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_star_prints_19.add(mesh_star_prints_19);
  meshes["star-prints"] = mesh_star_prints_19;
  colliders["star-prints"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_star_prints_19);

  const endpoint_endo_ribs_20 = makeAttachmentEndpoint(null);
  const node_endo_ribs_20 = new THREE.Group();
  node_endo_ribs_20.name = "Endoskeleton ribs__pivot";
  node_endo_ribs_20.scale.set(1, 1, 1);
  if (endpoint_endo_ribs_20) {
    node_endo_ribs_20.position.copy(endpoint_endo_ribs_20.start);
    node_endo_ribs_20.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_endo_ribs_20.position.set(0.0, 0.0, 0.2);
    node_endo_ribs_20.rotation.set(0.0, 0.0, 0.0);
  }
  node_endo_ribs_20.userData.sculptComponent = {"id": "endo-ribs", "name": "Endoskeleton ribs", "level": "micro", "role": "interior", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Endoskeleton ribs: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "steel rib bands", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouth-interior", "attachment": {"parentId": "mouth-interior", "parentSocket": "mouth-interior-socket-endo-ribs", "localStart": [0, 0, 0], "localEnd": [0, 0.0, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.2, "height": 0.1, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.0, 0.2], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "endo-steel", "materialLayers": ["endo-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(74, 82, 102, 1.0)", "secondaryAlbedo": "rgba(42, 46, 58, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_endo_ribs_20.userData.actionProfile = {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["mouth-interior"] ?? root).add(node_endo_ribs_20);
  nodes["endo-ribs"] = node_endo_ribs_20;
  const mesh_endo_ribs_20Geometry = endpoint_endo_ribs_20
    ? new THREE.CylinderGeometry(endpoint_endo_ribs_20.endRadius, endpoint_endo_ribs_20.baseRadius, endpoint_endo_ribs_20.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_endo_ribs_20) {
    mesh_endo_ribs_20Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_endo_ribs_20 = new THREE.Mesh(
    mesh_endo_ribs_20Geometry,
    materialMap["endo-steel"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_endo_ribs_20.name = "Endoskeleton ribs";
  if (endpoint_endo_ribs_20) {
    mesh_endo_ribs_20.position.copy(endpoint_endo_ribs_20.midpoint);
    mesh_endo_ribs_20.quaternion.copy(endpoint_endo_ribs_20.quaternion);
  }
  mesh_endo_ribs_20.castShadow = options.castShadow ?? true;
  mesh_endo_ribs_20.receiveShadow = options.receiveShadow ?? true;
  mesh_endo_ribs_20.userData.sculptComponent = {"id": "endo-ribs", "name": "Endoskeleton ribs", "level": "micro", "role": "interior", "importance": 1.0, "confidence": 0.5, "primitive": "instanced-cluster", "topologyClass": "assembled-solid", "topologyRationale": "Endoskeleton ribs: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "steel rib bands", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "mouth-interior", "attachment": {"parentId": "mouth-interior", "parentSocket": "mouth-interior-socket-endo-ribs", "localStart": [0, 0, 0], "localEnd": [0, 0.0, 0.2], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.2, "height": 0.1, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.0, 0.2], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "interior", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "endo-steel", "materialLayers": ["endo-steel"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.45, "microRoughness": 0.5, "bumpAmplitude": 0.05, "normalPattern": "fine-grain", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "none", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(74, 82, 102, 1.0)", "secondaryAlbedo": "rgba(42, 46, 58, 1.0)", "materialClass": "metal", "materialClassConfidence": 0.7}};
  node_endo_ribs_20.add(mesh_endo_ribs_20);
  meshes["endo-ribs"] = mesh_endo_ribs_20;
  colliders["endo-ribs"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_endo_ribs_20);

  const endpoint_ear_inner_dish_21 = makeAttachmentEndpoint(null);
  const node_ear_inner_dish_21 = new THREE.Group();
  node_ear_inner_dish_21.name = "Ear inner dish__pivot";
  node_ear_inner_dish_21.scale.set(1, 1, 1);
  if (endpoint_ear_inner_dish_21) {
    node_ear_inner_dish_21.position.copy(endpoint_ear_inner_dish_21.start);
    node_ear_inner_dish_21.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_ear_inner_dish_21.position.set(0.0, 0.0, 0.14);
    node_ear_inner_dish_21.rotation.set(0.0, 0.0, 0.0);
  }
  node_ear_inner_dish_21.userData.sculptComponent = {"id": "ear-inner-dish", "name": "Ear inner dish", "level": "micro", "role": "decal", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "surface-relief", "topologyRationale": "Ear inner dish: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "darker recessed dish", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "ear-left", "attachment": {"parentId": "ear-left", "parentSocket": "ear-left-socket-ear-inner-dish", "localStart": [0, 0, 0], "localEnd": [0, 0, 0.14], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.75, "height": 0.85, "depth": 0.02, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0.14], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_inner_dish_21.userData.actionProfile = {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["ear-left"] ?? root).add(node_ear_inner_dish_21);
  nodes["ear-inner-dish"] = node_ear_inner_dish_21;
  const mesh_ear_inner_dish_21Geometry = endpoint_ear_inner_dish_21
    ? new THREE.CylinderGeometry(endpoint_ear_inner_dish_21.endRadius, endpoint_ear_inner_dish_21.baseRadius, endpoint_ear_inner_dish_21.length, 32, 12)
    : new THREE.PlaneGeometry(1, 1, 24, 24);
  if (!endpoint_ear_inner_dish_21) {
    mesh_ear_inner_dish_21Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_ear_inner_dish_21 = new THREE.Mesh(
    mesh_ear_inner_dish_21Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_ear_inner_dish_21.name = "Ear inner dish";
  if (endpoint_ear_inner_dish_21) {
    mesh_ear_inner_dish_21.position.copy(endpoint_ear_inner_dish_21.midpoint);
    mesh_ear_inner_dish_21.quaternion.copy(endpoint_ear_inner_dish_21.quaternion);
  }
  mesh_ear_inner_dish_21.castShadow = options.castShadow ?? true;
  mesh_ear_inner_dish_21.receiveShadow = options.receiveShadow ?? true;
  mesh_ear_inner_dish_21.userData.sculptComponent = {"id": "ear-inner-dish", "name": "Ear inner dish", "level": "micro", "role": "decal", "importance": 1.0, "confidence": 0.5, "primitive": "plane-card", "topologyClass": "surface-relief", "topologyRationale": "Ear inner dish: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "darker recessed dish", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "ear-left", "attachment": {"parentId": "ear-left", "parentSocket": "ear-left-socket-ear-inner-dish", "localStart": [0, 0, 0], "localEnd": [0, 0, 0.14], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.75, "height": 0.85, "depth": 0.02, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0, 0.14], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "decal", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["ear-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_ear_inner_dish_21.add(mesh_ear_inner_dish_21);
  meshes["ear-inner-dish"] = mesh_ear_inner_dish_21;
  colliders["ear-inner-dish"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_ear_inner_dish_21);

  const endpoint_eyelid_lashes_22 = makeAttachmentEndpoint(null);
  const node_eyelid_lashes_22 = new THREE.Group();
  node_eyelid_lashes_22.name = "Eyelid lash ridge__pivot";
  node_eyelid_lashes_22.scale.set(1, 1, 1);
  if (endpoint_eyelid_lashes_22) {
    node_eyelid_lashes_22.position.copy(endpoint_eyelid_lashes_22.start);
    node_eyelid_lashes_22.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_eyelid_lashes_22.position.set(0.0, 0.0, 0.0);
    node_eyelid_lashes_22.rotation.set(0.0, 0.0, 0.0);
  }
  node_eyelid_lashes_22.userData.sculptComponent = {"id": "eyelid-lashes", "name": "Eyelid lash ridge", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "surface-relief", "topologyRationale": "Eyelid lash ridge: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "fur lid ridge around eye", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eye", "attachment": {"parentId": "eye", "parentSocket": "eye-socket-eyelid-lashes", "localStart": [0, 0, 0], "localEnd": [0, 0.0, 0.0], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.45, "height": 0.3, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_eyelid_lashes_22.userData.actionProfile = {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["eye"] ?? root).add(node_eyelid_lashes_22);
  nodes["eyelid-lashes"] = node_eyelid_lashes_22;
  const mesh_eyelid_lashes_22Geometry = endpoint_eyelid_lashes_22
    ? new THREE.CylinderGeometry(endpoint_eyelid_lashes_22.endRadius, endpoint_eyelid_lashes_22.baseRadius, endpoint_eyelid_lashes_22.length, 32, 12)
    : new THREE.TorusGeometry(0.45, 0.08, 24, 96);
  if (!endpoint_eyelid_lashes_22) {
    mesh_eyelid_lashes_22Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_eyelid_lashes_22 = new THREE.Mesh(
    mesh_eyelid_lashes_22Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eyelid_lashes_22.name = "Eyelid lash ridge";
  if (endpoint_eyelid_lashes_22) {
    mesh_eyelid_lashes_22.position.copy(endpoint_eyelid_lashes_22.midpoint);
    mesh_eyelid_lashes_22.quaternion.copy(endpoint_eyelid_lashes_22.quaternion);
  }
  mesh_eyelid_lashes_22.castShadow = options.castShadow ?? true;
  mesh_eyelid_lashes_22.receiveShadow = options.receiveShadow ?? true;
  mesh_eyelid_lashes_22.userData.sculptComponent = {"id": "eyelid-lashes", "name": "Eyelid lash ridge", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "surface-relief", "topologyRationale": "Eyelid lash ridge: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "fur lid ridge around eye", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "eye", "attachment": {"parentId": "eye", "parentSocket": "eye-socket-eyelid-lashes", "localStart": [0, 0, 0], "localEnd": [0, 0.0, 0.0], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.45, "height": 0.3, "depth": 0.1, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.0, 0.0], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["eye-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_eyelid_lashes_22.add(mesh_eyelid_lashes_22);
  meshes["eyelid-lashes"] = mesh_eyelid_lashes_22;
  colliders["eyelid-lashes"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_eyelid_lashes_22);

  const endpoint_jaw_rim_23 = makeAttachmentEndpoint(null);
  const node_jaw_rim_23 = new THREE.Group();
  node_jaw_rim_23.name = "Jaw rim lip__pivot";
  node_jaw_rim_23.scale.set(1, 1, 1);
  if (endpoint_jaw_rim_23) {
    node_jaw_rim_23.position.copy(endpoint_jaw_rim_23.start);
    node_jaw_rim_23.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_jaw_rim_23.position.set(0.0, 0.3, 0.1);
    node_jaw_rim_23.rotation.set(0.0, 0.0, 0.0);
  }
  node_jaw_rim_23.userData.sculptComponent = {"id": "jaw-rim", "name": "Jaw rim lip", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "surface-relief", "topologyRationale": "Jaw rim lip: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin lip rim around mouth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-jaw-rim", "localStart": [0, 0, 0], "localEnd": [0, 0.3, 0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.55, "height": 0.4, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.3, 0.1], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_jaw_rim_23.userData.actionProfile = {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}};
  (nodes["jaw"] ?? root).add(node_jaw_rim_23);
  nodes["jaw-rim"] = node_jaw_rim_23;
  const mesh_jaw_rim_23Geometry = endpoint_jaw_rim_23
    ? new THREE.CylinderGeometry(endpoint_jaw_rim_23.endRadius, endpoint_jaw_rim_23.baseRadius, endpoint_jaw_rim_23.length, 32, 12)
    : new THREE.TorusGeometry(0.45, 0.08, 24, 96);
  if (!endpoint_jaw_rim_23) {
    mesh_jaw_rim_23Geometry.scale(1.0, 1.0, 1.0);
  }
  const mesh_jaw_rim_23 = new THREE.Mesh(
    mesh_jaw_rim_23Geometry,
    materialMap["fur"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_jaw_rim_23.name = "Jaw rim lip";
  if (endpoint_jaw_rim_23) {
    mesh_jaw_rim_23.position.copy(endpoint_jaw_rim_23.midpoint);
    mesh_jaw_rim_23.quaternion.copy(endpoint_jaw_rim_23.quaternion);
  }
  mesh_jaw_rim_23.castShadow = options.castShadow ?? true;
  mesh_jaw_rim_23.receiveShadow = options.receiveShadow ?? true;
  mesh_jaw_rim_23.userData.sculptComponent = {"id": "jaw-rim", "name": "Jaw rim lip", "level": "micro", "role": "feature", "importance": 1.0, "confidence": 0.5, "primitive": "torus", "topologyClass": "surface-relief", "topologyRationale": "Jaw rim lip: distinct visible solid mass in reference with its own silhouette edge", "geometryDescriptor": {"topologyIntent": "thin lip rim around mouth", "edgeTreatment": {"type": "bevel", "bevelRadius": 0.03, "segments": 3}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "jaw", "attachment": {"parentId": "jaw", "parentSocket": "jaw-socket-jaw-rim", "localStart": [0, 0, 0], "localEnd": [0, 0.3, 0.1], "contactType": "embedded", "embedDepth": 0.05, "overlap": 0.05, "gapTolerance": 0.01, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.55, "height": 0.4, "depth": 0.05, "units": "relative", "confidence": 0.6}, "transform": {"position": [0, 0.3, 0.1], "rotation": [0, 0, 0], "scale": [1, 1, 1]}, "actionProfile": {"animationRole": "feature", "pivot": {"mode": "center", "localPosition": [0, 0, 0], "axis": [1, 0, 0], "confidence": 0.5}, "transformChannels": {"translate": true, "rotate": true, "scale": true, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": true}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."}, "constraints": [], "destruction": {"breakable": false, "fractureGroup": "root", "seamRefs": [], "detachableFragments": [], "breakImpulse": 0.0, "debrisMaterial": "base"}}, "material": "fur", "materialLayers": ["fur"], "deformations": [], "joints": [], "seams": [], "localFeatures": [], "surfaceDetail": {"macroRoughness": 0.9, "microRoughness": 0.9500000000000001, "bumpAmplitude": 0.4, "normalPattern": "fur-felt-mottle", "displacementPattern": "", "occlusionPattern": "cavity darkening at seams", "edgeWearPattern": "light fraying at edges", "notes": ""}, "evidenceRefs": ["mouth-evidence"], "details": [], "fidelityTier": "blockout", "colorMaterialRecipe": {"dominantAlbedo": "rgba(148, 138, 25, 1.0)", "secondaryAlbedo": "rgba(111, 106, 18, 1.0)", "materialClass": "fabric", "materialClassConfidence": 0.7}};
  node_jaw_rim_23.add(mesh_jaw_rim_23);
  meshes["jaw-rim"] = mesh_jaw_rim_23;
  colliders["jaw-rim"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Replace with sphere/capsule/compound proxy when the object shape demands it."};
  destructionGroups["root"] ??= [];
  destructionGroups["root"].push(node_jaw_rim_23);

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups } satisfies ProceduralModelRuntime;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createAnimatronicFoxHeadLookDevLights(
  mode: 'neutral' | 'grazing' | 'reference' = 'neutral',
): THREE.Group {
  const lights = new THREE.Group();
  lights.name = "animatronic fox head look-dev lights";
  const hemi = new THREE.HemisphereLight(
    mode === 'reference' ? 0xfff0d6 : 0xf2f4ff,
    0x363b42,
    mode === 'grazing' ? 0.28 : mode === 'reference' ? 0.72 : 0.85,
  );
  lights.add(hemi);
  const key = new THREE.DirectionalLight(
    mode === 'reference' ? 0xffcf8a : 0xfff4e8,
    mode === 'grazing' ? 4.2 : mode === 'reference' ? 2.6 : 2.15,
  );
  if (mode === 'grazing') key.position.set(7.5, 1.1, 4.0);
  else if (mode === 'reference') key.position.set(-4.5, 7.5, 5.0);
  else key.position.set(-4.0, 6.0, 5.5);
  key.castShadow = true;
  key.shadow.mapSize.set(4096, 4096);
  key.shadow.bias = -0.00025;
  key.shadow.normalBias = 0.018;
  key.shadow.radius = 7;
  key.shadow.blurSamples = 24;
  key.shadow.camera.near = 0.5;
  key.shadow.camera.far = 30;
  key.shadow.camera.left = -2.6;
  key.shadow.camera.right = 2.6;
  key.shadow.camera.top = 2.6;
  key.shadow.camera.bottom = -2.6;
  key.shadow.camera.updateProjectionMatrix();
  lights.add(key);
  const fill = new THREE.DirectionalLight(0xa8c4ff, mode === 'grazing' ? 0.12 : 0.42);
  fill.position.set(4.0, 3.0, 3.5);
  lights.add(fill);
  const rim = new THREE.DirectionalLight(0xfff1c4, mode === 'grazing' ? 0.28 : 0.85);
  rim.position.set(0.5, 4.5, -6.0);
  lights.add(rim);
  lights.userData.reviewMode = mode;
  lights.userData.lightingFromPhoto = [{"id": "key", "type": "key light", "direction": "upper left front", "intensity": 2.4, "color": "#fff6e0", "note": "soft studio key, exposure 1.0"}, {"id": "fill", "type": "fill light", "direction": "right front", "intensity": 0.8, "color": "#dfe6ff", "note": "cool fill"}, {"id": "rim", "type": "rim light", "direction": "behind right", "intensity": 1.2, "color": "#ffffff", "note": "edge separation"}, {"id": "tone", "type": "tone mapping", "mapping": "ACESFilmic", "exposure": 1.0, "background": "#ffffff"}, {"id": "contact", "type": "contact shadow", "note": "ambient occlusion / soft contact shadow under jaw; white backdrop, no ground plane"}];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createAnimatronicFoxHeadEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const texture = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  return texture;
}

// Plan 1.3 §3.2 — auto-framing by bounding box. The Divine Eye can only compare a
// render to the reference if the object is FRAMED consistently (an object framed
// differently scores as wrong even when its shape is right). This positions the camera
// deterministically from the object's bounding box so it fills the frame at a stable
// margin, and sets near/far to the object scale. Call after adding the model to the
// scene, and again on resize (after updating camera.aspect).
export function frameAnimatronicFoxHeadCamera(
  camera: THREE.PerspectiveCamera,
  object: THREE.Object3D,
  options: { margin?: number; azimuthDeg?: number; elevationDeg?: number } = {},
): void {
  const box = new THREE.Box3().setFromObject(object);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const margin = options.margin ?? 1.15;
  const maxDim = Math.max(size.x, size.y, size.z) * margin;
  const fov = (camera.fov * Math.PI) / 180;
  // distance so the largest object dimension fits vertically in the frame
  const distance = (maxDim / 2) / Math.tan(fov / 2);
  const az = ((options.azimuthDeg ?? 0) * Math.PI) / 180;
  const el = ((options.elevationDeg ?? 0) * Math.PI) / 180;
  const dir = new THREE.Vector3(
    Math.sin(az) * Math.cos(el),
    Math.sin(el),
    Math.cos(az) * Math.cos(el),
  );
  camera.position.copy(center).addScaledVector(dir, distance);
  camera.near = Math.max(0.01, distance - maxDim);
  camera.far = distance + maxDim * 2;
  camera.lookAt(center);
  camera.updateProjectionMatrix();
}

// Plan 1.3 §3.2c — PRESENTATION composer (DOF + bloom). CRITICAL (R-POSTFX): this is
// for the showcase/hero render ONLY. The Divine Eye's EVALUATION render MUST use a
// plain renderer with NO composer — bloom blows highlights and DOF blurs edges, which
// would corrupt the deterministic IoU/DCD/edge/blowout signals. Enable dof/bloom ONLY
// when the reference photo actually exhibits them (detect_reference_effects.py authorizes).
export function createAnimatronicFoxHeadPresentationComposer(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  options: { dof?: boolean; bloom?: boolean; bloomStrength?: number; dofFocus?: number; dofAperture?: number } = {},
): EffectComposer {
  const composer = new EffectComposer(renderer);
  composer.addPass(new RenderPass(scene, camera));
  if (options.dof) {
    composer.addPass(new BokehPass(scene, camera, {
      focus: options.dofFocus ?? 10.0,
      aperture: options.dofAperture ?? 0.0002,
      maxblur: 0.01,
    }));
  }
  if (options.bloom) {
    const size = new THREE.Vector2();
    renderer.getSize(size);
    composer.addPass(new UnrealBloomPass(size, options.bloomStrength ?? 0.4, 0.4, 0.85));
  }
  return composer;
}

export function configureAnimatronicFoxHeadRenderer(renderer: THREE.WebGLRenderer): void {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createAnimatronicFoxHeadInspectControls(
  camera: THREE.Camera,
  domElement: HTMLElement,
): OrbitControls {
  // View-dependent finishes only read correctly once the user orbits — their color
  // comes from the environment reflection, not albedo, so free rotation matters here.
  const controls = new OrbitControls(camera, domElement);
  controls.enableDamping = true;
  controls.minDistance = 1.0;
  controls.maxDistance = 8.0;
  controls.autoRotate = false;
  return controls;
}
