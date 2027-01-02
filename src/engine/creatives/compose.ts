/**
 * Makes the flat picture from its layers. The screen, the live frames and the exported file all come from this one
 * function, so what the user sees while dragging a slider is what they get. Pure typed arrays: no canvas, no sharp.
 */
import { EFFECTS } from './picture';
import type { BlendMode, Effect, FillContent, Layer, Picture } from './picture';

/** sRGB, 4 bytes per pixel, alpha not multiplied in. */
export interface Pixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

/** Keeps finished layers between calls, so changing one slider only works on what it touches. Use one per picture on screen. */
export interface ComposeCache {
  /** Opaque to callers. */
  entries: Map<string, unknown>;
}

export const newComposeCache = (): ComposeCache => ({ entries: new Map() });

export interface ComposeInput {
  picture: Picture;
  /** The size all values in `picture` are measured in. */
  format: { width: number; height: number };
  /** The size to make: the format, or smaller with the same shape. */
  width: number;
  height: number;
  /** The decoded picture of a layer file, at any size. A layer whose file is missing (undefined) is skipped. */
  source(file: string): Pixels | undefined;
  cache?: ComposeCache;
  /** Keeps a picture's grain fixed; a video passes its frame number to move the grain. */
  grainSeed?: number;
}

/* Pacing ----------------------------------------------------------------------------------------------------- */

/** Pixels of work between two yields. */
const CHUNK = 250_000;
let done = 0;

/** True when enough work has piled up that the caller should get a turn. */
function tick(pixels: number): boolean {
  done += pixels;
  if (done < CHUNK) return false;
  done = 0;
  return true;
}

/* Cache ------------------------------------------------------------------------------------------------------ */

interface Entry {
  value: unknown;
  /** The last call that used it. */
  stamp: number;
  /** Whether the last finished call used it, so that cancelled calls cannot push it out. */
  kept: boolean;
}

interface Session {
  entries: Map<string, Entry>;
  stamp: number;
}

const COUNTER = 'calls';

function openSession(cache: ComposeCache): Session {
  const entries = cache.entries as Map<string, Entry>;
  const stamp = ((entries.get(COUNTER)?.value as number | undefined) ?? 0) + 1;
  // What only cancelled calls made is dropped here, or a long drag would pile it up.
  for (const [key, entry] of entries) {
    if (!entry.kept && entry.stamp < stamp - 1) entries.delete(key);
  }
  entries.set(COUNTER, { value: stamp, stamp, kept: true });
  return { entries, stamp };
}

function closeSession(session: Session): void {
  for (const [key, entry] of session.entries) {
    if (key !== COUNTER && entry.stamp !== session.stamp) session.entries.delete(key);
    else entry.kept = true;
  }
}

function recall<T>(session: Session | undefined, key: string): T | undefined {
  const entry = session?.entries.get(key);
  if (!entry) return undefined;
  entry.stamp = session!.stamp;
  return entry.value as T;
}

function remember(session: Session | undefined, key: string, value: unknown): void {
  session?.entries.set(key, { value, stamp: session.stamp, kept: false });
}

const sourceIds = new WeakMap<Uint8ClampedArray, number>();
let lastSourceId = 0;

/** Tells decoded pictures apart, so a file that was drawn again is not taken for the old one. */
function sourceId(data: Uint8ClampedArray): number {
  let id = sourceIds.get(data);
  if (id === undefined) {
    id = ++lastSourceId;
    sourceIds.set(data, id);
  }
  return id;
}

/* Small helpers ---------------------------------------------------------------------------------------------- */

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Buffer extends Rect {
  data: Uint8ClampedArray;
}

const clamp01 = (value: number): number => value < 0 ? 0 : value > 1 ? 1 : value;

const parseColor = (color: string): [number, number, number] => {
  const value = parseInt(color.slice(1), 16);
  return [value >> 16 & 255, value >> 8 & 255, value & 255];
};

function grow(rect: Rect, by: number): Rect {
  return { x: rect.x - by, y: rect.y - by, width: rect.width + 2 * by, height: rect.height + 2 * by };
}

function intersect(first: Rect, second: Rect): Rect {
  const x = Math.max(first.x, second.x);
  const y = Math.max(first.y, second.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(first.x + first.width, second.x + second.width) - x),
    height: Math.max(0, Math.min(first.y + first.height, second.y + second.height) - y),
  };
}

const rectKey = (rect: Rect): string => `${rect.x},${rect.y},${rect.width},${rect.height}`;

/* Source pictures -------------------------------------------------------------------------------------------- */

/** Half the size, averaged by alpha so see-through pixels do not darken the edges. */
function* halve(source: Pixels): Generator<void, Pixels> {
  const width = Math.ceil(source.width / 2);
  const height = Math.ceil(source.height / 2);
  const data = new Uint8ClampedArray(width * height * 4);
  const from = source.data;
  for (let y = 0; y < height; y++) {
    const upper = 2 * y * source.width * 4;
    const lower = Math.min(2 * y + 1, source.height - 1) * source.width * 4;
    for (let x = 0; x < width; x++) {
      const left = 2 * x * 4;
      const right = Math.min(2 * x + 1, source.width - 1) * 4;
      const a = upper + left;
      const b = upper + right;
      const c = lower + left;
      const d = lower + right;
      const alpha = from[a + 3] + from[b + 3] + from[c + 3] + from[d + 3];
      const out = (y * width + x) * 4;
      if (alpha === 0) continue;
      for (let channel = 0; channel < 3; channel++) {
        data[out + channel] = (from[a + channel] * from[a + 3] + from[b + channel] * from[b + 3]
          + from[c + channel] * from[c + 3] + from[d + channel] * from[d + 3]) / alpha;
      }
      data[out + 3] = alpha / 4;
    }
    if (tick(width * 4)) yield;
  }
  return { width, height, data };
}

function* mipLevel(source: Pixels, level: number, session: Session): Generator<void, Pixels> {
  if (level === 0) return source;
  const key = `mip:${sourceId(source.data)}:${level}`;
  const known = recall<Pixels>(session, key);
  if (known) return known;
  const made = yield* halve(yield* mipLevel(source, level - 1, session));
  remember(session, key, made);
  return made;
}

/* Layer content ---------------------------------------------------------------------------------------------- */

/** Where the layer's box lies, in output pixels from the buffer origin. */
interface Box {
  centerX: number;
  centerY: number;
  width: number;
  height: number;
  cos: number;
  sin: number;
  flip: boolean;
}

function boxBounds(box: Box): Rect {
  const reachX = (Math.abs(box.width * box.cos) + Math.abs(box.height * box.sin)) / 2;
  const reachY = (Math.abs(box.width * box.sin) + Math.abs(box.height * box.cos)) / 2;
  const x = Math.floor(box.centerX - reachX);
  const y = Math.floor(box.centerY - reachY);
  return { x, y, width: Math.ceil(box.centerX + reachX) - x, height: Math.ceil(box.centerY + reachY) - y };
}

/** How much of the pixel at (u, v), measured from the box middle, the box covers. */
const coverage = (u: number, v: number, halfWidth: number, halfHeight: number): number =>
  clamp01(halfWidth - Math.abs(u) + 0.5) * clamp01(halfHeight - Math.abs(v) + 0.5);

function* drawFill(content: FillContent, box: Box, rect: Rect): Generator<void, Buffer> {
  const data = new Uint8ClampedArray(rect.width * rect.height * 4);
  const first = parseColor(content.color);
  const second = content.to === undefined ? first : parseColor(content.to);
  const angle = content.angle * Math.PI / 180;
  const alongX = -Math.sin(angle);
  const alongY = Math.cos(angle);
  const length = Math.abs(box.width * alongX) + Math.abs(box.height * alongY);
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  for (let row = 0; row < rect.height; row++) {
    const dy = rect.y + row + 0.5 - box.centerY;
    for (let column = 0; column < rect.width; column++) {
      const dx = rect.x + column + 0.5 - box.centerX;
      const u = dx * box.cos + dy * box.sin;
      const v = dy * box.cos - dx * box.sin;
      const covered = coverage(u, v, halfWidth, halfHeight);
      if (covered === 0) continue;
      const along = clamp01(((box.flip ? -u : u) * alongX + v * alongY) / length + 0.5);
      const out = (row * rect.width + column) * 4;
      data[out] = first[0] + (second[0] - first[0]) * along;
      data[out + 1] = first[1] + (second[1] - first[1]) * along;
      data[out + 2] = first[2] + (second[2] - first[2]) * along;
      data[out + 3] = 255 * covered;
    }
    if (tick(rect.width)) yield;
  }
  return { ...rect, data };
}

/** The part of the (possibly halved) source that is left after cropping, in its pixels. */
interface Region {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Bilinear, weighted by alpha. Enlarging uses the source as it is; shrinking gets an already halved one. */
function* drawImage(source: Pixels, region: Region, box: Box, rect: Rect): Generator<void, Buffer> {
  const data = new Uint8ClampedArray(rect.width * rect.height * 4);
  const from = source.data;
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  const scaleX = region.width / box.width;
  const scaleY = region.height / box.height;
  const leastX = Math.max(0, Math.floor(region.left));
  const leastY = Math.max(0, Math.floor(region.top));
  const mostX = Math.max(leastX, Math.min(source.width, Math.ceil(region.left + region.width)) - 1);
  const mostY = Math.max(leastY, Math.min(source.height, Math.ceil(region.top + region.height)) - 1);
  for (let row = 0; row < rect.height; row++) {
    const dy = rect.y + row + 0.5 - box.centerY;
    for (let column = 0; column < rect.width; column++) {
      const dx = rect.x + column + 0.5 - box.centerX;
      const u = dx * box.cos + dy * box.sin;
      const v = dy * box.cos - dx * box.sin;
      const covered = coverage(u, v, halfWidth, halfHeight);
      if (covered === 0) continue;
      let atX = region.left + ((box.flip ? -u : u) + halfWidth) * scaleX - 0.5;
      let atY = region.top + (v + halfHeight) * scaleY - 0.5;
      atX = atX < leastX ? leastX : atX > mostX ? mostX : atX;
      atY = atY < leastY ? leastY : atY > mostY ? mostY : atY;
      const x = atX | 0;
      const y = atY | 0;
      const partX = atX - x;
      const partY = atY - y;
      const stepX = x < mostX ? 4 : 0;
      const a = (y * source.width + x) * 4;
      const b = a + stepX;
      const c = y < mostY ? a + source.width * 4 : a;
      const d = c + stepX;
      const weightA = (1 - partX) * (1 - partY) * from[a + 3];
      const weightB = partX * (1 - partY) * from[b + 3];
      const weightC = (1 - partX) * partY * from[c + 3];
      const weightD = partX * partY * from[d + 3];
      const alpha = weightA + weightB + weightC + weightD;
      if (alpha === 0) continue;
      const out = (row * rect.width + column) * 4;
      const share = 1 / alpha;
      data[out] = (from[a] * weightA + from[b] * weightB + from[c] * weightC + from[d] * weightD) * share;
      data[out + 1] = (from[a + 1] * weightA + from[b + 1] * weightB + from[c + 1] * weightC + from[d + 1] * weightD) * share;
      data[out + 2] = (from[a + 2] * weightA + from[b + 2] * weightB + from[c + 2] * weightC + from[d + 2] * weightD) * share;
      data[out + 3] = alpha * covered;
    }
    if (tick(rect.width)) yield;
  }
  return { ...rect, data };
}

/* Colour ----------------------------------------------------------------------------------------------------- */

const toLinear = (value: number): number => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
const toSrgb = (value: number): number => value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055;

const LUMA_RED = 0.2126;
const LUMA_GREEN = 0.7152;
const LUMA_BLUE = 0.0722;

/** Brightness, warmth and contrast act on one channel at a time, so a table covers them. */
function toneTable(values: Record<string, number>, warmth: number): Float32Array {
  const table = new Float32Array(256);
  const gain = 2 ** values.exposure * warmth;
  for (let i = 0; i < 256; i++) {
    const lit = gain === 1 ? i : 255 * toSrgb(Math.min(1, toLinear(i / 255) * gain));
    table[i] = (lit - 127.5) * values.contrast + 127.5;
  }
  return table;
}

/** Saturation, then hue rotation (the matrix CSS uses), as one 3x3. */
function colorMatrix(saturation: number, hue: number): Float64Array {
  const keep = saturation;
  const grey = 1 - saturation;
  const saturate = [
    LUMA_RED * grey + keep, LUMA_GREEN * grey, LUMA_BLUE * grey,
    LUMA_RED * grey, LUMA_GREEN * grey + keep, LUMA_BLUE * grey,
    LUMA_RED * grey, LUMA_GREEN * grey, LUMA_BLUE * grey + keep,
  ];
  if (hue === 0) return Float64Array.from(saturate);
  const cos = Math.cos(hue * Math.PI / 180);
  const sin = Math.sin(hue * Math.PI / 180);
  const rotate = [
    0.213 + cos * 0.787 - sin * 0.213, 0.715 - cos * 0.715 - sin * 0.715, 0.072 - cos * 0.072 + sin * 0.928,
    0.213 - cos * 0.213 + sin * 0.143, 0.715 + cos * 0.285 + sin * 0.140, 0.072 - cos * 0.072 - sin * 0.283,
    0.213 - cos * 0.213 - sin * 0.787, 0.715 - cos * 0.715 + sin * 0.715, 0.072 + cos * 0.928 + sin * 0.072,
  ];
  const both = new Float64Array(9);
  for (let i = 0; i < 9; i++) {
    const row = i - i % 3;
    const column = i % 3;
    both[i] = rotate[row] * saturate[column] + rotate[row + 1] * saturate[column + 3] + rotate[row + 2] * saturate[column + 6];
  }
  return both;
}

function* adjustColor(data: Uint8ClampedArray, values: Record<string, number>): Generator<void, void> {
  const reds = toneTable(values, 1 + 0.35 * values.temperature);
  const greens = toneTable(values, 1 + 0.05 * values.temperature);
  const blues = toneTable(values, 1 - 0.35 * values.temperature);
  const m = colorMatrix(values.saturation, values.hue);
  for (let start = 0; start < data.length; start += CHUNK * 4) {
    const end = Math.min(data.length, start + CHUNK * 4);
    for (let i = start; i < end; i += 4) {
      if (data[i + 3] === 0) continue;
      const red = reds[data[i]];
      const green = greens[data[i + 1]];
      const blue = blues[data[i + 2]];
      data[i] = m[0] * red + m[1] * green + m[2] * blue;
      data[i + 1] = m[3] * red + m[4] * green + m[5] * blue;
      data[i + 2] = m[6] * red + m[7] * green + m[8] * blue;
    }
    if (tick((end - start) / 4)) yield;
  }
}

/* Blur ------------------------------------------------------------------------------------------------------- */

function* boxAcross(from: Uint16Array, to: Uint16Array, width: number, height: number, channels: number, radius: number, clampEdges: boolean): Generator<void, void> {
  const share = 1 / (2 * radius + 1);
  const last = width - 1;
  for (let y = 0; y < height; y++) {
    for (let channel = 0; channel < channels; channel++) {
      const start = y * width * channels + channel;
      const before = clampEdges ? from[start] : 0;
      const after = clampEdges ? from[start + last * channels] : 0;
      let sum = 0;
      for (let k = -radius; k <= radius; k++) sum += k < 0 ? before : k > last ? after : from[start + k * channels];
      for (let x = 0; x < width; x++) {
        to[start + x * channels] = sum * share + 0.5;
        const entering = x + radius + 1;
        const leaving = x - radius;
        sum += (entering > last ? after : from[start + entering * channels]) - (leaving < 0 ? before : from[start + leaving * channels]);
      }
    }
    if (tick(width * channels / 4)) yield;
  }
}

/** Keeps one running sum per column and walks row by row, which is far easier on the processor than walking columns. */
function* boxDown(from: Uint16Array, to: Uint16Array, width: number, height: number, channels: number, radius: number, clampEdges: boolean): Generator<void, void> {
  const share = 1 / (2 * radius + 1);
  const line = width * channels;
  const sums = new Float64Array(line);
  const add = (row: number, sign: number): void => {
    if (!clampEdges && (row < 0 || row >= height)) return;
    const start = (row < 0 ? 0 : row >= height ? height - 1 : row) * line;
    for (let i = 0; i < line; i++) sums[i] += sign * from[start + i];
  };
  for (let k = -radius; k <= radius; k++) {
    add(k, 1);
    if (tick(width * channels / 4)) yield;
  }
  for (let y = 0; y < height; y++) {
    const start = y * line;
    for (let i = 0; i < line; i++) to[start + i] = sums[i] * share + 0.5;
    add(y + radius + 1, 1);
    add(y - radius, -1);
    if (tick(width * channels / 4)) yield;
  }
}

/** Three box passes come close to a Gaussian that reaches `radius` pixels. The result may be `plane` itself or a new array. */
function* blurPlane(plane: Uint16Array, width: number, height: number, channels: number, radius: number, clampEdges: boolean): Generator<void, Uint16Array> {
  let from = plane;
  let to = new Uint16Array(plane.length);
  for (let pass = 0; pass < 3; pass++) {
    const size = Math.floor((radius + pass) / 3);
    if (size === 0) continue;
    yield* boxAcross(from, to, width, height, channels, size, clampEdges);
    yield* boxDown(to, from, width, height, channels, size, clampEdges);
  }
  return from;
}

/** Blurs straight pixels in place. The work is done with alpha multiplied in, so see-through pixels add no colour. */
function* blurPixels(data: Uint8ClampedArray, width: number, height: number, radius: number, clampEdges: boolean): Generator<void, void> {
  const plane = new Uint16Array(data.length);
  for (let start = 0; start < data.length; start += CHUNK * 4) {
    const end = Math.min(data.length, start + CHUNK * 4);
    for (let i = start; i < end; i += 4) {
      const alpha = data[i + 3];
      plane[i] = data[i] * alpha;
      plane[i + 1] = data[i + 1] * alpha;
      plane[i + 2] = data[i + 2] * alpha;
      plane[i + 3] = 255 * alpha;
    }
    if (tick((end - start) / 4)) yield;
  }
  const blurred = yield* blurPlane(plane, width, height, 4, radius, clampEdges);
  for (let start = 0; start < data.length; start += CHUNK * 4) {
    const end = Math.min(data.length, start + CHUNK * 4);
    for (let i = start; i < end; i += 4) {
      const alpha = blurred[i + 3];
      const share = alpha === 0 ? 0 : 255 / alpha;
      data[i] = blurred[i] * share;
      data[i + 1] = blurred[i + 1] * share;
      data[i + 2] = blurred[i + 2] * share;
      data[i + 3] = alpha / 255;
    }
    if (tick((end - start) / 4)) yield;
  }
}

/* Layer effects ---------------------------------------------------------------------------------------------- */

/** Puts a colour of strength `below` (0..1) behind the pixel at `i`. */
function underlay(data: Uint8ClampedArray, i: number, color: readonly number[], below: number): void {
  const above = data[i + 3] / 255;
  const added = below * (1 - above);
  if (added <= 0) return;
  const alpha = above + added;
  const kept = above / alpha;
  const share = added / alpha;
  data[i] = data[i] * kept + color[0] * share;
  data[i + 1] = data[i + 1] * kept + color[1] * share;
  data[i + 2] = data[i + 2] * kept + color[2] * share;
  data[i + 3] = alpha * 255;
}

/** For each pixel, the row of the closest solid pixel in its column, or -1. */
function* nearestInColumns(buffer: Buffer): Generator<void, Int32Array> {
  const { width, height, data } = buffer;
  const nearest = new Int32Array(width * height).fill(-1);
  const last = new Int32Array(width).fill(-1);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] >= 128) last[x] = y;
      nearest[y * width + x] = last[x];
    }
    if (tick(width / 2)) yield;
  }
  last.fill(-1);
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (data[i * 4 + 3] >= 128) last[x] = y;
      if (last[x] >= 0 && (nearest[i] < 0 || last[x] - y < y - nearest[i])) nearest[i] = last[x];
    }
    if (tick(width / 2)) yield;
  }
  return nearest;
}

/**
 * A round outline from a Euclidean distance transform (lower envelope of parabolas), so its cost does not grow with its
 * size. The alpha of the closest edge pixel places the edge between pixels, which keeps the rim smooth.
 */
function* addOutline(buffer: Buffer, size: number, color: readonly number[], opacity: number): Generator<void, void> {
  const { width, height, data } = buffer;
  const nearest = yield* nearestInColumns(buffer);
  const reach = size + 1;
  const columns = new Int32Array(width);
  const starts = new Float64Array(width);
  const squares = new Float64Array(width);
  const edges = new Float64Array(width);
  // The outline is drawn into the same buffer, so the alpha it is measured from has to be set aside.
  const shape = new Uint8Array(width * height);
  for (let i = 0; i < shape.length; i++) shape[i] = data[i * 4 + 3];
  for (let y = 0; y < height; y++) {
    let top = -1;
    for (let x = 0; x < width; x++) {
      const row = nearest[y * width + x];
      if (row < 0 || Math.abs(row - y) > reach) continue;
      squares[x] = (row - y) * (row - y);
      edges[x] = shape[row * width + x] / 255;
      let start = -Infinity;
      while (top >= 0) {
        const other = columns[top];
        start = (squares[x] + x * x - squares[other] - other * other) / (2 * (x - other));
        if (start > starts[top]) break;
        top--;
      }
      columns[++top] = x;
      starts[top] = top === 0 ? -Infinity : start;
    }
    if (top >= 0) {
      let at = 0;
      for (let x = 0; x < width; x++) {
        while (at < top && starts[at + 1] < x) at++;
        const column = columns[at];
        const distance = Math.sqrt((x - column) * (x - column) + squares[column]) + 0.5 - edges[column];
        const covered = clamp01(size + 0.5 - distance);
        if (covered > 0) underlay(data, (y * width + x) * 4, color, covered * opacity);
      }
    }
    if (tick(width)) yield;
  }
}

/** A blurred copy of the shape behind it, moved by (shiftX, shiftY). `boost` thickens it for a glow. */
function* addSoftUnderlay(
  buffer: Buffer, shiftX: number, shiftY: number, radius: number, color: readonly number[], opacity: number, boost: number,
): Generator<void, void> {
  const { width, height, data } = buffer;
  const plane = new Uint16Array(width * height);
  for (let y = Math.max(0, shiftY); y < Math.min(height, height + shiftY); y++) {
    for (let x = Math.max(0, shiftX); x < Math.min(width, width + shiftX); x++) {
      plane[y * width + x] = data[((y - shiftY) * width + x - shiftX) * 4 + 3] * 257;
    }
    if (tick(width / 2)) yield;
  }
  const blurred = yield* blurPlane(plane, width, height, 1, radius, false);
  const strength = boost / 65535;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * width + x;
      if (blurred[at] !== 0) underlay(data, at * 4, color, Math.min(1, blurred[at] * strength) * opacity);
    }
    if (tick(width)) yield;
  }
}

/** One layer effect in output pixels: how far it spreads beyond the shape, and the work. */
interface Step {
  reach: number;
  run(buffer: Buffer): Generator<void, void>;
}

function isNeutralColor(values: Record<string, number>): boolean {
  return Object.entries(EFFECTS.color.fields).every(([key, field]) => values[key] === field.neutral);
}

/** Effects that would change nothing are left out, so that neutral values give back the exact same pixels. */
function layerSteps(effects: readonly Effect[], scale: number): Step[] {
  const steps: Step[] = [];
  for (const effect of effects) {
    if (!effect.on) continue;
    const { values } = effect;
    const color = parseColor(effect.color ?? EFFECTS[effect.type].color ?? '#000000');
    if (effect.type === 'color' && !isNeutralColor(values)) {
      steps.push({ reach: 0, run: buffer => adjustColor(buffer.data, values) });
    } else if (effect.type === 'blur') {
      const radius = Math.round(values.radius * scale);
      if (radius > 0) steps.push({ reach: radius, run: buffer => blurPixels(buffer.data, buffer.width, buffer.height, radius, false) });
    } else if (effect.type === 'outline' && values.size > 0 && values.opacity > 0) {
      const size = values.size * scale;
      steps.push({ reach: Math.ceil(size) + 1, run: buffer => addOutline(buffer, size, color, values.opacity) });
    } else if (effect.type === 'glow' && values.size > 0 && values.opacity > 0) {
      const radius = Math.max(1, Math.round(values.size * scale));
      steps.push({ reach: radius, run: buffer => addSoftUnderlay(buffer, 0, 0, radius, color, values.opacity, 2) });
    } else if (effect.type === 'shadow' && values.opacity > 0) {
      const x = Math.round(values.x * scale);
      const y = Math.round(values.y * scale);
      const radius = Math.round(values.blur * scale);
      const reach = radius + Math.max(Math.abs(x), Math.abs(y));
      steps.push({ reach, run: buffer => addSoftUnderlay(buffer, x, y, radius, color, values.opacity, 1) });
    }
  }
  return steps;
}

/* One layer -------------------------------------------------------------------------------------------------- */

/** A layer worked out as far as it can be without drawing it. */
interface Plan {
  layer: Layer;
  /** Where the buffer origin lies on the output. */
  originX: number;
  originY: number;
  box: Box;
  /** The part of the content that is drawn, and the part the finished layer covers. */
  rasterRect: Rect;
  rect: Rect;
  steps: Step[];
  source?: Pixels;
  region?: Region;
  level: number;
  mipKey: string;
  rasterKey: string;
  key: string;
}

/**
 * With a cache, the box's corner is put on a whole pixel, so a layer that only moves is the same buffer somewhere else.
 * Without one (export) it stays exactly where it is.
 */
function planLayer(layer: Layer, input: ComposeInput): Plan | undefined {
  const { content, placement, crop } = layer;
  if (layer.hidden || layer.opacity <= 0 || content.type === 'audio') return undefined;
  const source = content.type === 'fill' ? undefined : input.source(content.file);
  if (content.type !== 'fill' && (!source || source.width < 1 || source.height < 1)) return undefined;

  const scale = input.width / input.format.width;
  const width = placement.width * scale;
  const height = placement.height * scale;
  const left = placement.x * scale - width / 2;
  const top = placement.y * scale - height / 2;
  const snap = input.cache !== undefined;
  const originX = snap ? Math.round(left) : Math.floor(left);
  const originY = snap ? Math.round(top) : Math.floor(top);
  const angle = placement.rotation * Math.PI / 180;
  // Quarter turns must be exact, or their edges get a faint fringe.
  const exact = (value: number): number => Math.abs(value) < 1e-9 ? 0 : value;
  const box: Box = {
    centerX: width / 2 + (snap ? 0 : left - originX),
    centerY: height / 2 + (snap ? 0 : top - originY),
    width,
    height,
    cos: exact(Math.cos(angle)),
    sin: exact(Math.sin(angle)),
    flip: placement.flip,
  };

  const steps = layerSteps(layer.effects, scale);
  const reach = steps.reduce((sum, step) => sum + step.reach, 0);
  const needed = grow({ x: -originX, y: -originY, width: input.width, height: input.height }, reach);
  // A layer not much bigger than the picture is drawn whole, so moving it over the edge does not draw it again.
  const clip = (bounds: Rect): Rect =>
    snap && bounds.width * bounds.height <= 2 * input.width * input.height ? bounds : intersect(bounds, needed);
  const bounds = boxBounds(box);
  const rasterRect = clip(bounds);
  const rect = clip(grow(bounds, reach));
  if (rect.width === 0 || rect.height === 0) return undefined;

  let region: Region | undefined;
  let level = 0;
  let what: string;
  let mipKey = '';
  if (content.type === 'fill') {
    what = `fill:${content.color}:${content.to}:${content.angle}`;
  } else {
    const shownWidth = source!.width * (1 - crop.left - crop.right);
    const shownHeight = source!.height * (1 - crop.top - crop.bottom);
    const shrink = (shownWidth / width + shownHeight / height) / 2;
    level = Math.max(0, Math.floor(Math.log2(shrink)));
    const half = 2 ** level;
    region = {
      left: source!.width * crop.left / half,
      top: source!.height * crop.top / half,
      width: shownWidth / half,
      height: shownHeight / half,
    };
    const id = sourceId(source!.data);
    mipKey = `mip:${id}:${level}`;
    what = `image:${id}:${source!.width}x${source!.height}:${crop.left},${crop.top},${crop.right},${crop.bottom}`;
  }

  const rasterKey = `raster:${what}:${box.centerX},${box.centerY},${width},${height},${box.cos},${box.sin},${box.flip}:${rectKey(rasterRect)}`;
  const effects = layer.effects.filter(effect => effect.on).map(effect => [effect.type, effect.values, effect.color]);
  const key = `layer:${rasterKey}:${scale}:${rectKey(rect)}:${JSON.stringify(effects)}`;
  return { layer, originX, originY, box, rasterRect, rect, steps, source, region, level, mipKey, rasterKey, key };
}

function* drawContent(plan: Plan, session: Session | undefined, mips: Session): Generator<void, Buffer> {
  const known = recall<Buffer>(session, plan.rasterKey);
  if (known) return known;
  const { content } = plan.layer;
  const made = content.type === 'fill'
    ? yield* drawFill(content, plan.box, plan.rasterRect)
    : yield* drawImage(yield* mipLevel(plan.source!, plan.level, mips), plan.region!, plan.box, plan.rasterRect);
  remember(session, plan.rasterKey, made);
  return made;
}

function* copyInto(from: Buffer, rect: Rect): Generator<void, Buffer> {
  const data = new Uint8ClampedArray(rect.width * rect.height * 4);
  const shared = intersect(from, rect);
  for (let y = shared.y; y < shared.y + shared.height; y++) {
    const start = ((y - from.y) * from.width + shared.x - from.x) * 4;
    data.set(from.data.subarray(start, start + shared.width * 4), ((y - rect.y) * rect.width + shared.x - rect.x) * 4);
    if (tick(shared.width / 8)) yield;
  }
  return { ...rect, data };
}

function* finishLayer(plan: Plan, session: Session | undefined, mips: Session): Generator<void, Buffer> {
  const known = recall<Buffer>(session, plan.key);
  if (known) return known;
  let buffer = yield* drawContent(plan, session, mips);
  if (plan.steps.length) {
    // Effects work in place, so they get their own copy and the drawn content stays as it was.
    buffer = yield* copyInto(buffer, plan.rect);
    for (const step of plan.steps) yield* step.run(buffer);
  }
  remember(session, plan.key, buffer);
  return buffer;
}

/* Blending --------------------------------------------------------------------------------------------------- */

const blendTables = new Map<BlendMode, Uint8ClampedArray>();

/** The W3C blend functions, on 0..1. */
const BLENDS: Record<BlendMode, (below: number, above: number) => number> = {
  normal: (_below, above) => above,
  multiply: (below, above) => below * above,
  screen: (below, above) => below + above - below * above,
  overlay: (below, above) => below <= 0.5 ? 2 * below * above : 1 - 2 * (1 - below) * (1 - above),
  softLight: (below, above) => {
    if (above <= 0.5) return below - (1 - 2 * above) * below * (1 - below);
    const lifted = below <= 0.25 ? ((16 * below - 12) * below + 4) * below : Math.sqrt(below);
    return below + (2 * above - 1) * (lifted - below);
  },
  add: (below, above) => Math.min(1, below + above),
};

/** Every pair of bytes worked out once, indexed by below * 256 + above. */
function blendTable(mode: BlendMode): Uint8ClampedArray {
  let table = blendTables.get(mode);
  if (!table) {
    table = new Uint8ClampedArray(65536);
    for (let i = 0; i < 65536; i++) table[i] = 255 * BLENDS[mode]((i >> 8) / 255, (i & 255) / 255);
    blendTables.set(mode, table);
  }
  return table;
}

function* composite(canvas: Pixels, buffer: Buffer, plan: Plan): Generator<void, void> {
  const { opacity, blend } = plan.layer;
  const placed = { x: plan.originX + buffer.x, y: plan.originY + buffer.y, width: buffer.width, height: buffer.height };
  const shared = intersect(placed, { x: 0, y: 0, width: canvas.width, height: canvas.height });
  const table = blend === 'normal' ? undefined : blendTable(blend);
  const from = buffer.data;
  const to = canvas.data;
  const strength = opacity / 255;
  for (let y = shared.y; y < shared.y + shared.height; y++) {
    let i = ((y - placed.y) * buffer.width + shared.x - placed.x) * 4;
    let o = (y * canvas.width + shared.x) * 4;
    for (let x = 0; x < shared.width; x++, i += 4, o += 4) {
      const above = from[i + 3] * strength;
      if (above === 0) continue;
      const below = to[o + 3] / 255;
      if (!table && (above === 1 || below === 0)) {
        to[o] = from[i];
        to[o + 1] = from[i + 1];
        to[o + 2] = from[i + 2];
        to[o + 3] = above * 255;
        continue;
      }
      const alpha = above + below * (1 - above);
      const source = above * (1 - below) / alpha;
      const mixed = above * below / alpha;
      const backdrop = (1 - above) * below / alpha;
      for (let channel = 0; channel < 3; channel++) {
        const over = from[i + channel];
        const under = to[o + channel];
        to[o + channel] = over * source + (table ? table[under << 8 | over] : over) * mixed + under * backdrop;
      }
      to[o + 3] = alpha * 255;
    }
    if (tick(shared.width)) yield;
  }
}

/* Picture effects -------------------------------------------------------------------------------------------- */

function* addVignette(canvas: Pixels, amount: number): Generator<void, void> {
  const { width, height, data } = canvas;
  for (let y = 0; y < height; y++) {
    const dy = (y + 0.5) / height * 2 - 1;
    for (let x = 0; x < width; x++) {
      const dx = (x + 0.5) / width * 2 - 1;
      // 0 in the middle, 1 in the corners; the middle third stays untouched.
      const edge = clamp01((Math.sqrt((dx * dx + dy * dy) / 2) - 0.35) / 0.65);
      if (edge === 0) continue;
      const light = 1 - amount * edge * edge * (3 - 2 * edge);
      const i = (y * width + x) * 4;
      data[i] *= light;
      data[i + 1] *= light;
      data[i + 2] *= light;
    }
    if (tick(width)) yield;
  }
}

/** The bright parts, blurred and screened back on. Worked out on a smaller copy when the blur is wide. */
function* addBloom(canvas: Pixels, amount: number, radius: number): Generator<void, void> {
  const { width, height, data } = canvas;
  const shrink = Math.max(1, Math.min(8, Math.floor(radius / 8)));
  const smallWidth = Math.ceil(width / shrink);
  const smallHeight = Math.ceil(height / shrink);
  const bright = new Uint16Array(smallWidth * smallHeight * 3);
  const share = 1 / (shrink * shrink);
  for (let y = 0; y < height; y++) {
    const row = Math.floor(y / shrink) * smallWidth;
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const luma = LUMA_RED * data[i] + LUMA_GREEN * data[i + 1] + LUMA_BLUE * data[i + 2];
      if (luma <= 150) continue;
      const weight = (luma - 150) / 105 * data[i + 3] * share;
      const at = (row + Math.floor(x / shrink)) * 3;
      bright[at] += data[i] * weight;
      bright[at + 1] += data[i + 1] * weight;
      bright[at + 2] += data[i + 2] * weight;
    }
    if (tick(width)) yield;
  }
  const glow = yield* blurPlane(bright, smallWidth, smallHeight, 3, Math.max(1, Math.round(radius / shrink)), false);
  const strength = amount * 2 / 65025;
  for (let y = 0; y < height; y++) {
    const atY = Math.max(0, Math.min(smallHeight - 1, (y + 0.5) / shrink - 0.5));
    const top = atY | 0;
    const partY = atY - top;
    const upper = top * smallWidth * 3;
    const lower = Math.min(smallHeight - 1, top + 1) * smallWidth * 3;
    for (let x = 0; x < width; x++) {
      const atX = Math.max(0, Math.min(smallWidth - 1, (x + 0.5) / shrink - 0.5));
      const left = atX | 0;
      const partX = atX - left;
      const first = left * 3;
      const second = Math.min(smallWidth - 1, left + 1) * 3;
      const i = (y * width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const above = glow[upper + first + channel] * (1 - partX) + glow[upper + second + channel] * partX;
        const below = glow[lower + first + channel] * (1 - partX) + glow[lower + second + channel] * partX;
        const light = Math.min(1, (above * (1 - partY) + below * partY) * strength);
        data[i + channel] += (255 - data[i + channel]) * light;
      }
    }
    if (tick(width)) yield;
  }
}

/** Side of one speck of grain, in format pixels. */
const GRAIN = 1.5;

/** The speck is picked by where the pixel lies in the format, so it stays put and looks alike at every output size. */
function* addGrain(canvas: Pixels, amount: number, scale: number, seed = 0): Generator<void, void> {
  const { width, height, data } = canvas;
  const cell = 1 / (scale * GRAIN);
  for (let y = 0; y < height; y++) {
    const row = Math.imul(Math.floor((y + 0.5) * cell), 668265263) + Math.imul(seed, 118724983);
    for (let x = 0; x < width; x++) {
      let hash = Math.imul(Math.floor((x + 0.5) * cell), 374761393) + row | 0;
      hash = Math.imul(hash ^ hash >>> 13, 1274126177);
      hash ^= hash >>> 16;
      const noise = ((hash >>> 0) / 4294967295 - 0.5) * 100 * amount;
      const i = (y * width + x) * 4;
      data[i] += noise;
      data[i + 1] += noise;
      data[i + 2] += noise;
    }
    if (tick(width)) yield;
  }
}

function* applyPictureEffect(canvas: Pixels, effect: Effect, scale: number, grainSeed = 0): Generator<void, void> {
  if (!effect.on) return;
  const { values } = effect;
  if (effect.type === 'color' && !isNeutralColor(values)) {
    yield* adjustColor(canvas.data, values);
  } else if (effect.type === 'blur') {
    const radius = Math.round(values.radius * scale);
    // The edge pixels carry on outwards, or the border of the whole picture would fade.
    if (radius > 0) yield* blurPixels(canvas.data, canvas.width, canvas.height, radius, true);
  } else if (effect.type === 'vignette' && values.amount > 0) {
    yield* addVignette(canvas, values.amount);
  } else if (effect.type === 'bloom' && values.amount > 0) {
    yield* addBloom(canvas, values.amount, Math.max(1, Math.round(values.size * scale)));
  } else if (effect.type === 'grain' && values.amount > 0) {
    yield* addGrain(canvas, values.amount, scale, grainSeed);
  }
}

/* The picture ------------------------------------------------------------------------------------------------ */

/** The layers below `keys.length`, already flattened. */
interface Flat {
  keys: string[];
  data: Uint8ClampedArray;
}

/** How many layers at the bottom are the same in both lists. */
function sharedStart(first: readonly string[], second: readonly string[]): number {
  let count = 0;
  while (count < first.length && count < second.length && first[count] === second[count]) count++;
  return count;
}

/** A whole-pixel, opaque image needs no resampling or alpha arithmetic. */
const opaqueSources = new WeakMap<Uint8ClampedArray, boolean>();

function isOpaque(source: Pixels): boolean {
  let known = opaqueSources.get(source.data);
  if (known !== undefined) return known;
  known = true;
  for (let index = 3; index < source.data.length; index += 4) {
    if (source.data[index] !== 255) { known = false; break; }
  }
  opaqueSources.set(source.data, known);
  return known;
}

function directImage(plan: Plan, width: number, height: number): boolean {
  const source = plan.source;
  const region = plan.region;
  const box = plan.box;
  const placement = plan.layer.placement;
  return !!source && !!region && plan.level === 0 && plan.steps.length === 0
    && plan.layer.blend === 'normal' && plan.layer.opacity === 1 && !placement.flip
    && placement.rotation === 0 && box.width === source.width && box.height === source.height
    && region.left === 0 && region.top === 0 && region.width === source.width && region.height === source.height
    && Number.isInteger(plan.originX) && Number.isInteger(plan.originY)
    && width > 0 && height > 0 && isOpaque(source);
}

function copyDirect(canvas: Pixels, plan: Plan): void {
  const source = plan.source!;
  const left = Math.max(0, plan.originX);
  const right = Math.min(canvas.width, plan.originX + source.width);
  const top = Math.max(0, plan.originY);
  const bottom = Math.min(canvas.height, plan.originY + source.height);
  for (let row = top; row < bottom; row++) {
    const start = ((row - plan.originY) * source.width + left - plan.originX) * 4;
    canvas.data.set(source.data.subarray(start, start + (right - left) * 4), (row * canvas.width + left) * 4);
  }
}

/** Yields often enough that the caller can let other work in between; each part takes at most some tens of milliseconds. */
export function* composeSteps(input: ComposeInput): Generator<void, Pixels> {
  done = 0;
  const { width, height, picture } = input;
  const session = input.cache ? openSession(input.cache) : undefined;
  // Without a cache only the halved sources are shared, for this one call; layers of an export are too large to hold.
  const mips: Session = session ?? { entries: new Map(), stamp: 0 };
  const canvas: Pixels = { width, height, data: new Uint8ClampedArray(width * height * 4) };

  const plans: Plan[] = [];
  for (const layer of picture.layers) {
    const plan = planLayer(layer, input);
    if (plan) plans.push(plan);
  }
  // Anything behind a fully opaque picture that covers the output cannot change one pixel.
  let firstVisible = 0;
  for (let index = plans.length - 1; index >= 0; index--) {
    const plan = plans[index];
    if (directImage(plan, width, height) && plan.originX <= 0 && plan.originY <= 0
      && plan.originX + plan.source!.width >= width && plan.originY + plan.source!.height >= height) {
      firstVisible = index;
      break;
    }
  }
  if (firstVisible) plans.splice(0, firstVisible);
  const keys = plans.map(plan => `${plan.key}@${plan.originX},${plan.originY},${plan.layer.opacity},${plan.layer.blend},${width}x${height}`);

  // Everything still in the picture stays cached, also what the flattened copy makes unnecessary this time.
  for (const plan of plans) {
    recall(session, plan.key);
    recall(session, plan.rasterKey);
    recall(session, plan.mipKey);
  }

  const before = recall<string[]>(session, 'previous') ?? [];
  const unchanged = sharedStart(before, keys);
  let flat = recall<Flat>(session, 'flat');
  if (flat && sharedStart(flat.keys, keys) < flat.keys.length) flat = undefined;
  const from = flat?.keys.length ?? 0;
  if (flat) canvas.data.set(flat.data);
  // Keep the layers below the first change; when nothing changed, an older copy is worth more than one of everything.
  const keepAt = flat && unchanged === keys.length ? 0 : unchanged;

  for (let index = from; index < plans.length; index++) {
    const plan = plans[index];
    if (directImage(plan, width, height)) copyDirect(canvas, plan);
    else {
      const buffer = yield* finishLayer(plan, session, mips);
      yield* composite(canvas, buffer, plan);
    }
    if (session && index + 1 === keepAt && keepAt > from) {
      remember(session, 'flat', { keys: keys.slice(0, keepAt), data: canvas.data.slice() });
      if (tick(width * height / 4)) yield;
    }
  }
  remember(session, 'previous', keys);

  const scale = width / input.format.width;
  for (const effect of picture.effects) yield* applyPictureEffect(canvas, effect, scale, input.grainSeed);
  if (session) closeSession(session);
  return canvas;
}

export function compose(input: ComposeInput): Pixels {
  const steps = composeSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** Lets `pause` run between parts. Stops early with undefined when `cancelled` says so. */
export async function composeAsync(input: ComposeInput, pause: () => Promise<void>, cancelled: () => boolean = () => false): Promise<Pixels | undefined> {
  const steps = composeSteps(input);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
    await pause();
    if (cancelled()) return undefined;
  }
}
