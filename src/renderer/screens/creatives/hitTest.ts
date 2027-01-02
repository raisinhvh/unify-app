/** Which layer is under the pointer. Small copies of the layer files tell where a cutout is see through. */
import type { Layer } from '@engine/creatives/picture';
import { toLocal, type Point } from './geometry';
import { imageKey, loadImage, type ImageSource } from './images';

/** The same copies the layer list shows. */
export const thumbLongSide = 192;
/** Of 255. Fainter than this, a click goes through. */
const faintest = 20;
const mostMasks = 160;

interface Mask {
  width: number;
  height: number;
  alpha: Uint8Array;
}

const masks = new Map<string, Mask | 'loading'>();

export const thumbSource = (id: string, file: string): ImageSource => ({ id, file, longSide: thumbLongSide });

async function readMask(source: ImageSource): Promise<Mask> {
  const image = new Image();
  image.src = await loadImage(source);
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  const { data } = context.getImageData(0, 0, width, height);
  return { width, height, alpha: Uint8Array.from({ length: width * height }, (_, index) => data[index * 4 + 3]) };
}

/** Gets a layer ready to be clicked. */
export function prepareMask(creative: string, layer: Pick<Layer, 'content'>): void {
  // A recording has no see through parts, so its box is the layer.
  if (layer.content.type === 'fill' || layer.content.type === 'audio' || layer.content.file.startsWith('media/')) return;
  const source = thumbSource(creative, layer.content.file);
  const key = imageKey(source);
  if (masks.has(key)) return;
  masks.set(key, 'loading');
  while (masks.size > mostMasks) masks.delete(masks.keys().next().value!);
  readMask(source).then(mask => masks.set(key, mask), () => masks.delete(key));
}

/** `slack` in format pixels makes thin things easier to hit. Until the copy is there, the box counts. */
export function isOnLayer(creative: string, layer: Layer, point: Point, slack: number): boolean {
  const { placement, crop, content } = layer;
  const local = toLocal(placement, point);
  const acrossX = local.x / placement.width + 0.5;
  const acrossY = local.y / placement.height + 0.5;
  if (acrossX < 0 || acrossX > 1 || acrossY < 0 || acrossY > 1) return false;
  if (content.type !== 'image' || content.file.startsWith('media/')) return true;
  const mask = masks.get(imageKey(thumbSource(creative, content.file)));
  if (!mask || mask === 'loading') return true;
  const shareX = crop.left + (placement.flip ? 1 - acrossX : acrossX) * (1 - crop.left - crop.right);
  const shareY = crop.top + acrossY * (1 - crop.top - crop.bottom);
  const reachX = Math.ceil(slack / placement.width * mask.width);
  const reachY = Math.ceil(slack / placement.height * mask.height);
  const column = Math.floor(shareX * mask.width);
  const row = Math.floor(shareY * mask.height);
  for (let y = Math.max(0, row - reachY); y <= Math.min(mask.height - 1, row + reachY); y += 1) {
    for (let x = Math.max(0, column - reachX); x <= Math.min(mask.width - 1, column + reachX); x += 1) {
      if (mask.alpha[y * mask.width + x] > faintest) return true;
    }
  }
  return false;
}

/** The topmost layer that shows here. */
export function layerAt(creative: string, layers: readonly Layer[], point: Point, slack: number): Layer | undefined {
  return [...layers].reverse().find(layer => !layer.hidden && layer.opacity > 0.02 && isOnLayer(creative, layer, point, slack));
}
