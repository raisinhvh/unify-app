/**
 * Saves the drawing: the image at its full size with the strokes on top, as one new picture.
 *
 * JPEG stays JPEG; everything else becomes PNG (WebP and GIF cannot be written faithfully in every browser). A
 * result over `maxBytes` is saved as JPEG at falling quality instead.
 */
import { drawStroke, type Stroke } from './strokes';

export interface FlattenRequest {
  image: HTMLImageElement;
  strokes: Stroke[];
  name: string;
  mimeType: string;
  maxBytes: number;
}

export interface FlattenedImage {
  name: string;
  mimeType: string;
  blob: Blob;
}

/** The first is the normal JPEG quality; the rest only make an oversized picture fit. */
const jpegQualities = [0.92, 0.8, 0.65, 0.5];

/** Some phones refuse larger canvases (iOS: 16.7 million pixels); only those fall back to this size. */
const safeCanvasPixels = 16_000_000;

function renameTo(name: string, mimeType: string): string {
  const isJpeg = mimeType === 'image/jpeg';
  if ((isJpeg ? /\.jpe?g$/i : /\.png$/i).test(name)) {
    return name;
  }
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '') || 'image';
  return `${base}${isJpeg ? '.jpg' : '.png'}`;
}

/** A context that really holds pixels: past its size limit a browser hands out one that silently ignores drawing. */
function createContext(width: number, height: number): CanvasRenderingContext2D | undefined {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) {
    return undefined;
  }
  try {
    context.fillRect(0, 0, 1, 1);
    const works = context.getImageData(0, 0, 1, 1).data[3] === 255;
    context.clearRect(0, 0, 1, 1);
    return works ? context : undefined;
  } catch {
    return undefined;
  }
}

function drawFlattened(request: FlattenRequest, opaque: boolean): HTMLCanvasElement {
  const { image, strokes } = request;
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  let scale = 1;
  let context = createContext(width, height);
  if (!context) {
    scale = Math.min(1, Math.sqrt(safeCanvasPixels / (width * height)));
    context = createContext(Math.floor(width * scale), Math.floor(height * scale));
  }
  if (!context) {
    throw new Error('No canvas for this image size.');
  }
  if (opaque) {
    // JPEG has no transparency; without this, clear areas would turn black.
    context.fillStyle = '#FFFFFF';
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
  }
  context.imageSmoothingQuality = 'high';
  context.setTransform(scale, 0, 0, scale, 0, 0);
  context.drawImage(image, 0, 0, width, height);
  for (const stroke of strokes) {
    drawStroke(context, stroke);
  }
  return context.canvas;
}

function encode(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      blob => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error('The image could not be encoded.'));
        }
      },
      mimeType,
      quality,
    );
  });
}

/** The new picture, or undefined when it cannot be made small enough. Rejects when the image cannot be drawn. */
export async function flattenImage(request: FlattenRequest): Promise<FlattenedImage | undefined> {
  if (request.mimeType !== 'image/jpeg') {
    const blob = await encode(drawFlattened(request, false), 'image/png');
    if (blob.size <= request.maxBytes) {
      return {
        name: renameTo(request.name, 'image/png'),
        mimeType: 'image/png',
        blob,
      };
    }
  }

  const canvas = drawFlattened(request, true);
  for (const quality of jpegQualities) {
    const blob = await encode(canvas, 'image/jpeg', quality);
    if (blob.size <= request.maxBytes) {
      return {
        name: renameTo(request.name, 'image/jpeg'),
        mimeType: 'image/jpeg',
        blob,
      };
    }
  }
  return undefined;
}
