/** Handing a finished picture to the phone: its share menu, or a download where there is none. */

function toFile(url: string, name: string): File {
  const [head, data] = url.split(',', 2);
  const type = head.match(/^data:([^;,]+)/)?.[1] ?? 'image/png';
  const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
  const extension = type === 'image/jpeg' ? 'jpg' : type.split('/')[1];
  const safeName = name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'picture';
  return new File([bytes], `${safeName}.${extension}`, { type });
}

function download(file: File): void {
  const address = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = address;
  link.download = file.name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(address), 60_000);
}

export const canShareFiles = (): boolean => (
  typeof navigator.canShare === 'function'
  && navigator.canShare({ files: [new File([''], 'picture.png', { type: 'image/png' })] })
);

/** Call it straight from a tap, with the picture already loaded: a share menu only opens right after one. */
export async function savePicture(url: string, name: string): Promise<void> {
  const file = toFile(url, name);
  if (!canShareFiles()) {
    download(file);
    return;
  }
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    // The user closed the menu.
    if (error instanceof DOMException && error.name === 'AbortError') return;
    download(file);
  }
}
