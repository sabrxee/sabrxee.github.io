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

// Generated from ObjectSculptSpec target: Foxy Head
// Sculpt build pass: form-refinement
// This factory is intentionally pass-gated. Finish browser screenshot review before unlocking deeper passes.
export function createFoxyHeadModel(options: ProceduralModelOptions = {}): THREE.Group {
  const root = new THREE.Group();
  root.name = "Foxy Head";
  root.userData.reconstructionEvidence = {"itemFamily": null, "subtype": null, "componentAdapter": null, "route": null, "exactnessTier": null, "referenceCamera": {"solved": false, "fovDegrees": 40.0, "aspect": 1.0, "orientation": {"yaw": -40.0, "pitch": 18.0, "roll": 0.0}, "positionHint": [0.0, 0.0, 3.0], "note": "For likeness work, solve the reference camera (forge/stage1_intake/solve_camera_pose.py) so the review render aligns with the photo and the reference can be projected. Confirm by overlay review."}, "approximationNotes": []};
  root.userData.materialPipeline = {};
  root.userData.materialReferenceRegistry = null;

  const materialMap: Record<string, THREE.Material> = {};
  materialMap["olive"] = createSculptMaterial(
    "olive",
    {"id": "olive", "name": "olive", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#8f8a3c", "color": "#8f8a3c", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_albedo.png", "url": "olive_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_roughness.png", "url": "olive_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_height.png", "url": "olive_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_normal.png", "url": "olive_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_height.png", "url": "olive_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_ao.png", "url": "olive_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "body-shade", "description": "lit-to-shade olive gradient on cranium", "confidence": 0.7}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_albedo.png", "url": "olive_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_roughness.png", "url": "olive_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_normal.png", "url": "olive_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_height.png", "url": "olive_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/olive/olive_ao.png", "url": "olive_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["bandPurple"] = createSculptMaterial(
    "bandPurple",
    {"id": "bandPurple", "name": "bandPurple", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#a17bc3", "color": "#a17bc3", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_albedo.png", "url": "bandpurple_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_roughness.png", "url": "bandpurple_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother"}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_normal.png", "url": "bandpurple_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandpurple_height.png", "url": "bandpurple_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent"}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_height.png", "url": "bandpurple_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_ao.png", "url": "bandpurple_ao.png", "channel": "ao", "source": "procedural-synthesized"}, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot."}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "band-stars", "description": "lighter outlined stars baked in a canvas decal", "confidence": 0.75}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_albedo.png", "url": "bandpurple_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_roughness.png", "url": "bandpurple_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_normal.png", "url": "bandpurple_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_height.png", "url": "bandpurple_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/bandPurple/bandPurple_ao.png", "url": "bandpurple_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"]}},
    options
  );
  materialMap["noseGloss"] = createSculptMaterial(
    "noseGloss",
    {"id": "noseGloss", "name": "noseGloss", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#141416", "color": "#141416", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_albedo.png", "url": "nosegloss_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_roughness.png", "url": "nosegloss_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/nosegloss_height.png", "url": "nosegloss_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_normal.png", "url": "nosegloss_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_height.png", "url": "nosegloss_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_ao.png", "url": "nosegloss_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "nose-gloss", "description": "glossy highlight", "confidence": 0.8}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "clearcoat": 1.0, "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_albedo.png", "url": "nosegloss_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_roughness.png", "url": "nosegloss_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_normal.png", "url": "nosegloss_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_height.png", "url": "nosegloss_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/noseGloss/noseGloss_ao.png", "url": "nosegloss_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["mouthDark"] = createSculptMaterial(
    "mouthDark",
    {"id": "mouthDark", "name": "mouthDark", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#222327", "color": "#222327", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_albedo.png", "url": "mouthdark_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_roughness.png", "url": "mouthdark_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthdark_height.png", "url": "mouthdark_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_normal.png", "url": "mouthdark_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_height.png", "url": "mouthdark_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_ao.png", "url": "mouthdark_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "mouth-dark", "description": "dark cavity", "confidence": 0.7}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_albedo.png", "url": "mouthdark_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_roughness.png", "url": "mouthdark_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_normal.png", "url": "mouthdark_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_height.png", "url": "mouthdark_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/mouthDark/mouthDark_ao.png", "url": "mouthdark_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["teethWhite"] = createSculptMaterial(
    "teethWhite",
    {"id": "teethWhite", "name": "teethWhite", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#f0efe8", "color": "#f0efe8", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_albedo.png", "url": "teethwhite_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_roughness.png", "url": "teethwhite_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethwhite_height.png", "url": "teethwhite_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_normal.png", "url": "teethwhite_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_height.png", "url": "teethwhite_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_ao.png", "url": "teethwhite_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "teethWhite-tone", "description": "subtle tonal variation", "confidence": 0.5}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_albedo.png", "url": "teethwhite_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_roughness.png", "url": "teethwhite_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_normal.png", "url": "teethwhite_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_height.png", "url": "teethwhite_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/teethWhite/teethWhite_ao.png", "url": "teethwhite_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["eyeCream"] = createSculptMaterial(
    "eyeCream",
    {"id": "eyeCream", "name": "eyeCream", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#d6d3b3", "color": "#d6d3b3", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_albedo.png", "url": "eyecream_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_roughness.png", "url": "eyecream_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyecream_height.png", "url": "eyecream_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_normal.png", "url": "eyecream_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_height.png", "url": "eyecream_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_ao.png", "url": "eyecream_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "eyeCream-tone", "description": "subtle tonal variation", "confidence": 0.5}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_albedo.png", "url": "eyecream_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_roughness.png", "url": "eyecream_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_normal.png", "url": "eyecream_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_height.png", "url": "eyecream_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/eyeCream/eyeCream_ao.png", "url": "eyecream_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["pupilDark"] = createSculptMaterial(
    "pupilDark",
    {"id": "pupilDark", "name": "pupilDark", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#3b342e", "color": "#3b342e", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_albedo.png", "url": "pupildark_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_roughness.png", "url": "pupildark_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupildark_height.png", "url": "pupildark_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_normal.png", "url": "pupildark_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_height.png", "url": "pupildark_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_ao.png", "url": "pupildark_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "pupilDark-tone", "description": "subtle tonal variation", "confidence": 0.5}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_albedo.png", "url": "pupildark_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_roughness.png", "url": "pupildark_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_normal.png", "url": "pupildark_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_height.png", "url": "pupildark_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/pupilDark/pupilDark_ao.png", "url": "pupildark_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );
  materialMap["earInner"] = createSculptMaterial(
    "earInner",
    {"id": "earInner", "name": "earInner", "type": "standard", "shaderModel": "MeshStandardMaterial / PBR approximation", "baseColor": "#ada757", "color": "#ada757", "albedo": {"dominant": "#959041", "secondary": ["#A7A14E", "#767334", "#B9A2CC"], "samplingNotes": "Reference-derived from foreground pixels; de-lit to reduce baked shadows/highlights.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_albedo.png", "url": "earinner_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}}, "colorVariation": {"palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"], "pattern": "reference-derived pixel palette", "amplitude": 0.242, "heightCorrelation": 0.42}, "textureResolution": 1024, "textureProjection": {"mode": "uv", "repeat": [1.0, 1.0], "anisotropy": 8, "texelDensityIntent": "Preserve stable world-scale detail; decal graphics use a dedicated canvas-baked UV island, not tiled repeat."}, "surfaceFrequencyBands": [{"id": "macro", "frequency": 2.0, "amplitude": 0.482, "role": "reference-derived broad albedo and height breakup"}, {"id": "meso", "frequency": 14.0, "amplitude": 0.302, "role": "reference-derived cracks, ridges, pores, grain, or leaf clusters"}, {"id": "micro", "frequency": 72.0, "amplitude": 0.14, "role": "reference-derived micro highlight breakup under grazing light"}], "roughness": {"base": 0.681, "variation": 0.053, "localResponse": "reference-derived roughness estimate; cavities and textured zones trend rougher, bright highlights trend smoother", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_roughness.png", "url": "earinner_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}}, "metalness": {"base": 0, "variation": 0.03}, "normal": {"pattern": "reference-derived height-gradient normal map", "strength": 0.199, "heightSource": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earinner_height.png", "url": "earinner_height.png", "channel": "height", "source": "reference-pixel-extraction"}, "space": "tangent", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_normal.png", "url": "earinner_normal.png", "channel": "normal", "source": "procedural-synthesized"}}, "bump": {"pattern": "reference-derived height field", "amplitude": 0.016, "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_height.png", "url": "earinner_height.png", "channel": "height", "source": "procedural-synthesized"}}, "displacement": {"pattern": "none", "amplitude": 0.0, "scale": 1.0, "silhouetteAffects": false}, "ambientOcclusion": {"cavityStrength": 0.38, "contactShadowBias": 0.35, "notes": "Reference-derived cavity estimate from local height minima; verify against grazing-light screenshot.", "map": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_ao.png", "url": "earinner_ao.png", "channel": "ao", "source": "procedural-synthesized"}}, "wear": {"edgeWear": 0, "scratches": [], "chips": []}, "dirt": {"amount": 0.0, "cavityBias": 0.0, "color": "#2F2A22"}, "localOverrides": [{"id": "earInner-tone", "description": "subtle tonal variation", "confidence": 0.5}, {"id": "reference-pbr-pixel-evidence", "type": "material-map-evidence", "evidenceRefs": ["full-object"], "channels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "notes": "Use generated maps as material evidence, then refine after browser screenshot comparison."}], "shaderNotes": ["Approximate PBR inference from a single low-resolution studio photo, not extracted measurement; confidence flagged per-field in preSpecAssessment.unknownsToResolveBeforeImplementation.", "Reference-derived maps are estimates from image pixels; verify with neutral, grazing, and reference-matched renders.", "Do not treat baked image shadows as final albedo; rerun extraction with a tighter material crop if highlights/shadows pollute the maps."], "referencePbr": {"version": "1.0", "sourceImage": "/home/user/sabrxee.github.io/foxy-head/reference.png", "extractor": "stage1_intake/extract_pbr_evidence.py", "method": "single-image pixel evidence with de-lighting estimate; not photogrammetry", "usable": true, "verdict": "pass", "confidence": 0.86, "estimatedFidelity": 0.86, "targetThreshold": 0.7, "hardLimit": "A single image cannot uniquely recover true albedo/roughness/normal/AO; maps are reference-derived estimates.", "diagnostics": {"sourceWidth": 736, "sourceHeight": 1000, "mapSize": 1024, "cropBBoxPixels": {"x": 42, "y": 199, "width": 652, "height": 602}, "mask": {"backgroundColor": "#FFFFFF", "backgroundNoise": 0.0, "transparentPixelFraction": 0.0, "foregroundCoverage": 0.2625}, "mapStats": {"valueRange": 0.5764, "heightP90Gradient": 0.03614, "roughnessBase": 0.681, "roughnessVariation": 0.053, "normalStrength": 0.199, "blurRadius": 21}, "palette": ["#959041", "#A7A14E", "#767334", "#B9A2CC", "#323031"]}, "warnings": ["single-image inverse rendering cannot prove true physical PBR; confidence is capped"], "maps": {"albedo": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_albedo.png", "url": "earinner_albedo.png", "channel": "albedo", "source": "procedural-synthesized"}, "roughness": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_roughness.png", "url": "earinner_roughness.png", "channel": "roughness", "source": "procedural-synthesized"}, "normal": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_normal.png", "url": "earinner_normal.png", "channel": "normal", "source": "procedural-synthesized"}, "height": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_height.png", "url": "earinner_height.png", "channel": "height", "source": "procedural-synthesized"}, "ao": {"path": "/home/user/sabrxee.github.io/foxy-head/evidence/pbr/earInner/earInner_ao.png", "url": "earinner_ao.png", "channel": "ao", "source": "procedural-synthesized"}}}},
    options
  );

  const nodes: Record<string, THREE.Object3D> = { root };
  const meshes: Record<string, THREE.Mesh> = {};
  const sockets: Record<string, THREE.Object3D> = {};
  const colliders: Record<string, unknown> = {};
  const destructionGroups: Record<string, THREE.Object3D[]> = {};

  const endpoint_root_0 = makeAttachmentEndpoint(null);
  const node_root_0 = new THREE.Group();
  node_root_0.name = "Foxy Head__pivot";
  node_root_0.scale.set(1, 1, 1);
  if (endpoint_root_0) {
    node_root_0.position.copy(endpoint_root_0.start);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_root_0.position.set(0.0, 0.0, 0.0);
    node_root_0.rotation.set(0.0, 0.0, 0.0);
  }
  node_root_0.userData.sculptComponent = {"id": "root", "name": "Foxy Head", "level": "macro", "role": "root", "importance": 0.7, "confidence": 0.75, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Foxy Head: box approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Foxy Head smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 0.05, "height": 0.05, "depth": 0.05, "units": "relative", "confidence": 0.75}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [0.05, 0.05, 0.05]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_root_0.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_root_0);
  nodes["root"] = node_root_0;
  const mesh_root_0Geometry = endpoint_root_0
    ? new THREE.CylinderGeometry(endpoint_root_0.endRadius, endpoint_root_0.baseRadius, endpoint_root_0.length, 32, 12)
    : new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
  if (!endpoint_root_0) {
    mesh_root_0Geometry.scale(0.05, 0.05, 0.05);
  }
  const mesh_root_0 = new THREE.Mesh(
    mesh_root_0Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_root_0.name = "Foxy Head";
  if (endpoint_root_0) {
    mesh_root_0.position.copy(endpoint_root_0.midpoint);
    mesh_root_0.quaternion.copy(endpoint_root_0.quaternion);
  }
  mesh_root_0.castShadow = options.castShadow ?? true;
  mesh_root_0.receiveShadow = options.receiveShadow ?? true;
  mesh_root_0.userData.sculptComponent = {"id": "root", "name": "Foxy Head", "level": "macro", "role": "root", "importance": 0.7, "confidence": 0.75, "primitive": "box", "topologyClass": "assembled-solid", "topologyRationale": "Foxy Head: box approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Foxy Head smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": null, "attachment": null, "dimensions": {"width": 0.05, "height": 0.05, "depth": 0.05, "units": "relative", "confidence": 0.75}, "transform": {"position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [0.05, 0.05, 0.05]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_root_0.add(mesh_root_0);
  meshes["root"] = mesh_root_0;
  colliders["root"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_cranium_1 = makeAttachmentEndpoint(null);
  const node_cranium_1 = new THREE.Group();
  node_cranium_1.name = "Cranium__pivot";
  node_cranium_1.scale.set(1, 1, 1);
  if (endpoint_cranium_1) {
    node_cranium_1.position.copy(endpoint_cranium_1.start);
    node_cranium_1.rotation.set(0.0, 0.0, 0.048);
  } else {
    node_cranium_1.position.set(0.6300000000000001, 0.72, -0.3);
    node_cranium_1.rotation.set(0.0, 0.0, 0.048);
  }
  node_cranium_1.userData.sculptComponent = {"id": "cranium", "name": "Cranium", "level": "macro", "role": "head-shell", "importance": 1, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cranium: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cranium smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.6300000000000001, 0.72, -0.3], "localEnd": [0.6300000000000001, 0.72, -0.3], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.7, "height": 3.8600000000000003, "depth": 3.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.6300000000000001, 0.72, -0.3], "rotation": [0, 0, 0.048], "scale": [4.7, 3.8600000000000003, 3.6]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "body-shade", "description": "lit-to-shade olive gradient", "confidence": 0.7, "level": "macro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_cranium_1.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_cranium_1);
  nodes["cranium"] = node_cranium_1;
  const mesh_cranium_1Geometry = endpoint_cranium_1
    ? new THREE.CylinderGeometry(endpoint_cranium_1.endRadius, endpoint_cranium_1.baseRadius, endpoint_cranium_1.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_cranium_1) {
    mesh_cranium_1Geometry.scale(4.7, 3.8600000000000003, 3.6);
  }
  const mesh_cranium_1 = new THREE.Mesh(
    mesh_cranium_1Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_cranium_1.name = "Cranium";
  if (endpoint_cranium_1) {
    mesh_cranium_1.position.copy(endpoint_cranium_1.midpoint);
    mesh_cranium_1.quaternion.copy(endpoint_cranium_1.quaternion);
  }
  mesh_cranium_1.castShadow = options.castShadow ?? true;
  mesh_cranium_1.receiveShadow = options.receiveShadow ?? true;
  mesh_cranium_1.userData.sculptComponent = {"id": "cranium", "name": "Cranium", "level": "macro", "role": "head-shell", "importance": 1, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cranium: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cranium smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.6300000000000001, 0.72, -0.3], "localEnd": [0.6300000000000001, 0.72, -0.3], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.7, "height": 3.8600000000000003, "depth": 3.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.6300000000000001, 0.72, -0.3], "rotation": [0, 0, 0.048], "scale": [4.7, 3.8600000000000003, 3.6]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "body-shade", "description": "lit-to-shade olive gradient", "confidence": 0.7, "level": "macro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_cranium_1.add(mesh_cranium_1);
  meshes["cranium"] = mesh_cranium_1;
  colliders["cranium"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_snout_2 = makeAttachmentEndpoint(null);
  const node_snout_2 = new THREE.Group();
  node_snout_2.name = "Snout__pivot";
  node_snout_2.scale.set(1, 1, 1);
  if (endpoint_snout_2) {
    node_snout_2.position.copy(endpoint_snout_2.start);
    node_snout_2.rotation.set(0.25, 0.0, 0.0);
  } else {
    node_snout_2.position.set(0.36, 0.13999999999999999, 1.35);
    node_snout_2.rotation.set(0.25, 0.0, 0.0);
  }
  node_snout_2.userData.sculptComponent = {"id": "snout", "name": "Snout", "level": "macro", "role": "snout", "importance": 0.9, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Snout: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Snout smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.36, 0.13999999999999999, 1.35], "localEnd": [0.36, 0.13999999999999999, 1.35], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.4, "height": 1.9, "depth": 2.8, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.36, 0.13999999999999999, 1.35], "rotation": [0.25, 0, 0.0], "scale": [2.4, 1.9, 2.8]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 144, 64, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "whisker-dots", "description": "six whisker dots on muzzle", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_snout_2.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_snout_2);
  nodes["snout"] = node_snout_2;
  const mesh_snout_2Geometry = endpoint_snout_2
    ? new THREE.CylinderGeometry(endpoint_snout_2.endRadius, endpoint_snout_2.baseRadius, endpoint_snout_2.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_snout_2) {
    mesh_snout_2Geometry.scale(2.4, 1.9, 2.8);
  }
  const mesh_snout_2 = new THREE.Mesh(
    mesh_snout_2Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_snout_2.name = "Snout";
  if (endpoint_snout_2) {
    mesh_snout_2.position.copy(endpoint_snout_2.midpoint);
    mesh_snout_2.quaternion.copy(endpoint_snout_2.quaternion);
  }
  mesh_snout_2.castShadow = options.castShadow ?? true;
  mesh_snout_2.receiveShadow = options.receiveShadow ?? true;
  mesh_snout_2.userData.sculptComponent = {"id": "snout", "name": "Snout", "level": "macro", "role": "snout", "importance": 0.9, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Snout: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Snout smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.36, 0.13999999999999999, 1.35], "localEnd": [0.36, 0.13999999999999999, 1.35], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.4, "height": 1.9, "depth": 2.8, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.36, 0.13999999999999999, 1.35], "rotation": [0.25, 0, 0.0], "scale": [2.4, 1.9, 2.8]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(150, 144, 64, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "whisker-dots", "description": "six whisker dots on muzzle", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_snout_2.add(mesh_snout_2);
  meshes["snout"] = mesh_snout_2;
  colliders["snout"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_jaw_3 = makeAttachmentEndpoint(null);
  const node_jaw_3 = new THREE.Group();
  node_jaw_3.name = "Lower jaw__pivot";
  node_jaw_3.scale.set(1, 1, 1);
  if (endpoint_jaw_3) {
    node_jaw_3.position.copy(endpoint_jaw_3.start);
    node_jaw_3.rotation.set(-0.3, 0.0, 0.192);
  } else {
    node_jaw_3.position.set(0.7, -1.1500000000000001, 0.9);
    node_jaw_3.rotation.set(-0.3, 0.0, 0.192);
  }
  node_jaw_3.userData.sculptComponent = {"id": "jaw", "name": "Lower jaw", "level": "macro", "role": "jaw", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Lower jaw: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Lower jaw smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.7, -1.1500000000000001, 0.9], "localEnd": [0.7, -1.1500000000000001, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.4831999999999996, "height": 1.2803999999999998, "depth": 3.2, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.7, -1.1500000000000001, 0.9], "rotation": [-0.3, 0, 0.192], "scale": [2.4831999999999996, 1.2803999999999998, 3.2]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_jaw_3.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_jaw_3);
  nodes["jaw"] = node_jaw_3;
  const mesh_jaw_3Geometry = endpoint_jaw_3
    ? new THREE.CylinderGeometry(endpoint_jaw_3.endRadius, endpoint_jaw_3.baseRadius, endpoint_jaw_3.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_jaw_3) {
    mesh_jaw_3Geometry.scale(2.4831999999999996, 1.2803999999999998, 3.2);
  }
  const mesh_jaw_3 = new THREE.Mesh(
    mesh_jaw_3Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_jaw_3.name = "Lower jaw";
  if (endpoint_jaw_3) {
    mesh_jaw_3.position.copy(endpoint_jaw_3.midpoint);
    mesh_jaw_3.quaternion.copy(endpoint_jaw_3.quaternion);
  }
  mesh_jaw_3.castShadow = options.castShadow ?? true;
  mesh_jaw_3.receiveShadow = options.receiveShadow ?? true;
  mesh_jaw_3.userData.sculptComponent = {"id": "jaw", "name": "Lower jaw", "level": "macro", "role": "jaw", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Lower jaw: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Lower jaw smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.7, -1.1500000000000001, 0.9], "localEnd": [0.7, -1.1500000000000001, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.4831999999999996, "height": 1.2803999999999998, "depth": 3.2, "units": "relative", "confidence": 0.7}, "transform": {"position": [0.7, -1.1500000000000001, 0.9], "rotation": [-0.3, 0, 0.192], "scale": [2.4831999999999996, 1.2803999999999998, 3.2]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(143, 138, 60, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_jaw_3.add(mesh_jaw_3);
  meshes["jaw"] = mesh_jaw_3;
  colliders["jaw"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_mouth_4 = makeAttachmentEndpoint(null);
  const node_mouth_4 = new THREE.Group();
  node_mouth_4.name = "Mouth interior__pivot";
  node_mouth_4.scale.set(1, 1, 1);
  if (endpoint_mouth_4) {
    node_mouth_4.position.copy(endpoint_mouth_4.start);
    node_mouth_4.rotation.set(-0.15, 0.0, 0.0);
  } else {
    node_mouth_4.position.set(0.45, -0.3, 1.15);
    node_mouth_4.rotation.set(-0.15, 0.0, 0.0);
  }
  node_mouth_4.userData.sculptComponent = {"id": "mouth", "name": "Mouth interior", "level": "meso", "role": "mouth-interior", "importance": 0.6, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Mouth interior: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Mouth interior smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.45, -0.3, 1.15], "localEnd": [0.45, -0.3, 1.15], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.9, "height": 0.9, "depth": 2.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.45, -0.3, 1.15], "rotation": [-0.15, 0, 0], "scale": [1.9, 0.9, 2.3]}, "material": "mouthDark", "materialLayers": ["mouthDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(34, 35, 39, 1.0)", "secondaryAlbedo": "rgba(28, 28, 30, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "mouth-dark", "description": "dark cavity material", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_mouth_4.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_mouth_4);
  nodes["mouth"] = node_mouth_4;
  const mesh_mouth_4Geometry = endpoint_mouth_4
    ? new THREE.CylinderGeometry(endpoint_mouth_4.endRadius, endpoint_mouth_4.baseRadius, endpoint_mouth_4.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_mouth_4) {
    mesh_mouth_4Geometry.scale(1.9, 0.9, 2.3);
  }
  const mesh_mouth_4 = new THREE.Mesh(
    mesh_mouth_4Geometry,
    materialMap["mouthDark"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_mouth_4.name = "Mouth interior";
  if (endpoint_mouth_4) {
    mesh_mouth_4.position.copy(endpoint_mouth_4.midpoint);
    mesh_mouth_4.quaternion.copy(endpoint_mouth_4.quaternion);
  }
  mesh_mouth_4.castShadow = options.castShadow ?? true;
  mesh_mouth_4.receiveShadow = options.receiveShadow ?? true;
  mesh_mouth_4.userData.sculptComponent = {"id": "mouth", "name": "Mouth interior", "level": "meso", "role": "mouth-interior", "importance": 0.6, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Mouth interior: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Mouth interior smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.45, -0.3, 1.15], "localEnd": [0.45, -0.3, 1.15], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.9, "height": 0.9, "depth": 2.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.45, -0.3, 1.15], "rotation": [-0.15, 0, 0], "scale": [1.9, 0.9, 2.3]}, "material": "mouthDark", "materialLayers": ["mouthDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(34, 35, 39, 1.0)", "secondaryAlbedo": "rgba(28, 28, 30, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "mouth-dark", "description": "dark cavity material", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_mouth_4.add(mesh_mouth_4);
  meshes["mouth"] = mesh_mouth_4;
  colliders["mouth"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_nose_5 = makeAttachmentEndpoint(null);
  const node_nose_5 = new THREE.Group();
  node_nose_5.name = "Nose__pivot";
  node_nose_5.scale.set(1, 1, 1);
  if (endpoint_nose_5) {
    node_nose_5.position.copy(endpoint_nose_5.start);
    node_nose_5.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_nose_5.position.set(0.36, 0.69, 2.6);
    node_nose_5.rotation.set(0.0, 0.0, 0.0);
  }
  node_nose_5.userData.sculptComponent = {"id": "nose", "name": "Nose", "level": "meso", "role": "nose", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Nose: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Nose smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.36, 0.69, 2.6], "localEnd": [0.36, 0.69, 2.6], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.6, "depth": 0.75, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.36, 0.69, 2.6], "rotation": [0, 0, 0], "scale": [0.9, 0.6, 0.75]}, "material": "noseGloss", "materialLayers": ["noseGloss"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 22, 1.0)", "secondaryAlbedo": "rgba(42, 42, 45, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "nose-gloss", "description": "glossy black specular nose", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_nose_5.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_nose_5);
  nodes["nose"] = node_nose_5;
  const mesh_nose_5Geometry = endpoint_nose_5
    ? new THREE.CylinderGeometry(endpoint_nose_5.endRadius, endpoint_nose_5.baseRadius, endpoint_nose_5.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_nose_5) {
    mesh_nose_5Geometry.scale(0.9, 0.6, 0.75);
  }
  const mesh_nose_5 = new THREE.Mesh(
    mesh_nose_5Geometry,
    materialMap["noseGloss"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_nose_5.name = "Nose";
  if (endpoint_nose_5) {
    mesh_nose_5.position.copy(endpoint_nose_5.midpoint);
    mesh_nose_5.quaternion.copy(endpoint_nose_5.quaternion);
  }
  mesh_nose_5.castShadow = options.castShadow ?? true;
  mesh_nose_5.receiveShadow = options.receiveShadow ?? true;
  mesh_nose_5.userData.sculptComponent = {"id": "nose", "name": "Nose", "level": "meso", "role": "nose", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Nose: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Nose smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.36, 0.69, 2.6], "localEnd": [0.36, 0.69, 2.6], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.9, "height": 0.6, "depth": 0.75, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.36, 0.69, 2.6], "rotation": [0, 0, 0], "scale": [0.9, 0.6, 0.75]}, "material": "noseGloss", "materialLayers": ["noseGloss"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(20, 20, 22, 1.0)", "secondaryAlbedo": "rgba(42, 42, 45, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "nose-gloss", "description": "glossy black specular nose", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_nose_5.add(mesh_nose_5);
  meshes["nose"] = mesh_nose_5;
  colliders["nose"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_earR_6 = makeAttachmentEndpoint(null);
  const node_earR_6 = new THREE.Group();
  node_earR_6.name = "Ear R__pivot";
  node_earR_6.scale.set(1, 1, 1);
  if (endpoint_earR_6) {
    node_earR_6.position.copy(endpoint_earR_6.start);
    node_earR_6.rotation.set(0.0, 0.0, -0.43);
  } else {
    node_earR_6.position.set(1.8899999999999997, 2.4999999999999996, -0.4);
    node_earR_6.rotation.set(0.0, 0.0, -0.43);
  }
  node_earR_6.userData.sculptComponent = {"id": "earR", "name": "Ear R", "level": "meso", "role": "ear", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear R: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.8899999999999997, 2.4999999999999996, -0.4], "localEnd": [1.8899999999999997, 2.4999999999999996, -0.4], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5399999999999996, "height": 3.6784000000000003, "depth": 0.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.8899999999999997, 2.4999999999999996, -0.4], "rotation": [0, 0, -0.43], "scale": [1.5399999999999996, 3.6784000000000003, 0.9]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(141, 136, 77, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earR_6.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_earR_6);
  nodes["earR"] = node_earR_6;
  const mesh_earR_6Geometry = endpoint_earR_6
    ? new THREE.CylinderGeometry(endpoint_earR_6.endRadius, endpoint_earR_6.baseRadius, endpoint_earR_6.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_earR_6) {
    mesh_earR_6Geometry.scale(1.5399999999999996, 3.6784000000000003, 0.9);
  }
  const mesh_earR_6 = new THREE.Mesh(
    mesh_earR_6Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_earR_6.name = "Ear R";
  if (endpoint_earR_6) {
    mesh_earR_6.position.copy(endpoint_earR_6.midpoint);
    mesh_earR_6.quaternion.copy(endpoint_earR_6.quaternion);
  }
  mesh_earR_6.castShadow = options.castShadow ?? true;
  mesh_earR_6.receiveShadow = options.receiveShadow ?? true;
  mesh_earR_6.userData.sculptComponent = {"id": "earR", "name": "Ear R", "level": "meso", "role": "ear", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear R: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.8899999999999997, 2.4999999999999996, -0.4], "localEnd": [1.8899999999999997, 2.4999999999999996, -0.4], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.5399999999999996, "height": 3.6784000000000003, "depth": 0.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.8899999999999997, 2.4999999999999996, -0.4], "rotation": [0, 0, -0.43], "scale": [1.5399999999999996, 3.6784000000000003, 0.9]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(141, 136, 77, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earR_6.add(mesh_earR_6);
  meshes["earR"] = mesh_earR_6;
  colliders["earR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_earInnerR_7 = makeAttachmentEndpoint(null);
  const node_earInnerR_7 = new THREE.Group();
  node_earInnerR_7.name = "Ear inner panel R__pivot";
  node_earInnerR_7.scale.set(1, 1, 1);
  if (endpoint_earInnerR_7) {
    node_earInnerR_7.position.copy(endpoint_earInnerR_7.start);
    node_earInnerR_7.rotation.set(-0.1, 0.0, -0.43);
  } else {
    node_earInnerR_7.position.set(1.8900000000000001, 2.4999999999999996, 0.0);
    node_earInnerR_7.rotation.set(-0.1, 0.0, -0.43);
  }
  node_earInnerR_7.userData.sculptComponent = {"id": "earInnerR", "name": "Ear inner panel R", "level": "micro", "role": "ear-inner-panel", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear inner panel R: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear inner panel R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.8900000000000001, 2.4999999999999996, 0.0], "localEnd": [1.8900000000000001, 2.4999999999999996, 0.0], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 2.508, "depth": 0.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.8900000000000001, 2.4999999999999996, 0.0], "rotation": [-0.1, 0, -0.43], "scale": [1.0, 2.508, 0.3]}, "material": "earInner", "materialLayers": ["earInner"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(173, 167, 87, 1.0)", "secondaryAlbedo": "rgba(141, 136, 77, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earInnerR_7.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_earInnerR_7);
  nodes["earInnerR"] = node_earInnerR_7;
  const mesh_earInnerR_7Geometry = endpoint_earInnerR_7
    ? new THREE.CylinderGeometry(endpoint_earInnerR_7.endRadius, endpoint_earInnerR_7.baseRadius, endpoint_earInnerR_7.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_earInnerR_7) {
    mesh_earInnerR_7Geometry.scale(1.0, 2.508, 0.3);
  }
  const mesh_earInnerR_7 = new THREE.Mesh(
    mesh_earInnerR_7Geometry,
    materialMap["earInner"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_earInnerR_7.name = "Ear inner panel R";
  if (endpoint_earInnerR_7) {
    mesh_earInnerR_7.position.copy(endpoint_earInnerR_7.midpoint);
    mesh_earInnerR_7.quaternion.copy(endpoint_earInnerR_7.quaternion);
  }
  mesh_earInnerR_7.castShadow = options.castShadow ?? true;
  mesh_earInnerR_7.receiveShadow = options.receiveShadow ?? true;
  mesh_earInnerR_7.userData.sculptComponent = {"id": "earInnerR", "name": "Ear inner panel R", "level": "micro", "role": "ear-inner-panel", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear inner panel R: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear inner panel R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.8900000000000001, 2.4999999999999996, 0.0], "localEnd": [1.8900000000000001, 2.4999999999999996, 0.0], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.0, "height": 2.508, "depth": 0.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.8900000000000001, 2.4999999999999996, 0.0], "rotation": [-0.1, 0, -0.43], "scale": [1.0, 2.508, 0.3]}, "material": "earInner", "materialLayers": ["earInner"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(173, 167, 87, 1.0)", "secondaryAlbedo": "rgba(141, 136, 77, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earInnerR_7.add(mesh_earInnerR_7);
  meshes["earInnerR"] = mesh_earInnerR_7;
  colliders["earInnerR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_finR_8 = makeAttachmentEndpoint(null);
  const node_finR_8 = new THREE.Group();
  node_finR_8.name = "Cheek fin R__pivot";
  node_finR_8.scale.set(1, 1, 1);
  if (endpoint_finR_8) {
    node_finR_8.position.copy(endpoint_finR_8.start);
    node_finR_8.rotation.set(0.0, 0.0, -0.15200000000000005);
  } else {
    node_finR_8.position.set(2.45, 0.14, -0.1);
    node_finR_8.rotation.set(0.0, 0.0, -0.15200000000000005);
  }
  node_finR_8.userData.sculptComponent = {"id": "finR", "name": "Cheek fin R", "level": "meso", "role": "cheek-fin", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cheek fin R: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cheek fin R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.45, 0.14, -0.1], "localEnd": [2.45, 0.14, -0.1], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.46, "height": 0.7799999999999996, "depth": 2.4, "units": "relative", "confidence": 0.7}, "transform": {"position": [2.45, 0.14, -0.1], "rotation": [0, 0, -0.15200000000000005], "scale": [4.46, 0.7799999999999996, 2.4]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(144, 138, 59, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_finR_8.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_finR_8);
  nodes["finR"] = node_finR_8;
  const mesh_finR_8Geometry = endpoint_finR_8
    ? new THREE.CylinderGeometry(endpoint_finR_8.endRadius, endpoint_finR_8.baseRadius, endpoint_finR_8.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_finR_8) {
    mesh_finR_8Geometry.scale(4.46, 0.7799999999999996, 2.4);
  }
  const mesh_finR_8 = new THREE.Mesh(
    mesh_finR_8Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_finR_8.name = "Cheek fin R";
  if (endpoint_finR_8) {
    mesh_finR_8.position.copy(endpoint_finR_8.midpoint);
    mesh_finR_8.quaternion.copy(endpoint_finR_8.quaternion);
  }
  mesh_finR_8.castShadow = options.castShadow ?? true;
  mesh_finR_8.receiveShadow = options.receiveShadow ?? true;
  mesh_finR_8.userData.sculptComponent = {"id": "finR", "name": "Cheek fin R", "level": "meso", "role": "cheek-fin", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cheek fin R: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cheek fin R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.45, 0.14, -0.1], "localEnd": [2.45, 0.14, -0.1], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.46, "height": 0.7799999999999996, "depth": 2.4, "units": "relative", "confidence": 0.7}, "transform": {"position": [2.45, 0.14, -0.1], "rotation": [0, 0, -0.15200000000000005], "scale": [4.46, 0.7799999999999996, 2.4]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(144, 138, 59, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_finR_8.add(mesh_finR_8);
  meshes["finR"] = mesh_finR_8;
  colliders["finR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_eyeR_9 = makeAttachmentEndpoint(null);
  const node_eyeR_9 = new THREE.Group();
  node_eyeR_9.name = "Eye R__pivot";
  node_eyeR_9.scale.set(1, 1, 1);
  if (endpoint_eyeR_9) {
    node_eyeR_9.position.copy(endpoint_eyeR_9.start);
    node_eyeR_9.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_eyeR_9.position.set(2.0, 0.8, 0.9);
    node_eyeR_9.rotation.set(0.0, 0.0, 0.0);
  }
  node_eyeR_9.userData.sculptComponent = {"id": "eyeR", "name": "Eye R", "level": "meso", "role": "eye", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Eye R: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eye R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.0, 0.8, 0.9], "localEnd": [2.0, 0.8, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.6, "height": 0.6, "depth": 0.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.0, 0.8, 0.9], "rotation": [0, 0, 0], "scale": [0.6, 0.6, 0.6]}, "material": "eyeCream", "materialLayers": ["eyeCream"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(214, 211, 179, 1.0)", "secondaryAlbedo": "rgba(185, 181, 150, 1.0)", "materialClass": "ceramic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_eyeR_9.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_eyeR_9);
  nodes["eyeR"] = node_eyeR_9;
  const mesh_eyeR_9Geometry = endpoint_eyeR_9
    ? new THREE.CylinderGeometry(endpoint_eyeR_9.endRadius, endpoint_eyeR_9.baseRadius, endpoint_eyeR_9.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_eyeR_9) {
    mesh_eyeR_9Geometry.scale(0.6, 0.6, 0.6);
  }
  const mesh_eyeR_9 = new THREE.Mesh(
    mesh_eyeR_9Geometry,
    materialMap["eyeCream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eyeR_9.name = "Eye R";
  if (endpoint_eyeR_9) {
    mesh_eyeR_9.position.copy(endpoint_eyeR_9.midpoint);
    mesh_eyeR_9.quaternion.copy(endpoint_eyeR_9.quaternion);
  }
  mesh_eyeR_9.castShadow = options.castShadow ?? true;
  mesh_eyeR_9.receiveShadow = options.receiveShadow ?? true;
  mesh_eyeR_9.userData.sculptComponent = {"id": "eyeR", "name": "Eye R", "level": "meso", "role": "eye", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Eye R: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eye R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.0, 0.8, 0.9], "localEnd": [2.0, 0.8, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.6, "height": 0.6, "depth": 0.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.0, 0.8, 0.9], "rotation": [0, 0, 0], "scale": [0.6, 0.6, 0.6]}, "material": "eyeCream", "materialLayers": ["eyeCream"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(214, 211, 179, 1.0)", "secondaryAlbedo": "rgba(185, 181, 150, 1.0)", "materialClass": "ceramic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_eyeR_9.add(mesh_eyeR_9);
  meshes["eyeR"] = mesh_eyeR_9;
  colliders["eyeR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_pupilR_10 = makeAttachmentEndpoint(null);
  const node_pupilR_10 = new THREE.Group();
  node_pupilR_10.name = "Pupil R__pivot";
  node_pupilR_10.scale.set(1, 1, 1);
  if (endpoint_pupilR_10) {
    node_pupilR_10.position.copy(endpoint_pupilR_10.start);
    node_pupilR_10.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_pupilR_10.position.set(2.03, 0.75, 1.17);
    node_pupilR_10.rotation.set(0.0, 0.0, 0.0);
  }
  node_pupilR_10.userData.sculptComponent = {"id": "pupilR", "name": "Pupil R", "level": "micro", "role": "pupil", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "continuous-sculpt", "topologyRationale": "Pupil R: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Pupil R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.03, 0.75, 1.17], "localEnd": [2.03, 0.75, 1.17], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.28, "height": 0.28, "depth": 0.2, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.03, 0.75, 1.17], "rotation": [0, 0, 0], "scale": [0.28, 0.28, 0.2]}, "material": "pupilDark", "materialLayers": ["pupilDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(59, 52, 46, 1.0)", "secondaryAlbedo": "rgba(43, 38, 34, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_pupilR_10.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_pupilR_10);
  nodes["pupilR"] = node_pupilR_10;
  const mesh_pupilR_10Geometry = endpoint_pupilR_10
    ? new THREE.CylinderGeometry(endpoint_pupilR_10.endRadius, endpoint_pupilR_10.baseRadius, endpoint_pupilR_10.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_pupilR_10) {
    mesh_pupilR_10Geometry.scale(0.28, 0.28, 0.2);
  }
  const mesh_pupilR_10 = new THREE.Mesh(
    mesh_pupilR_10Geometry,
    materialMap["pupilDark"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_pupilR_10.name = "Pupil R";
  if (endpoint_pupilR_10) {
    mesh_pupilR_10.position.copy(endpoint_pupilR_10.midpoint);
    mesh_pupilR_10.quaternion.copy(endpoint_pupilR_10.quaternion);
  }
  mesh_pupilR_10.castShadow = options.castShadow ?? true;
  mesh_pupilR_10.receiveShadow = options.receiveShadow ?? true;
  mesh_pupilR_10.userData.sculptComponent = {"id": "pupilR", "name": "Pupil R", "level": "micro", "role": "pupil", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "continuous-sculpt", "topologyRationale": "Pupil R: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Pupil R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.03, 0.75, 1.17], "localEnd": [2.03, 0.75, 1.17], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.28, "height": 0.28, "depth": 0.2, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.03, 0.75, 1.17], "rotation": [0, 0, 0], "scale": [0.28, 0.28, 0.2]}, "material": "pupilDark", "materialLayers": ["pupilDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(59, 52, 46, 1.0)", "secondaryAlbedo": "rgba(43, 38, 34, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_pupilR_10.add(mesh_pupilR_10);
  meshes["pupilR"] = mesh_pupilR_10;
  colliders["pupilR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_lidR_11 = makeAttachmentEndpoint(null);
  const node_lidR_11 = new THREE.Group();
  node_lidR_11.name = "Eyelid R__pivot";
  node_lidR_11.scale.set(1, 1, 1);
  if (endpoint_lidR_11) {
    node_lidR_11.position.copy(endpoint_lidR_11.start);
    node_lidR_11.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_lidR_11.position.set(2.0, 1.03, 0.93);
    node_lidR_11.rotation.set(0.0, 0.0, 0.0);
  }
  node_lidR_11.userData.sculptComponent = {"id": "lidR", "name": "Eyelid R", "level": "micro", "role": "eyelid", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Eyelid R: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eyelid R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.0, 1.03, 0.93], "localEnd": [2.0, 1.03, 0.93], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.4, "depth": 0.7, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.0, 1.03, 0.93], "rotation": [0, 0, 0], "scale": [0.72, 0.4, 0.7]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 161, 74, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_lidR_11.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_lidR_11);
  nodes["lidR"] = node_lidR_11;
  const mesh_lidR_11Geometry = endpoint_lidR_11
    ? new THREE.CylinderGeometry(endpoint_lidR_11.endRadius, endpoint_lidR_11.baseRadius, endpoint_lidR_11.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_lidR_11) {
    mesh_lidR_11Geometry.scale(0.72, 0.4, 0.7);
  }
  const mesh_lidR_11 = new THREE.Mesh(
    mesh_lidR_11Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_lidR_11.name = "Eyelid R";
  if (endpoint_lidR_11) {
    mesh_lidR_11.position.copy(endpoint_lidR_11.midpoint);
    mesh_lidR_11.quaternion.copy(endpoint_lidR_11.quaternion);
  }
  mesh_lidR_11.castShadow = options.castShadow ?? true;
  mesh_lidR_11.receiveShadow = options.receiveShadow ?? true;
  mesh_lidR_11.userData.sculptComponent = {"id": "lidR", "name": "Eyelid R", "level": "micro", "role": "eyelid", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Eyelid R: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eyelid R smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [2.0, 1.03, 0.93], "localEnd": [2.0, 1.03, 0.93], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.4, "depth": 0.7, "units": "relative", "confidence": 0.75}, "transform": {"position": [2.0, 1.03, 0.93], "rotation": [0, 0, 0], "scale": [0.72, 0.4, 0.7]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 161, 74, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_lidR_11.add(mesh_lidR_11);
  meshes["lidR"] = mesh_lidR_11;
  colliders["lidR"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_earL_12 = makeAttachmentEndpoint(null);
  const node_earL_12 = new THREE.Group();
  node_earL_12.name = "Ear L__pivot";
  node_earL_12.scale.set(1, 1, 1);
  if (endpoint_earL_12) {
    node_earL_12.position.copy(endpoint_earL_12.start);
    node_earL_12.rotation.set(0.0, 0.0, -0.036000000000000004);
  } else {
    node_earL_12.position.set(-0.7900000000000001, 2.55, -0.4);
    node_earL_12.rotation.set(0.0, 0.0, -0.036000000000000004);
  }
  node_earL_12.userData.sculptComponent = {"id": "earL", "name": "Ear L", "level": "meso", "role": "ear", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear L: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.7900000000000001, 2.55, -0.4], "localEnd": [-0.7900000000000001, 2.55, -0.4], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.14, "height": 3.6278, "depth": 0.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.7900000000000001, 2.55, -0.4], "rotation": [0, 0, -0.036000000000000004], "scale": [2.14, 3.6278, 0.9]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(141, 136, 77, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earL_12.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_earL_12);
  nodes["earL"] = node_earL_12;
  const mesh_earL_12Geometry = endpoint_earL_12
    ? new THREE.CylinderGeometry(endpoint_earL_12.endRadius, endpoint_earL_12.baseRadius, endpoint_earL_12.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_earL_12) {
    mesh_earL_12Geometry.scale(2.14, 3.6278, 0.9);
  }
  const mesh_earL_12 = new THREE.Mesh(
    mesh_earL_12Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_earL_12.name = "Ear L";
  if (endpoint_earL_12) {
    mesh_earL_12.position.copy(endpoint_earL_12.midpoint);
    mesh_earL_12.quaternion.copy(endpoint_earL_12.quaternion);
  }
  mesh_earL_12.castShadow = options.castShadow ?? true;
  mesh_earL_12.receiveShadow = options.receiveShadow ?? true;
  mesh_earL_12.userData.sculptComponent = {"id": "earL", "name": "Ear L", "level": "meso", "role": "ear", "importance": 0.8, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear L: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.7900000000000001, 2.55, -0.4], "localEnd": [-0.7900000000000001, 2.55, -0.4], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 2.14, "height": 3.6278, "depth": 0.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.7900000000000001, 2.55, -0.4], "rotation": [0, 0, -0.036000000000000004], "scale": [2.14, 3.6278, 0.9]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(141, 136, 77, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_earL_12.add(mesh_earL_12);
  meshes["earL"] = mesh_earL_12;
  colliders["earL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_earInnerL_13 = makeAttachmentEndpoint(null);
  const node_earInnerL_13 = new THREE.Group();
  node_earInnerL_13.name = "Ear inner panel L__pivot";
  node_earInnerL_13.scale.set(1, 1, 1);
  if (endpoint_earInnerL_13) {
    node_earInnerL_13.position.copy(endpoint_earInnerL_13.start);
    node_earInnerL_13.rotation.set(-0.1, 0.0, -0.04);
  } else {
    node_earInnerL_13.position.set(-0.79, 2.55, 0.0);
    node_earInnerL_13.rotation.set(-0.1, 0.0, -0.04);
  }
  node_earInnerL_13.userData.sculptComponent = {"id": "earInnerL", "name": "Ear inner panel L", "level": "micro", "role": "ear-inner-panel", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear inner panel L: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear inner panel L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.79, 2.55, 0.0], "localEnd": [-0.79, 2.55, 0.0], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.4, "height": 2.4541, "depth": 0.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.79, 2.55, 0.0], "rotation": [-0.1, 0, -0.04], "scale": [1.4, 2.4541, 0.3]}, "material": "earInner", "materialLayers": ["earInner"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(173, 167, 87, 1.0)", "secondaryAlbedo": "rgba(141, 136, 77, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "ear-inner", "description": "lighter recessed inner ear", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_earInnerL_13.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_earInnerL_13);
  nodes["earInnerL"] = node_earInnerL_13;
  const mesh_earInnerL_13Geometry = endpoint_earInnerL_13
    ? new THREE.CylinderGeometry(endpoint_earInnerL_13.endRadius, endpoint_earInnerL_13.baseRadius, endpoint_earInnerL_13.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_earInnerL_13) {
    mesh_earInnerL_13Geometry.scale(1.4, 2.4541, 0.3);
  }
  const mesh_earInnerL_13 = new THREE.Mesh(
    mesh_earInnerL_13Geometry,
    materialMap["earInner"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_earInnerL_13.name = "Ear inner panel L";
  if (endpoint_earInnerL_13) {
    mesh_earInnerL_13.position.copy(endpoint_earInnerL_13.midpoint);
    mesh_earInnerL_13.quaternion.copy(endpoint_earInnerL_13.quaternion);
  }
  mesh_earInnerL_13.castShadow = options.castShadow ?? true;
  mesh_earInnerL_13.receiveShadow = options.receiveShadow ?? true;
  mesh_earInnerL_13.userData.sculptComponent = {"id": "earInnerL", "name": "Ear inner panel L", "level": "micro", "role": "ear-inner-panel", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "assembled-solid", "topologyRationale": "Ear inner panel L: cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Ear inner panel L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.79, 2.55, 0.0], "localEnd": [-0.79, 2.55, 0.0], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 1.4, "height": 2.4541, "depth": 0.3, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.79, 2.55, 0.0], "rotation": [-0.1, 0, -0.04], "scale": [1.4, 2.4541, 0.3]}, "material": "earInner", "materialLayers": ["earInner"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(173, 167, 87, 1.0)", "secondaryAlbedo": "rgba(141, 136, 77, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "ear-inner", "description": "lighter recessed inner ear", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_earInnerL_13.add(mesh_earInnerL_13);
  meshes["earInnerL"] = mesh_earInnerL_13;
  colliders["earInnerL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_finL_14 = makeAttachmentEndpoint(null);
  const node_finL_14 = new THREE.Group();
  node_finL_14.name = "Cheek fin L__pivot";
  node_finL_14.scale.set(1, 1, 1);
  if (endpoint_finL_14) {
    node_finL_14.position.copy(endpoint_finL_14.start);
    node_finL_14.rotation.set(0.0, 0.0, 0.502);
  } else {
    node_finL_14.position.set(-2.6, -0.5499999999999999, -0.1);
    node_finL_14.rotation.set(0.0, 0.0, 0.502);
  }
  node_finL_14.userData.sculptComponent = {"id": "finL", "name": "Cheek fin L", "level": "meso", "role": "cheek-fin", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cheek fin L: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cheek fin L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-2.6, -0.5499999999999999, -0.1], "localEnd": [-2.6, -0.5499999999999999, -0.1], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.8, "height": 1.8, "depth": 2.4, "units": "relative", "confidence": 0.7}, "transform": {"position": [-2.6, -0.5499999999999999, -0.1], "rotation": [0, 0, 0.502], "scale": [3.8, 1.8, 2.4]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(144, 138, 59, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "cheek-fin", "description": "flared cheek fin", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_finL_14.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_finL_14);
  nodes["finL"] = node_finL_14;
  const mesh_finL_14Geometry = endpoint_finL_14
    ? new THREE.CylinderGeometry(endpoint_finL_14.endRadius, endpoint_finL_14.baseRadius, endpoint_finL_14.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_finL_14) {
    mesh_finL_14Geometry.scale(3.8, 1.8, 2.4);
  }
  const mesh_finL_14 = new THREE.Mesh(
    mesh_finL_14Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_finL_14.name = "Cheek fin L";
  if (endpoint_finL_14) {
    mesh_finL_14.position.copy(endpoint_finL_14.midpoint);
    mesh_finL_14.quaternion.copy(endpoint_finL_14.quaternion);
  }
  mesh_finL_14.castShadow = options.castShadow ?? true;
  mesh_finL_14.receiveShadow = options.receiveShadow ?? true;
  mesh_finL_14.userData.sculptComponent = {"id": "finL", "name": "Cheek fin L", "level": "meso", "role": "cheek-fin", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Cheek fin L: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Cheek fin L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-2.6, -0.5499999999999999, -0.1], "localEnd": [-2.6, -0.5499999999999999, -0.1], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 3.8, "height": 1.8, "depth": 2.4, "units": "relative", "confidence": 0.7}, "transform": {"position": [-2.6, -0.5499999999999999, -0.1], "rotation": [0, 0, 0.502], "scale": [3.8, 1.8, 2.4]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(144, 138, 59, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "cheek-fin", "description": "flared cheek fin", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_finL_14.add(mesh_finL_14);
  meshes["finL"] = mesh_finL_14;
  colliders["finL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_eyeL_15 = makeAttachmentEndpoint(null);
  const node_eyeL_15 = new THREE.Group();
  node_eyeL_15.name = "Eye L__pivot";
  node_eyeL_15.scale.set(1, 1, 1);
  if (endpoint_eyeL_15) {
    node_eyeL_15.position.copy(endpoint_eyeL_15.start);
    node_eyeL_15.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_eyeL_15.position.set(-0.94, 0.8, 0.9);
    node_eyeL_15.rotation.set(0.0, 0.0, 0.0);
  }
  node_eyeL_15.userData.sculptComponent = {"id": "eyeL", "name": "Eye L", "level": "meso", "role": "eye", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Eye L: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eye L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.94, 0.8, 0.9], "localEnd": [-0.94, 0.8, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.6, "height": 0.6, "depth": 0.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.94, 0.8, 0.9], "rotation": [0, 0, 0], "scale": [0.6, 0.6, 0.6]}, "material": "eyeCream", "materialLayers": ["eyeCream"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(214, 211, 179, 1.0)", "secondaryAlbedo": "rgba(185, 181, 150, 1.0)", "materialClass": "ceramic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_eyeL_15.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_eyeL_15);
  nodes["eyeL"] = node_eyeL_15;
  const mesh_eyeL_15Geometry = endpoint_eyeL_15
    ? new THREE.CylinderGeometry(endpoint_eyeL_15.endRadius, endpoint_eyeL_15.baseRadius, endpoint_eyeL_15.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_eyeL_15) {
    mesh_eyeL_15Geometry.scale(0.6, 0.6, 0.6);
  }
  const mesh_eyeL_15 = new THREE.Mesh(
    mesh_eyeL_15Geometry,
    materialMap["eyeCream"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_eyeL_15.name = "Eye L";
  if (endpoint_eyeL_15) {
    mesh_eyeL_15.position.copy(endpoint_eyeL_15.midpoint);
    mesh_eyeL_15.quaternion.copy(endpoint_eyeL_15.quaternion);
  }
  mesh_eyeL_15.castShadow = options.castShadow ?? true;
  mesh_eyeL_15.receiveShadow = options.receiveShadow ?? true;
  mesh_eyeL_15.userData.sculptComponent = {"id": "eyeL", "name": "Eye L", "level": "meso", "role": "eye", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "assembled-solid", "topologyRationale": "Eye L: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eye L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.94, 0.8, 0.9], "localEnd": [-0.94, 0.8, 0.9], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.6, "height": 0.6, "depth": 0.6, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.94, 0.8, 0.9], "rotation": [0, 0, 0], "scale": [0.6, 0.6, 0.6]}, "material": "eyeCream", "materialLayers": ["eyeCream"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(214, 211, 179, 1.0)", "secondaryAlbedo": "rgba(185, 181, 150, 1.0)", "materialClass": "ceramic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_eyeL_15.add(mesh_eyeL_15);
  meshes["eyeL"] = mesh_eyeL_15;
  colliders["eyeL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_pupilL_16 = makeAttachmentEndpoint(null);
  const node_pupilL_16 = new THREE.Group();
  node_pupilL_16.name = "Pupil L__pivot";
  node_pupilL_16.scale.set(1, 1, 1);
  if (endpoint_pupilL_16) {
    node_pupilL_16.position.copy(endpoint_pupilL_16.start);
    node_pupilL_16.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_pupilL_16.position.set(-0.97, 0.75, 1.17);
    node_pupilL_16.rotation.set(0.0, 0.0, 0.0);
  }
  node_pupilL_16.userData.sculptComponent = {"id": "pupilL", "name": "Pupil L", "level": "micro", "role": "pupil", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "continuous-sculpt", "topologyRationale": "Pupil L: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Pupil L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.97, 0.75, 1.17], "localEnd": [-0.97, 0.75, 1.17], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.28, "height": 0.28, "depth": 0.2, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.97, 0.75, 1.17], "rotation": [0, 0, 0], "scale": [0.28, 0.28, 0.2]}, "material": "pupilDark", "materialLayers": ["pupilDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(59, 52, 46, 1.0)", "secondaryAlbedo": "rgba(43, 38, 34, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_pupilL_16.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_pupilL_16);
  nodes["pupilL"] = node_pupilL_16;
  const mesh_pupilL_16Geometry = endpoint_pupilL_16
    ? new THREE.CylinderGeometry(endpoint_pupilL_16.endRadius, endpoint_pupilL_16.baseRadius, endpoint_pupilL_16.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_pupilL_16) {
    mesh_pupilL_16Geometry.scale(0.28, 0.28, 0.2);
  }
  const mesh_pupilL_16 = new THREE.Mesh(
    mesh_pupilL_16Geometry,
    materialMap["pupilDark"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_pupilL_16.name = "Pupil L";
  if (endpoint_pupilL_16) {
    mesh_pupilL_16.position.copy(endpoint_pupilL_16.midpoint);
    mesh_pupilL_16.quaternion.copy(endpoint_pupilL_16.quaternion);
  }
  mesh_pupilL_16.castShadow = options.castShadow ?? true;
  mesh_pupilL_16.receiveShadow = options.receiveShadow ?? true;
  mesh_pupilL_16.userData.sculptComponent = {"id": "pupilL", "name": "Pupil L", "level": "micro", "role": "pupil", "importance": 0.7, "confidence": 0.75, "primitive": "sphere", "topologyClass": "continuous-sculpt", "topologyRationale": "Pupil L: sphere approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Pupil L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.97, 0.75, 1.17], "localEnd": [-0.97, 0.75, 1.17], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.28, "height": 0.28, "depth": 0.2, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.97, 0.75, 1.17], "rotation": [0, 0, 0], "scale": [0.28, 0.28, 0.2]}, "material": "pupilDark", "materialLayers": ["pupilDark"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(59, 52, 46, 1.0)", "secondaryAlbedo": "rgba(43, 38, 34, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [], "evidenceRefs": ["full-object"]};
  node_pupilL_16.add(mesh_pupilL_16);
  meshes["pupilL"] = mesh_pupilL_16;
  colliders["pupilL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_lidL_17 = makeAttachmentEndpoint(null);
  const node_lidL_17 = new THREE.Group();
  node_lidL_17.name = "Eyelid L__pivot";
  node_lidL_17.scale.set(1, 1, 1);
  if (endpoint_lidL_17) {
    node_lidL_17.position.copy(endpoint_lidL_17.start);
    node_lidL_17.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_lidL_17.position.set(-0.94, 1.03, 0.93);
    node_lidL_17.rotation.set(0.0, 0.0, 0.0);
  }
  node_lidL_17.userData.sculptComponent = {"id": "lidL", "name": "Eyelid L", "level": "micro", "role": "eyelid", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Eyelid L: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eyelid L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.94, 1.03, 0.93], "localEnd": [-0.94, 1.03, 0.93], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.4, "depth": 0.7, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.94, 1.03, 0.93], "rotation": [0, 0, 0], "scale": [0.72, 0.4, 0.7]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 161, 74, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "eye-lid", "description": "half-lidded eye cap", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_lidL_17.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_lidL_17);
  nodes["lidL"] = node_lidL_17;
  const mesh_lidL_17Geometry = endpoint_lidL_17
    ? new THREE.CylinderGeometry(endpoint_lidL_17.endRadius, endpoint_lidL_17.baseRadius, endpoint_lidL_17.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_lidL_17) {
    mesh_lidL_17Geometry.scale(0.72, 0.4, 0.7);
  }
  const mesh_lidL_17 = new THREE.Mesh(
    mesh_lidL_17Geometry,
    materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_lidL_17.name = "Eyelid L";
  if (endpoint_lidL_17) {
    mesh_lidL_17.position.copy(endpoint_lidL_17.midpoint);
    mesh_lidL_17.quaternion.copy(endpoint_lidL_17.quaternion);
  }
  mesh_lidL_17.castShadow = options.castShadow ?? true;
  mesh_lidL_17.receiveShadow = options.receiveShadow ?? true;
  mesh_lidL_17.userData.sculptComponent = {"id": "lidL", "name": "Eyelid L", "level": "micro", "role": "eyelid", "importance": 0.7, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "continuous-sculpt", "topologyRationale": "Eyelid L: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Eyelid L smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.94, 1.03, 0.93], "localEnd": [-0.94, 1.03, 0.93], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.72, "height": 0.4, "depth": 0.7, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.94, 1.03, 0.93], "rotation": [0, 0, 0], "scale": [0.72, 0.4, 0.7]}, "material": "olive", "materialLayers": ["olive"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(166, 161, 74, 1.0)", "secondaryAlbedo": "rgba(109, 106, 36, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "eye-lid", "description": "half-lidded eye cap", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_lidL_17.add(mesh_lidL_17);
  meshes["lidL"] = mesh_lidL_17;
  colliders["lidL"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const endpoint_band_18 = makeAttachmentEndpoint(null);
  const node_band_18 = new THREE.Group();
  node_band_18.name = "Star band__pivot";
  node_band_18.scale.set(1, 1, 1);
  if (endpoint_band_18) {
    node_band_18.position.copy(endpoint_band_18.start);
    node_band_18.rotation.set(0.5, 0.0, 0.12);
  } else {
    node_band_18.position.set(0.45, 1.5, 0.05);
    node_band_18.rotation.set(0.5, 0.0, 0.12);
  }
  node_band_18.userData.sculptComponent = {"id": "band", "name": "Star band", "level": "meso", "role": "forehead-band", "importance": 0.9, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "Star band: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Star band smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.45, 1.5, 0.05], "localEnd": [0.45, 1.5, 0.05], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.9, "height": 1.25, "depth": 3.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.45, 1.5, 0.05], "rotation": [0.5, 0.0, 0.12], "scale": [4.9, 1.25, 3.9]}, "material": "bandPurple", "materialLayers": ["bandPurple"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(161, 123, 195, 1.0)", "secondaryAlbedo": "rgba(190, 158, 223, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "band-stars", "description": "canvas star pattern on lavender band", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_band_18.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_band_18);
  nodes["band"] = node_band_18;
  const mesh_band_18Geometry = endpoint_band_18
    ? new THREE.CylinderGeometry(endpoint_band_18.endRadius, endpoint_band_18.baseRadius, endpoint_band_18.length, 32, 12)
    : new THREE.SphereGeometry(0.5, 64, 40);
  if (!endpoint_band_18) {
    mesh_band_18Geometry.scale(4.9, 1.25, 3.9);
  }
  const mesh_band_18 = new THREE.Mesh(
    mesh_band_18Geometry,
    materialMap["bandPurple"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_band_18.name = "Star band";
  if (endpoint_band_18) {
    mesh_band_18.position.copy(endpoint_band_18.midpoint);
    mesh_band_18.quaternion.copy(endpoint_band_18.quaternion);
  }
  mesh_band_18.castShadow = options.castShadow ?? true;
  mesh_band_18.receiveShadow = options.receiveShadow ?? true;
  mesh_band_18.userData.sculptComponent = {"id": "band", "name": "Star band", "level": "meso", "role": "forehead-band", "importance": 0.9, "confidence": 0.75, "primitive": "ellipsoid", "topologyClass": "conforming-shell", "topologyRationale": "Star band: ellipsoid approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Star band smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.45, 1.5, 0.05], "localEnd": [0.45, 1.5, 0.05], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 4.9, "height": 1.25, "depth": 3.9, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.45, 1.5, 0.05], "rotation": [0.5, 0.0, 0.12], "scale": [4.9, 1.25, 3.9]}, "material": "bandPurple", "materialLayers": ["bandPurple"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(161, 123, 195, 1.0)", "secondaryAlbedo": "rgba(190, 158, 223, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "band-stars", "description": "canvas star pattern on lavender band", "confidence": 0.7, "level": "meso", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_band_18.add(mesh_band_18);
  meshes["band"] = mesh_band_18;
  colliders["band"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper0_19 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.15, 1.669], "localEnd": [-0.516, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper0_19 = makeAttachmentEndpoint(attachment_tooth_upper0_19);
  const node_tooth_upper0_19 = new THREE.Group();
  node_tooth_upper0_19.name = "tooth_upper0__pivot";
  node_tooth_upper0_19.scale.set(1, 1, 1);
  if (endpoint_tooth_upper0_19) {
    node_tooth_upper0_19.position.copy(endpoint_tooth_upper0_19.start);
    node_tooth_upper0_19.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper0_19.position.set(-0.516, -0.15, 1.669);
    node_tooth_upper0_19.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper0_19.userData.sculptComponent = {"id": "tooth_upper0", "name": "tooth_upper0", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.15, 1.669], "localEnd": [-0.516, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.516, -0.15, 1.669], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper0_19.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper0_19);
  nodes["tooth_upper0"] = node_tooth_upper0_19;
  const mesh_tooth_upper0_19Geometry = endpoint_tooth_upper0_19
    ? new THREE.CylinderGeometry(endpoint_tooth_upper0_19.endRadius, endpoint_tooth_upper0_19.baseRadius, endpoint_tooth_upper0_19.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper0_19) {
    mesh_tooth_upper0_19Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper0_19 = new THREE.Mesh(
    mesh_tooth_upper0_19Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper0_19.name = "tooth_upper0";
  if (endpoint_tooth_upper0_19) {
    mesh_tooth_upper0_19.position.copy(endpoint_tooth_upper0_19.midpoint);
    mesh_tooth_upper0_19.quaternion.copy(endpoint_tooth_upper0_19.quaternion);
  }
  mesh_tooth_upper0_19.castShadow = options.castShadow ?? true;
  mesh_tooth_upper0_19.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper0_19.userData.sculptComponent = {"id": "tooth_upper0", "name": "tooth_upper0", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.15, 1.669], "localEnd": [-0.516, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.516, -0.15, 1.669], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper0_19.add(mesh_tooth_upper0_19);
  meshes["tooth_upper0"] = mesh_tooth_upper0_19;
  colliders["tooth_upper0"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper1_20 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.15, 2.029], "localEnd": [-0.401, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper1_20 = makeAttachmentEndpoint(attachment_tooth_upper1_20);
  const node_tooth_upper1_20 = new THREE.Group();
  node_tooth_upper1_20.name = "tooth_upper1__pivot";
  node_tooth_upper1_20.scale.set(1, 1, 1);
  if (endpoint_tooth_upper1_20) {
    node_tooth_upper1_20.position.copy(endpoint_tooth_upper1_20.start);
    node_tooth_upper1_20.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper1_20.position.set(-0.401, -0.15, 2.029);
    node_tooth_upper1_20.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper1_20.userData.sculptComponent = {"id": "tooth_upper1", "name": "tooth_upper1", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.15, 2.029], "localEnd": [-0.401, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.401, -0.15, 2.029], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper1_20.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper1_20);
  nodes["tooth_upper1"] = node_tooth_upper1_20;
  const mesh_tooth_upper1_20Geometry = endpoint_tooth_upper1_20
    ? new THREE.CylinderGeometry(endpoint_tooth_upper1_20.endRadius, endpoint_tooth_upper1_20.baseRadius, endpoint_tooth_upper1_20.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper1_20) {
    mesh_tooth_upper1_20Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper1_20 = new THREE.Mesh(
    mesh_tooth_upper1_20Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper1_20.name = "tooth_upper1";
  if (endpoint_tooth_upper1_20) {
    mesh_tooth_upper1_20.position.copy(endpoint_tooth_upper1_20.midpoint);
    mesh_tooth_upper1_20.quaternion.copy(endpoint_tooth_upper1_20.quaternion);
  }
  mesh_tooth_upper1_20.castShadow = options.castShadow ?? true;
  mesh_tooth_upper1_20.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper1_20.userData.sculptComponent = {"id": "tooth_upper1", "name": "tooth_upper1", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.15, 2.029], "localEnd": [-0.401, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.401, -0.15, 2.029], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper1_20.add(mesh_tooth_upper1_20);
  meshes["tooth_upper1"] = mesh_tooth_upper1_20;
  colliders["tooth_upper1"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper2_21 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.15, 2.3280000000000003], "localEnd": [-0.215, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper2_21 = makeAttachmentEndpoint(attachment_tooth_upper2_21);
  const node_tooth_upper2_21 = new THREE.Group();
  node_tooth_upper2_21.name = "tooth_upper2__pivot";
  node_tooth_upper2_21.scale.set(1, 1, 1);
  if (endpoint_tooth_upper2_21) {
    node_tooth_upper2_21.position.copy(endpoint_tooth_upper2_21.start);
    node_tooth_upper2_21.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper2_21.position.set(-0.215, -0.15, 2.3280000000000003);
    node_tooth_upper2_21.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper2_21.userData.sculptComponent = {"id": "tooth_upper2", "name": "tooth_upper2", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.15, 2.3280000000000003], "localEnd": [-0.215, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.215, -0.15, 2.3280000000000003], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper2_21.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper2_21);
  nodes["tooth_upper2"] = node_tooth_upper2_21;
  const mesh_tooth_upper2_21Geometry = endpoint_tooth_upper2_21
    ? new THREE.CylinderGeometry(endpoint_tooth_upper2_21.endRadius, endpoint_tooth_upper2_21.baseRadius, endpoint_tooth_upper2_21.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper2_21) {
    mesh_tooth_upper2_21Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper2_21 = new THREE.Mesh(
    mesh_tooth_upper2_21Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper2_21.name = "tooth_upper2";
  if (endpoint_tooth_upper2_21) {
    mesh_tooth_upper2_21.position.copy(endpoint_tooth_upper2_21.midpoint);
    mesh_tooth_upper2_21.quaternion.copy(endpoint_tooth_upper2_21.quaternion);
  }
  mesh_tooth_upper2_21.castShadow = options.castShadow ?? true;
  mesh_tooth_upper2_21.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper2_21.userData.sculptComponent = {"id": "tooth_upper2", "name": "tooth_upper2", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.15, 2.3280000000000003], "localEnd": [-0.215, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.215, -0.15, 2.3280000000000003], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper2_21.add(mesh_tooth_upper2_21);
  meshes["tooth_upper2"] = mesh_tooth_upper2_21;
  colliders["tooth_upper2"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper3_22 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.15, 2.544], "localEnd": [0.027, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper3_22 = makeAttachmentEndpoint(attachment_tooth_upper3_22);
  const node_tooth_upper3_22 = new THREE.Group();
  node_tooth_upper3_22.name = "tooth_upper3__pivot";
  node_tooth_upper3_22.scale.set(1, 1, 1);
  if (endpoint_tooth_upper3_22) {
    node_tooth_upper3_22.position.copy(endpoint_tooth_upper3_22.start);
    node_tooth_upper3_22.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper3_22.position.set(0.027, -0.15, 2.544);
    node_tooth_upper3_22.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper3_22.userData.sculptComponent = {"id": "tooth_upper3", "name": "tooth_upper3", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.15, 2.544], "localEnd": [0.027, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.027, -0.15, 2.544], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper3_22.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper3_22);
  nodes["tooth_upper3"] = node_tooth_upper3_22;
  const mesh_tooth_upper3_22Geometry = endpoint_tooth_upper3_22
    ? new THREE.CylinderGeometry(endpoint_tooth_upper3_22.endRadius, endpoint_tooth_upper3_22.baseRadius, endpoint_tooth_upper3_22.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper3_22) {
    mesh_tooth_upper3_22Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper3_22 = new THREE.Mesh(
    mesh_tooth_upper3_22Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper3_22.name = "tooth_upper3";
  if (endpoint_tooth_upper3_22) {
    mesh_tooth_upper3_22.position.copy(endpoint_tooth_upper3_22.midpoint);
    mesh_tooth_upper3_22.quaternion.copy(endpoint_tooth_upper3_22.quaternion);
  }
  mesh_tooth_upper3_22.castShadow = options.castShadow ?? true;
  mesh_tooth_upper3_22.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper3_22.userData.sculptComponent = {"id": "tooth_upper3", "name": "tooth_upper3", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.15, 2.544], "localEnd": [0.027, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.027, -0.15, 2.544], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper3_22.add(mesh_tooth_upper3_22);
  meshes["tooth_upper3"] = mesh_tooth_upper3_22;
  colliders["tooth_upper3"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper4_23 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.15, 2.656], "localEnd": [0.305, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper4_23 = makeAttachmentEndpoint(attachment_tooth_upper4_23);
  const node_tooth_upper4_23 = new THREE.Group();
  node_tooth_upper4_23.name = "tooth_upper4__pivot";
  node_tooth_upper4_23.scale.set(1, 1, 1);
  if (endpoint_tooth_upper4_23) {
    node_tooth_upper4_23.position.copy(endpoint_tooth_upper4_23.start);
    node_tooth_upper4_23.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper4_23.position.set(0.305, -0.15, 2.656);
    node_tooth_upper4_23.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper4_23.userData.sculptComponent = {"id": "tooth_upper4", "name": "tooth_upper4", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.15, 2.656], "localEnd": [0.305, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.305, -0.15, 2.656], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper4_23.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper4_23);
  nodes["tooth_upper4"] = node_tooth_upper4_23;
  const mesh_tooth_upper4_23Geometry = endpoint_tooth_upper4_23
    ? new THREE.CylinderGeometry(endpoint_tooth_upper4_23.endRadius, endpoint_tooth_upper4_23.baseRadius, endpoint_tooth_upper4_23.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper4_23) {
    mesh_tooth_upper4_23Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper4_23 = new THREE.Mesh(
    mesh_tooth_upper4_23Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper4_23.name = "tooth_upper4";
  if (endpoint_tooth_upper4_23) {
    mesh_tooth_upper4_23.position.copy(endpoint_tooth_upper4_23.midpoint);
    mesh_tooth_upper4_23.quaternion.copy(endpoint_tooth_upper4_23.quaternion);
  }
  mesh_tooth_upper4_23.castShadow = options.castShadow ?? true;
  mesh_tooth_upper4_23.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper4_23.userData.sculptComponent = {"id": "tooth_upper4", "name": "tooth_upper4", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.15, 2.656], "localEnd": [0.305, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.305, -0.15, 2.656], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper4_23.add(mesh_tooth_upper4_23);
  meshes["tooth_upper4"] = mesh_tooth_upper4_23;
  colliders["tooth_upper4"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper5_24 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.15, 2.656], "localEnd": [0.595, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper5_24 = makeAttachmentEndpoint(attachment_tooth_upper5_24);
  const node_tooth_upper5_24 = new THREE.Group();
  node_tooth_upper5_24.name = "tooth_upper5__pivot";
  node_tooth_upper5_24.scale.set(1, 1, 1);
  if (endpoint_tooth_upper5_24) {
    node_tooth_upper5_24.position.copy(endpoint_tooth_upper5_24.start);
    node_tooth_upper5_24.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper5_24.position.set(0.595, -0.15, 2.656);
    node_tooth_upper5_24.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper5_24.userData.sculptComponent = {"id": "tooth_upper5", "name": "tooth_upper5", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.15, 2.656], "localEnd": [0.595, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.595, -0.15, 2.656], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper5_24.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper5_24);
  nodes["tooth_upper5"] = node_tooth_upper5_24;
  const mesh_tooth_upper5_24Geometry = endpoint_tooth_upper5_24
    ? new THREE.CylinderGeometry(endpoint_tooth_upper5_24.endRadius, endpoint_tooth_upper5_24.baseRadius, endpoint_tooth_upper5_24.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper5_24) {
    mesh_tooth_upper5_24Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper5_24 = new THREE.Mesh(
    mesh_tooth_upper5_24Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper5_24.name = "tooth_upper5";
  if (endpoint_tooth_upper5_24) {
    mesh_tooth_upper5_24.position.copy(endpoint_tooth_upper5_24.midpoint);
    mesh_tooth_upper5_24.quaternion.copy(endpoint_tooth_upper5_24.quaternion);
  }
  mesh_tooth_upper5_24.castShadow = options.castShadow ?? true;
  mesh_tooth_upper5_24.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper5_24.userData.sculptComponent = {"id": "tooth_upper5", "name": "tooth_upper5", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.15, 2.656], "localEnd": [0.595, -0.15, 2.656], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.595, -0.15, 2.656], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper5_24.add(mesh_tooth_upper5_24);
  meshes["tooth_upper5"] = mesh_tooth_upper5_24;
  colliders["tooth_upper5"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper6_25 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.15, 2.544], "localEnd": [0.873, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper6_25 = makeAttachmentEndpoint(attachment_tooth_upper6_25);
  const node_tooth_upper6_25 = new THREE.Group();
  node_tooth_upper6_25.name = "tooth_upper6__pivot";
  node_tooth_upper6_25.scale.set(1, 1, 1);
  if (endpoint_tooth_upper6_25) {
    node_tooth_upper6_25.position.copy(endpoint_tooth_upper6_25.start);
    node_tooth_upper6_25.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper6_25.position.set(0.873, -0.15, 2.544);
    node_tooth_upper6_25.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper6_25.userData.sculptComponent = {"id": "tooth_upper6", "name": "tooth_upper6", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.15, 2.544], "localEnd": [0.873, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.873, -0.15, 2.544], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper6_25.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper6_25);
  nodes["tooth_upper6"] = node_tooth_upper6_25;
  const mesh_tooth_upper6_25Geometry = endpoint_tooth_upper6_25
    ? new THREE.CylinderGeometry(endpoint_tooth_upper6_25.endRadius, endpoint_tooth_upper6_25.baseRadius, endpoint_tooth_upper6_25.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper6_25) {
    mesh_tooth_upper6_25Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper6_25 = new THREE.Mesh(
    mesh_tooth_upper6_25Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper6_25.name = "tooth_upper6";
  if (endpoint_tooth_upper6_25) {
    mesh_tooth_upper6_25.position.copy(endpoint_tooth_upper6_25.midpoint);
    mesh_tooth_upper6_25.quaternion.copy(endpoint_tooth_upper6_25.quaternion);
  }
  mesh_tooth_upper6_25.castShadow = options.castShadow ?? true;
  mesh_tooth_upper6_25.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper6_25.userData.sculptComponent = {"id": "tooth_upper6", "name": "tooth_upper6", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.15, 2.544], "localEnd": [0.873, -0.15, 2.544], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.873, -0.15, 2.544], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper6_25.add(mesh_tooth_upper6_25);
  meshes["tooth_upper6"] = mesh_tooth_upper6_25;
  colliders["tooth_upper6"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper7_26 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.15, 2.3280000000000003], "localEnd": [1.115, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper7_26 = makeAttachmentEndpoint(attachment_tooth_upper7_26);
  const node_tooth_upper7_26 = new THREE.Group();
  node_tooth_upper7_26.name = "tooth_upper7__pivot";
  node_tooth_upper7_26.scale.set(1, 1, 1);
  if (endpoint_tooth_upper7_26) {
    node_tooth_upper7_26.position.copy(endpoint_tooth_upper7_26.start);
    node_tooth_upper7_26.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper7_26.position.set(1.115, -0.15, 2.3280000000000003);
    node_tooth_upper7_26.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper7_26.userData.sculptComponent = {"id": "tooth_upper7", "name": "tooth_upper7", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.15, 2.3280000000000003], "localEnd": [1.115, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.115, -0.15, 2.3280000000000003], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper7_26.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper7_26);
  nodes["tooth_upper7"] = node_tooth_upper7_26;
  const mesh_tooth_upper7_26Geometry = endpoint_tooth_upper7_26
    ? new THREE.CylinderGeometry(endpoint_tooth_upper7_26.endRadius, endpoint_tooth_upper7_26.baseRadius, endpoint_tooth_upper7_26.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper7_26) {
    mesh_tooth_upper7_26Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper7_26 = new THREE.Mesh(
    mesh_tooth_upper7_26Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper7_26.name = "tooth_upper7";
  if (endpoint_tooth_upper7_26) {
    mesh_tooth_upper7_26.position.copy(endpoint_tooth_upper7_26.midpoint);
    mesh_tooth_upper7_26.quaternion.copy(endpoint_tooth_upper7_26.quaternion);
  }
  mesh_tooth_upper7_26.castShadow = options.castShadow ?? true;
  mesh_tooth_upper7_26.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper7_26.userData.sculptComponent = {"id": "tooth_upper7", "name": "tooth_upper7", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.15, 2.3280000000000003], "localEnd": [1.115, -0.15, 2.3280000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.115, -0.15, 2.3280000000000003], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper7_26.add(mesh_tooth_upper7_26);
  meshes["tooth_upper7"] = mesh_tooth_upper7_26;
  colliders["tooth_upper7"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper8_27 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.15, 2.029], "localEnd": [1.301, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper8_27 = makeAttachmentEndpoint(attachment_tooth_upper8_27);
  const node_tooth_upper8_27 = new THREE.Group();
  node_tooth_upper8_27.name = "tooth_upper8__pivot";
  node_tooth_upper8_27.scale.set(1, 1, 1);
  if (endpoint_tooth_upper8_27) {
    node_tooth_upper8_27.position.copy(endpoint_tooth_upper8_27.start);
    node_tooth_upper8_27.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper8_27.position.set(1.301, -0.15, 2.029);
    node_tooth_upper8_27.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper8_27.userData.sculptComponent = {"id": "tooth_upper8", "name": "tooth_upper8", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.15, 2.029], "localEnd": [1.301, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.301, -0.15, 2.029], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper8_27.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper8_27);
  nodes["tooth_upper8"] = node_tooth_upper8_27;
  const mesh_tooth_upper8_27Geometry = endpoint_tooth_upper8_27
    ? new THREE.CylinderGeometry(endpoint_tooth_upper8_27.endRadius, endpoint_tooth_upper8_27.baseRadius, endpoint_tooth_upper8_27.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper8_27) {
    mesh_tooth_upper8_27Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper8_27 = new THREE.Mesh(
    mesh_tooth_upper8_27Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper8_27.name = "tooth_upper8";
  if (endpoint_tooth_upper8_27) {
    mesh_tooth_upper8_27.position.copy(endpoint_tooth_upper8_27.midpoint);
    mesh_tooth_upper8_27.quaternion.copy(endpoint_tooth_upper8_27.quaternion);
  }
  mesh_tooth_upper8_27.castShadow = options.castShadow ?? true;
  mesh_tooth_upper8_27.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper8_27.userData.sculptComponent = {"id": "tooth_upper8", "name": "tooth_upper8", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.15, 2.029], "localEnd": [1.301, -0.15, 2.029], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.301, -0.15, 2.029], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper8_27.add(mesh_tooth_upper8_27);
  meshes["tooth_upper8"] = mesh_tooth_upper8_27;
  colliders["tooth_upper8"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_upper9_28 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.15, 1.669], "localEnd": [1.416, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_upper9_28 = makeAttachmentEndpoint(attachment_tooth_upper9_28);
  const node_tooth_upper9_28 = new THREE.Group();
  node_tooth_upper9_28.name = "tooth_upper9__pivot";
  node_tooth_upper9_28.scale.set(1, 1, 1);
  if (endpoint_tooth_upper9_28) {
    node_tooth_upper9_28.position.copy(endpoint_tooth_upper9_28.start);
    node_tooth_upper9_28.rotation.set(3.141592653589793, 0.0, 0.0);
  } else {
    node_tooth_upper9_28.position.set(1.416, -0.15, 1.669);
    node_tooth_upper9_28.rotation.set(3.141592653589793, 0.0, 0.0);
  }
  node_tooth_upper9_28.userData.sculptComponent = {"id": "tooth_upper9", "name": "tooth_upper9", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.15, 1.669], "localEnd": [1.416, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.416, -0.15, 1.669], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper9_28.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_upper9_28);
  nodes["tooth_upper9"] = node_tooth_upper9_28;
  const mesh_tooth_upper9_28Geometry = endpoint_tooth_upper9_28
    ? new THREE.CylinderGeometry(endpoint_tooth_upper9_28.endRadius, endpoint_tooth_upper9_28.baseRadius, endpoint_tooth_upper9_28.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_upper9_28) {
    mesh_tooth_upper9_28Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_upper9_28 = new THREE.Mesh(
    mesh_tooth_upper9_28Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_upper9_28.name = "tooth_upper9";
  if (endpoint_tooth_upper9_28) {
    mesh_tooth_upper9_28.position.copy(endpoint_tooth_upper9_28.midpoint);
    mesh_tooth_upper9_28.quaternion.copy(endpoint_tooth_upper9_28.quaternion);
  }
  mesh_tooth_upper9_28.castShadow = options.castShadow ?? true;
  mesh_tooth_upper9_28.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_upper9_28.userData.sculptComponent = {"id": "tooth_upper9", "name": "tooth_upper9", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth upperL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth upperL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.15, 1.669], "localEnd": [1.416, -0.15, 1.669], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.416, -0.15, 1.669], "rotation": [3.141592653589793, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "upper-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_upper9_28.add(mesh_tooth_upper9_28);
  meshes["tooth_upper9"] = mesh_tooth_upper9_28;
  colliders["tooth_upper9"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower0_29 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.65, 1.6440000000000001], "localEnd": [-0.516, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower0_29 = makeAttachmentEndpoint(attachment_tooth_lower0_29);
  const node_tooth_lower0_29 = new THREE.Group();
  node_tooth_lower0_29.name = "tooth_lower0__pivot";
  node_tooth_lower0_29.scale.set(1, 1, 1);
  if (endpoint_tooth_lower0_29) {
    node_tooth_lower0_29.position.copy(endpoint_tooth_lower0_29.start);
    node_tooth_lower0_29.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower0_29.position.set(-0.516, -0.65, 1.6440000000000001);
    node_tooth_lower0_29.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower0_29.userData.sculptComponent = {"id": "tooth_lower0", "name": "tooth_lower0", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.65, 1.6440000000000001], "localEnd": [-0.516, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.516, -0.65, 1.6440000000000001], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower0_29.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower0_29);
  nodes["tooth_lower0"] = node_tooth_lower0_29;
  const mesh_tooth_lower0_29Geometry = endpoint_tooth_lower0_29
    ? new THREE.CylinderGeometry(endpoint_tooth_lower0_29.endRadius, endpoint_tooth_lower0_29.baseRadius, endpoint_tooth_lower0_29.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower0_29) {
    mesh_tooth_lower0_29Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower0_29 = new THREE.Mesh(
    mesh_tooth_lower0_29Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower0_29.name = "tooth_lower0";
  if (endpoint_tooth_lower0_29) {
    mesh_tooth_lower0_29.position.copy(endpoint_tooth_lower0_29.midpoint);
    mesh_tooth_lower0_29.quaternion.copy(endpoint_tooth_lower0_29.quaternion);
  }
  mesh_tooth_lower0_29.castShadow = options.castShadow ?? true;
  mesh_tooth_lower0_29.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower0_29.userData.sculptComponent = {"id": "tooth_lower0", "name": "tooth_lower0", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.516, -0.65, 1.6440000000000001], "localEnd": [-0.516, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.516, -0.65, 1.6440000000000001], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower0_29.add(mesh_tooth_lower0_29);
  meshes["tooth_lower0"] = mesh_tooth_lower0_29;
  colliders["tooth_lower0"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower1_30 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.65, 1.976], "localEnd": [-0.401, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower1_30 = makeAttachmentEndpoint(attachment_tooth_lower1_30);
  const node_tooth_lower1_30 = new THREE.Group();
  node_tooth_lower1_30.name = "tooth_lower1__pivot";
  node_tooth_lower1_30.scale.set(1, 1, 1);
  if (endpoint_tooth_lower1_30) {
    node_tooth_lower1_30.position.copy(endpoint_tooth_lower1_30.start);
    node_tooth_lower1_30.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower1_30.position.set(-0.401, -0.65, 1.976);
    node_tooth_lower1_30.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower1_30.userData.sculptComponent = {"id": "tooth_lower1", "name": "tooth_lower1", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.65, 1.976], "localEnd": [-0.401, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.401, -0.65, 1.976], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower1_30.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower1_30);
  nodes["tooth_lower1"] = node_tooth_lower1_30;
  const mesh_tooth_lower1_30Geometry = endpoint_tooth_lower1_30
    ? new THREE.CylinderGeometry(endpoint_tooth_lower1_30.endRadius, endpoint_tooth_lower1_30.baseRadius, endpoint_tooth_lower1_30.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower1_30) {
    mesh_tooth_lower1_30Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower1_30 = new THREE.Mesh(
    mesh_tooth_lower1_30Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower1_30.name = "tooth_lower1";
  if (endpoint_tooth_lower1_30) {
    mesh_tooth_lower1_30.position.copy(endpoint_tooth_lower1_30.midpoint);
    mesh_tooth_lower1_30.quaternion.copy(endpoint_tooth_lower1_30.quaternion);
  }
  mesh_tooth_lower1_30.castShadow = options.castShadow ?? true;
  mesh_tooth_lower1_30.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower1_30.userData.sculptComponent = {"id": "tooth_lower1", "name": "tooth_lower1", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.401, -0.65, 1.976], "localEnd": [-0.401, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.401, -0.65, 1.976], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower1_30.add(mesh_tooth_lower1_30);
  meshes["tooth_lower1"] = mesh_tooth_lower1_30;
  colliders["tooth_lower1"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower2_31 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.65, 2.254], "localEnd": [-0.215, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower2_31 = makeAttachmentEndpoint(attachment_tooth_lower2_31);
  const node_tooth_lower2_31 = new THREE.Group();
  node_tooth_lower2_31.name = "tooth_lower2__pivot";
  node_tooth_lower2_31.scale.set(1, 1, 1);
  if (endpoint_tooth_lower2_31) {
    node_tooth_lower2_31.position.copy(endpoint_tooth_lower2_31.start);
    node_tooth_lower2_31.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower2_31.position.set(-0.215, -0.65, 2.254);
    node_tooth_lower2_31.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower2_31.userData.sculptComponent = {"id": "tooth_lower2", "name": "tooth_lower2", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.65, 2.254], "localEnd": [-0.215, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.215, -0.65, 2.254], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower2_31.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower2_31);
  nodes["tooth_lower2"] = node_tooth_lower2_31;
  const mesh_tooth_lower2_31Geometry = endpoint_tooth_lower2_31
    ? new THREE.CylinderGeometry(endpoint_tooth_lower2_31.endRadius, endpoint_tooth_lower2_31.baseRadius, endpoint_tooth_lower2_31.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower2_31) {
    mesh_tooth_lower2_31Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower2_31 = new THREE.Mesh(
    mesh_tooth_lower2_31Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower2_31.name = "tooth_lower2";
  if (endpoint_tooth_lower2_31) {
    mesh_tooth_lower2_31.position.copy(endpoint_tooth_lower2_31.midpoint);
    mesh_tooth_lower2_31.quaternion.copy(endpoint_tooth_lower2_31.quaternion);
  }
  mesh_tooth_lower2_31.castShadow = options.castShadow ?? true;
  mesh_tooth_lower2_31.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower2_31.userData.sculptComponent = {"id": "tooth_lower2", "name": "tooth_lower2", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [-0.215, -0.65, 2.254], "localEnd": [-0.215, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [-0.215, -0.65, 2.254], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower2_31.add(mesh_tooth_lower2_31);
  meshes["tooth_lower2"] = mesh_tooth_lower2_31;
  colliders["tooth_lower2"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower3_32 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.65, 2.4530000000000003], "localEnd": [0.027, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower3_32 = makeAttachmentEndpoint(attachment_tooth_lower3_32);
  const node_tooth_lower3_32 = new THREE.Group();
  node_tooth_lower3_32.name = "tooth_lower3__pivot";
  node_tooth_lower3_32.scale.set(1, 1, 1);
  if (endpoint_tooth_lower3_32) {
    node_tooth_lower3_32.position.copy(endpoint_tooth_lower3_32.start);
    node_tooth_lower3_32.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower3_32.position.set(0.027, -0.65, 2.4530000000000003);
    node_tooth_lower3_32.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower3_32.userData.sculptComponent = {"id": "tooth_lower3", "name": "tooth_lower3", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.65, 2.4530000000000003], "localEnd": [0.027, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.027, -0.65, 2.4530000000000003], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower3_32.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower3_32);
  nodes["tooth_lower3"] = node_tooth_lower3_32;
  const mesh_tooth_lower3_32Geometry = endpoint_tooth_lower3_32
    ? new THREE.CylinderGeometry(endpoint_tooth_lower3_32.endRadius, endpoint_tooth_lower3_32.baseRadius, endpoint_tooth_lower3_32.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower3_32) {
    mesh_tooth_lower3_32Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower3_32 = new THREE.Mesh(
    mesh_tooth_lower3_32Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower3_32.name = "tooth_lower3";
  if (endpoint_tooth_lower3_32) {
    mesh_tooth_lower3_32.position.copy(endpoint_tooth_lower3_32.midpoint);
    mesh_tooth_lower3_32.quaternion.copy(endpoint_tooth_lower3_32.quaternion);
  }
  mesh_tooth_lower3_32.castShadow = options.castShadow ?? true;
  mesh_tooth_lower3_32.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower3_32.userData.sculptComponent = {"id": "tooth_lower3", "name": "tooth_lower3", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.027, -0.65, 2.4530000000000003], "localEnd": [0.027, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.027, -0.65, 2.4530000000000003], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower3_32.add(mesh_tooth_lower3_32);
  meshes["tooth_lower3"] = mesh_tooth_lower3_32;
  colliders["tooth_lower3"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower4_33 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.65, 2.557], "localEnd": [0.305, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower4_33 = makeAttachmentEndpoint(attachment_tooth_lower4_33);
  const node_tooth_lower4_33 = new THREE.Group();
  node_tooth_lower4_33.name = "tooth_lower4__pivot";
  node_tooth_lower4_33.scale.set(1, 1, 1);
  if (endpoint_tooth_lower4_33) {
    node_tooth_lower4_33.position.copy(endpoint_tooth_lower4_33.start);
    node_tooth_lower4_33.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower4_33.position.set(0.305, -0.65, 2.557);
    node_tooth_lower4_33.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower4_33.userData.sculptComponent = {"id": "tooth_lower4", "name": "tooth_lower4", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.65, 2.557], "localEnd": [0.305, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.305, -0.65, 2.557], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower4_33.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower4_33);
  nodes["tooth_lower4"] = node_tooth_lower4_33;
  const mesh_tooth_lower4_33Geometry = endpoint_tooth_lower4_33
    ? new THREE.CylinderGeometry(endpoint_tooth_lower4_33.endRadius, endpoint_tooth_lower4_33.baseRadius, endpoint_tooth_lower4_33.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower4_33) {
    mesh_tooth_lower4_33Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower4_33 = new THREE.Mesh(
    mesh_tooth_lower4_33Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower4_33.name = "tooth_lower4";
  if (endpoint_tooth_lower4_33) {
    mesh_tooth_lower4_33.position.copy(endpoint_tooth_lower4_33.midpoint);
    mesh_tooth_lower4_33.quaternion.copy(endpoint_tooth_lower4_33.quaternion);
  }
  mesh_tooth_lower4_33.castShadow = options.castShadow ?? true;
  mesh_tooth_lower4_33.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower4_33.userData.sculptComponent = {"id": "tooth_lower4", "name": "tooth_lower4", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.305, -0.65, 2.557], "localEnd": [0.305, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.305, -0.65, 2.557], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower4_33.add(mesh_tooth_lower4_33);
  meshes["tooth_lower4"] = mesh_tooth_lower4_33;
  colliders["tooth_lower4"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower5_34 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.65, 2.557], "localEnd": [0.595, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower5_34 = makeAttachmentEndpoint(attachment_tooth_lower5_34);
  const node_tooth_lower5_34 = new THREE.Group();
  node_tooth_lower5_34.name = "tooth_lower5__pivot";
  node_tooth_lower5_34.scale.set(1, 1, 1);
  if (endpoint_tooth_lower5_34) {
    node_tooth_lower5_34.position.copy(endpoint_tooth_lower5_34.start);
    node_tooth_lower5_34.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower5_34.position.set(0.595, -0.65, 2.557);
    node_tooth_lower5_34.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower5_34.userData.sculptComponent = {"id": "tooth_lower5", "name": "tooth_lower5", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.65, 2.557], "localEnd": [0.595, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.595, -0.65, 2.557], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower5_34.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower5_34);
  nodes["tooth_lower5"] = node_tooth_lower5_34;
  const mesh_tooth_lower5_34Geometry = endpoint_tooth_lower5_34
    ? new THREE.CylinderGeometry(endpoint_tooth_lower5_34.endRadius, endpoint_tooth_lower5_34.baseRadius, endpoint_tooth_lower5_34.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower5_34) {
    mesh_tooth_lower5_34Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower5_34 = new THREE.Mesh(
    mesh_tooth_lower5_34Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower5_34.name = "tooth_lower5";
  if (endpoint_tooth_lower5_34) {
    mesh_tooth_lower5_34.position.copy(endpoint_tooth_lower5_34.midpoint);
    mesh_tooth_lower5_34.quaternion.copy(endpoint_tooth_lower5_34.quaternion);
  }
  mesh_tooth_lower5_34.castShadow = options.castShadow ?? true;
  mesh_tooth_lower5_34.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower5_34.userData.sculptComponent = {"id": "tooth_lower5", "name": "tooth_lower5", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.595, -0.65, 2.557], "localEnd": [0.595, -0.65, 2.557], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.595, -0.65, 2.557], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower5_34.add(mesh_tooth_lower5_34);
  meshes["tooth_lower5"] = mesh_tooth_lower5_34;
  colliders["tooth_lower5"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower6_35 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.65, 2.4530000000000003], "localEnd": [0.873, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower6_35 = makeAttachmentEndpoint(attachment_tooth_lower6_35);
  const node_tooth_lower6_35 = new THREE.Group();
  node_tooth_lower6_35.name = "tooth_lower6__pivot";
  node_tooth_lower6_35.scale.set(1, 1, 1);
  if (endpoint_tooth_lower6_35) {
    node_tooth_lower6_35.position.copy(endpoint_tooth_lower6_35.start);
    node_tooth_lower6_35.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower6_35.position.set(0.873, -0.65, 2.4530000000000003);
    node_tooth_lower6_35.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower6_35.userData.sculptComponent = {"id": "tooth_lower6", "name": "tooth_lower6", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.65, 2.4530000000000003], "localEnd": [0.873, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.873, -0.65, 2.4530000000000003], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower6_35.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower6_35);
  nodes["tooth_lower6"] = node_tooth_lower6_35;
  const mesh_tooth_lower6_35Geometry = endpoint_tooth_lower6_35
    ? new THREE.CylinderGeometry(endpoint_tooth_lower6_35.endRadius, endpoint_tooth_lower6_35.baseRadius, endpoint_tooth_lower6_35.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower6_35) {
    mesh_tooth_lower6_35Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower6_35 = new THREE.Mesh(
    mesh_tooth_lower6_35Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower6_35.name = "tooth_lower6";
  if (endpoint_tooth_lower6_35) {
    mesh_tooth_lower6_35.position.copy(endpoint_tooth_lower6_35.midpoint);
    mesh_tooth_lower6_35.quaternion.copy(endpoint_tooth_lower6_35.quaternion);
  }
  mesh_tooth_lower6_35.castShadow = options.castShadow ?? true;
  mesh_tooth_lower6_35.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower6_35.userData.sculptComponent = {"id": "tooth_lower6", "name": "tooth_lower6", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [0.873, -0.65, 2.4530000000000003], "localEnd": [0.873, -0.65, 2.4530000000000003], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [0.873, -0.65, 2.4530000000000003], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower6_35.add(mesh_tooth_lower6_35);
  meshes["tooth_lower6"] = mesh_tooth_lower6_35;
  colliders["tooth_lower6"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower7_36 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.65, 2.254], "localEnd": [1.115, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower7_36 = makeAttachmentEndpoint(attachment_tooth_lower7_36);
  const node_tooth_lower7_36 = new THREE.Group();
  node_tooth_lower7_36.name = "tooth_lower7__pivot";
  node_tooth_lower7_36.scale.set(1, 1, 1);
  if (endpoint_tooth_lower7_36) {
    node_tooth_lower7_36.position.copy(endpoint_tooth_lower7_36.start);
    node_tooth_lower7_36.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower7_36.position.set(1.115, -0.65, 2.254);
    node_tooth_lower7_36.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower7_36.userData.sculptComponent = {"id": "tooth_lower7", "name": "tooth_lower7", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.65, 2.254], "localEnd": [1.115, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.115, -0.65, 2.254], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower7_36.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower7_36);
  nodes["tooth_lower7"] = node_tooth_lower7_36;
  const mesh_tooth_lower7_36Geometry = endpoint_tooth_lower7_36
    ? new THREE.CylinderGeometry(endpoint_tooth_lower7_36.endRadius, endpoint_tooth_lower7_36.baseRadius, endpoint_tooth_lower7_36.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower7_36) {
    mesh_tooth_lower7_36Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower7_36 = new THREE.Mesh(
    mesh_tooth_lower7_36Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower7_36.name = "tooth_lower7";
  if (endpoint_tooth_lower7_36) {
    mesh_tooth_lower7_36.position.copy(endpoint_tooth_lower7_36.midpoint);
    mesh_tooth_lower7_36.quaternion.copy(endpoint_tooth_lower7_36.quaternion);
  }
  mesh_tooth_lower7_36.castShadow = options.castShadow ?? true;
  mesh_tooth_lower7_36.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower7_36.userData.sculptComponent = {"id": "tooth_lower7", "name": "tooth_lower7", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.115, -0.65, 2.254], "localEnd": [1.115, -0.65, 2.254], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.115, -0.65, 2.254], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower7_36.add(mesh_tooth_lower7_36);
  meshes["tooth_lower7"] = mesh_tooth_lower7_36;
  colliders["tooth_lower7"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower8_37 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.65, 1.976], "localEnd": [1.301, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower8_37 = makeAttachmentEndpoint(attachment_tooth_lower8_37);
  const node_tooth_lower8_37 = new THREE.Group();
  node_tooth_lower8_37.name = "tooth_lower8__pivot";
  node_tooth_lower8_37.scale.set(1, 1, 1);
  if (endpoint_tooth_lower8_37) {
    node_tooth_lower8_37.position.copy(endpoint_tooth_lower8_37.start);
    node_tooth_lower8_37.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower8_37.position.set(1.301, -0.65, 1.976);
    node_tooth_lower8_37.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower8_37.userData.sculptComponent = {"id": "tooth_lower8", "name": "tooth_lower8", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.65, 1.976], "localEnd": [1.301, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.301, -0.65, 1.976], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower8_37.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower8_37);
  nodes["tooth_lower8"] = node_tooth_lower8_37;
  const mesh_tooth_lower8_37Geometry = endpoint_tooth_lower8_37
    ? new THREE.CylinderGeometry(endpoint_tooth_lower8_37.endRadius, endpoint_tooth_lower8_37.baseRadius, endpoint_tooth_lower8_37.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower8_37) {
    mesh_tooth_lower8_37Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower8_37 = new THREE.Mesh(
    mesh_tooth_lower8_37Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower8_37.name = "tooth_lower8";
  if (endpoint_tooth_lower8_37) {
    mesh_tooth_lower8_37.position.copy(endpoint_tooth_lower8_37.midpoint);
    mesh_tooth_lower8_37.quaternion.copy(endpoint_tooth_lower8_37.quaternion);
  }
  mesh_tooth_lower8_37.castShadow = options.castShadow ?? true;
  mesh_tooth_lower8_37.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower8_37.userData.sculptComponent = {"id": "tooth_lower8", "name": "tooth_lower8", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.301, -0.65, 1.976], "localEnd": [1.301, -0.65, 1.976], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.301, -0.65, 1.976], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower8_37.add(mesh_tooth_lower8_37);
  meshes["tooth_lower8"] = mesh_tooth_lower8_37;
  colliders["tooth_lower8"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  const attachment_tooth_lower9_38 = {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.65, 1.6440000000000001], "localEnd": [1.416, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]};
  const endpoint_tooth_lower9_38 = makeAttachmentEndpoint(attachment_tooth_lower9_38);
  const node_tooth_lower9_38 = new THREE.Group();
  node_tooth_lower9_38.name = "tooth_lower9__pivot";
  node_tooth_lower9_38.scale.set(1, 1, 1);
  if (endpoint_tooth_lower9_38) {
    node_tooth_lower9_38.position.copy(endpoint_tooth_lower9_38.start);
    node_tooth_lower9_38.rotation.set(0.0, 0.0, 0.0);
  } else {
    node_tooth_lower9_38.position.set(1.416, -0.65, 1.6440000000000001);
    node_tooth_lower9_38.rotation.set(0.0, 0.0, 0.0);
  }
  node_tooth_lower9_38.userData.sculptComponent = {"id": "tooth_lower9", "name": "tooth_lower9", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.65, 1.6440000000000001], "localEnd": [1.416, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.416, -0.65, 1.6440000000000001], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower9_38.userData.actionProfile = {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}};
  (nodes["root"] ?? root).add(node_tooth_lower9_38);
  nodes["tooth_lower9"] = node_tooth_lower9_38;
  const mesh_tooth_lower9_38Geometry = endpoint_tooth_lower9_38
    ? new THREE.CylinderGeometry(endpoint_tooth_lower9_38.endRadius, endpoint_tooth_lower9_38.baseRadius, endpoint_tooth_lower9_38.length, 32, 12)
    : new THREE.ConeGeometry(0.5, 1, 48, 1);
  if (!endpoint_tooth_lower9_38) {
    mesh_tooth_lower9_38Geometry.scale(0.26, 0.55, 0.26);
  }
  const mesh_tooth_lower9_38 = new THREE.Mesh(
    mesh_tooth_lower9_38Geometry,
    materialMap["teethWhite"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 })
  );
  mesh_tooth_lower9_38.name = "tooth_lower9";
  if (endpoint_tooth_lower9_38) {
    mesh_tooth_lower9_38.position.copy(endpoint_tooth_lower9_38.midpoint);
    mesh_tooth_lower9_38.quaternion.copy(endpoint_tooth_lower9_38.quaternion);
  }
  mesh_tooth_lower9_38.castShadow = options.castShadow ?? true;
  mesh_tooth_lower9_38.receiveShadow = options.receiveShadow ?? true;
  mesh_tooth_lower9_38.userData.sculptComponent = {"id": "tooth_lower9", "name": "tooth_lower9", "level": "micro", "role": "tooth", "importance": 0.6, "confidence": 0.75, "primitive": "cone", "topologyClass": "assembled-solid", "topologyRationale": "Tooth lowerL (template): cone approximating a smooth molded form.", "geometryDescriptor": {"topologyIntent": "Tooth lowerL (template) smooth form", "edgeTreatment": {"type": "rounded", "bevelRadius": 0.006, "segments": 2}, "deformationStack": [], "uvStrategy": "generated procedural coordinates", "normalStrategy": "vertex normals from generated geometry"}, "parent": "root", "attachment": {"parentId": "root", "parentSocket": "root-socket", "localStart": [1.416, -0.65, 1.6440000000000001], "localEnd": [1.416, -0.65, 1.6440000000000001], "contactType": "fused", "embedDepth": 0.08, "gapTolerance": 0.02, "evidenceRefs": ["full-object"]}, "dimensions": {"width": 0.26, "height": 0.55, "depth": 0.26, "units": "relative", "confidence": 0.75}, "transform": {"position": [1.416, -0.65, 1.6440000000000001], "rotation": [0, 0, 0], "scale": [0.26, 0.55, 0.26]}, "material": "teethWhite", "materialLayers": ["teethWhite"], "colorMaterialRecipe": {"dominantAlbedo": "rgba(240, 239, 232, 1.0)", "secondaryAlbedo": "rgba(216, 214, 200, 1.0)", "materialClass": "plastic", "materialClassConfidence": 0.6, "evidence": ["full-object"], "samplingNotes": "Sampled from reference lit/shade pixels."}, "actionProfile": {"animationRole": "static", "pivot": {"mode": "explicit", "localPosition": [0, 0, 0], "axis": [0, 1, 0], "confidence": 0.6}, "transformChannels": {"translate": true, "rotate": true, "scale": false, "bend": false, "twist": false, "detach": false, "visibility": true, "materialState": false}, "sockets": [], "collider": {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."}, "constraints": [], "destruction": {"breakable": false, "breakImpulse": 0.0, "fractureGroup": "", "debrisMaterial": "", "seamRefs": [], "detachableFragments": []}}, "localFeatures": [{"id": "lower-teeth", "description": "conical tooth row", "confidence": 0.7, "level": "micro", "evidence": ["full-object"]}], "evidenceRefs": ["full-object"]};
  node_tooth_lower9_38.add(mesh_tooth_lower9_38);
  meshes["tooth_lower9"] = mesh_tooth_lower9_38;
  colliders["tooth_lower9"] = {"type": "box", "offset": [0, 0, 0], "scale": [1, 1, 1], "isTrigger": false, "notes": "Coarse proxy; refine after first browser render."};

  // repetition system: upperLArr (InstancedMesh, radial, count=7, level=meso)
  {
    const parent = nodes["root"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 7);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 7; i++) {
      const ang = ((0.0) + (i * 360) / 7) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "upperLArr";
    parent.add(cluster);
  }

  // repetition system: upperRArr (InstancedMesh, radial, count=7, level=meso)
  {
    const parent = nodes["root"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 7);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 7; i++) {
      const ang = ((0.0) + (i * 360) / 7) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "upperRArr";
    parent.add(cluster);
  }

  // repetition system: lowerLArr (InstancedMesh, radial, count=8, level=meso)
  {
    const parent = nodes["root"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 8);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 8; i++) {
      const ang = ((0.0) + (i * 360) / 8) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "lowerLArr";
    parent.add(cluster);
  }

  // repetition system: lowerRArr (InstancedMesh, radial, count=8, level=meso)
  {
    const parent = nodes["root"] ?? root;
    const geo = new THREE.BoxGeometry(1, 1, 1, 12, 12, 12);
    const mat = materialMap["olive"] ?? new THREE.MeshStandardMaterial({ color: 0x888888 });
    // Contract (PLAN_1.5 WS-E): instanceScale is ABSOLUTE, in the parent pivot's
    // local units -- it is never multiplied by the parent component's own declared
    // dimensional scale. This falls out of the same fix as componentTree: the pivot
    // Group this cluster is parented to always carries identity scale (dimensions are
    // baked into that component's OWN geometry, not exposed on the Group), so an
    // instanced fastener/tooth/spoke sized [0.05, 0.05, 0.05] renders at exactly that
    // size regardless of how non-uniformly its host component is shaped, and a
    // `radial` ring's placement stays circular instead of being squashed into an
    // ellipse by a non-uniform host.
    const scl = [0.1, 0.1, 0.1];
    const axis = new THREE.Vector3(0.0, 0.0, 1.0).normalize();
    const radius = 0.0;
    const seed = Math.abs(axis.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
    const perp = new THREE.Vector3().crossVectors(axis, seed).normalize();
    // One InstancedMesh = one draw call for all repeated parts (teeth/fasteners/spokes),
    // replacing the former per-instance Mesh clone loop (real-time perf principle).
    const cluster = new THREE.InstancedMesh(geo, mat, 8);
    const _m = new THREE.Matrix4();
    const _p = new THREE.Vector3();
    const _q = new THREE.Quaternion();
    const _s = new THREE.Vector3(scl[0], scl[1], scl[2]);
    for (let i = 0; i < 8; i++) {
      const ang = ((0.0) + (i * 360) / 8) * Math.PI / 180;
      const dir = perp.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, ang));
      _p.copy(radius > 0 ? dir.clone().multiplyScalar(radius * 0.5) : new THREE.Vector3());
      _q.setFromUnitVectors(new THREE.Vector3(1, 0, 0), dir);
      _m.compose(_p, _q, _s);
      cluster.setMatrixAt(i, _m);
    }
    cluster.instanceMatrix.needsUpdate = true;
    cluster.castShadow = options.castShadow ?? true;
    cluster.receiveShadow = options.receiveShadow ?? true;
    cluster.name = "lowerRArr";
    parent.add(cluster);
  }

  root.userData.sculptRuntime = { nodes, meshes, sockets, colliders, destructionGroups } satisfies ProceduralModelRuntime;
  root.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"], "entries": [{"id": "key", "type": "directional", "color": "#fff4e0", "intensity": 2.2, "position": [-3, 5, 4]}, {"id": "fill", "type": "hemisphere", "intensity": 0.7}, {"id": "rim", "type": "directional", "color": "#a0b0ff", "intensity": 0.8, "position": [4, 3, -4]}]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  root.userData.actionReadiness = {
    note: 'Use root.userData.sculptRuntime.nodes for transforms, sockets for attachments, colliders for physics proxies, and destructionGroups for breakable sets.',
  };
  return root;
}

export function createFoxyHeadLookDevLights(
  mode: 'neutral' | 'grazing' | 'reference' = 'neutral',
): THREE.Group {
  const lights = new THREE.Group();
  lights.name = "Foxy Head look-dev lights";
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
  lights.userData.lightingFromPhoto = ["key light: soft upper-left directional, exposure 1.0, ACESFilmic tone mapping", "fill light: ambient hemisphere, cool bounce", "rim light: subtle cool rim from behind-right; background #ece9e0; ground shadow / contact shadow: none (floating head), ambient occlusion in crevices"];
  lights.userData.lookDevTargets = {"qualityPriority": "reference-fidelity", "materialPass": {"albedoPaletteRequired": true, "roughnessVariationRequired": true, "normalOrBumpRequired": true, "localOverridesRequired": true, "minimumTextureResolution": 1024, "preferredTextureResolution": 2048, "independentMapChannels": ["albedo", "roughness", "height", "normal", "ambient-occlusion"], "requiredSurfaceFrequencyBands": ["macro", "meso", "micro"], "geometryReliefRequiredWhenSilhouetteAffected": true, "referencePbrExtraction": {"requiredWhenSourceImagePresent": true, "targetThreshold": 0.7, "stopOnLowConfidence": true, "script": "forge/stage1_intake/extract_pbr_evidence.py", "acceptedLimitation": "single-image extraction is reference-derived inference, not exact photogrammetry"}, "mustAvoid": ["single flat albedo per material", "uniform roughness", "albedo texture reused as roughness/height/normal/AO", "single-frequency random noise", "plastic-looking smooth bark, stone, cloth, foliage, or aged material", "local color/detail described only in prose without material masks", "claiming exact PBR recovery when confidence is below the target threshold"]}, "lightingPass": {"requiredTerms": ["key light", "fill light", "rim or environment light", "exposure", "tone mapping", "background", "contact shadow"], "mustAvoid": ["ambient-only lighting", "flat value range", "missing contact shadow", "reference lighting copied without separating material readability"], "entries": [{"id": "key", "type": "directional", "color": "#fff4e0", "intensity": 2.2, "position": [-3, 5, 4]}, {"id": "fill", "type": "hemisphere", "intensity": 0.7}, {"id": "rim", "type": "directional", "color": "#a0b0ff", "intensity": 0.8, "position": [4, 3, -4]}]}, "screenshotReview": ["Compare albedo palette and local color zones.", "Compare roughness/normal/bump response under light.", "Compare cavity dirt, edge wear, stains, moss, scratches, or other local masks.", "Compare key/fill/rim structure, exposure, tone mapping, background, and contact shadows.", "Capture a neutral-light render to verify material readability without reference lighting.", "Capture a grazing-light close-up to expose flat normals, uniform roughness, tiling, and plastic highlights.", "Capture a reference-matched render from the same camera framing as the source."]};
  return lights;
}

// PBR materials (clearcoat/iridescence/transmission/anisotropy) need an environment
// map to visually behave as intended — call this once per renderer and assign the
// result to scene.environment before rendering. No external HDR asset required.
export function createFoxyHeadEnvironment(renderer: THREE.WebGLRenderer): THREE.Texture {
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
export function frameFoxyHeadCamera(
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
export function createFoxyHeadPresentationComposer(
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

export function configureFoxyHeadRenderer(renderer: THREE.WebGLRenderer): void {
  // Load-bearing for view-dependent finishes (anodized / Doppler): without ACES + sRGB
  // the environment reflection reads flat/washed instead of a believable metal response.
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
}

export function createFoxyHeadInspectControls(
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
