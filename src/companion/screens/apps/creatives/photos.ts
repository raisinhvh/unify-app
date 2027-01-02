/** Photos for a note, made small enough to send from a phone. */
import type { CreativeUpload } from '@engine/creatives/types';

/** The engine takes no more files than this with one note. */
export const maxPhotos = 8;
const longestSide = 2048;
const quality = 0.86;

export interface Photo extends CreativeUpload {
  id: string;
  /** Data URL, for the small picture in the note box. */
  url: string;
}

export async function readPhoto(file: File): Promise<Photo> {
  const address = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = address;
    await image.decode();
    const scale = Math.min(1, longestSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d')!;
    // JPEG has no transparency, and the empty parts would turn black.
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', quality);
    return {
      id: `${Date.now()}-${Math.random()}`,
      name: `${file.name.replace(/\.[^.]*$/, '') || 'photo'}.jpg`,
      mimeType: 'image/jpeg',
      data: url.slice(url.indexOf(',') + 1),
      url,
    };
  } catch {
    throw new Error(`${file.name || 'That photo'} could not be opened.`);
  } finally {
    URL.revokeObjectURL(address);
  }
}
