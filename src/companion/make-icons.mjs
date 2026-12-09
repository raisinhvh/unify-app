/**
 * Generates the companion PWA icons from the desktop app icon.
 *
 *   node src/companion/make-icons.mjs      (run from unify-app/)
 *
 * Writes public/icons/: icon-192, icon-512, icon-maskable-512 (safe-zone padded) and apple-touch-icon (180, opaque).
 */
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const sourceIcon = fileURLToPath(new URL('../../build/icon.png', import.meta.url));
const outputDirectory = fileURLToPath(new URL('./public/icons/', import.meta.url));

mkdirSync(outputDirectory, { recursive: true });

async function plainIcon(size, fileName) {
  await sharp(sourceIcon)
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toFile(outputDirectory + fileName);
}

/** The source is a rounded tile; full-bleed icons use the tile's own fill colour behind the glyph. */
async function tileColour() {
  const metadata = await sharp(sourceIcon).metadata();
  const { data } = await sharp(sourceIcon)
    .extract({ left: Math.round(metadata.width / 2), top: Math.round(metadata.height * 0.1), width: 1, height: 1 })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { r: data[0], g: data[1], b: data[2], alpha: 1 };
}

/** Opaque full-bleed square: the glyph (centre `glyphFraction` of the source) scaled to `contentScale` of the canvas. */
async function paddedIcon(size, contentScale, fileName) {
  const metadata = await sharp(sourceIcon).metadata();
  const glyphFraction = 0.64;
  const glyphSide = Math.round(metadata.width * glyphFraction);
  const glyphOffset = Math.round((metadata.width - glyphSide) / 2);
  const contentSize = Math.round(size * contentScale);
  const fill = await tileColour();
  const content = await sharp(sourceIcon)
    .extract({ left: glyphOffset, top: glyphOffset, width: glyphSide, height: glyphSide })
    .resize(contentSize, contentSize)
    .png()
    .toBuffer();
  await sharp({
    create: {
      width: size,
      height: size,
      channels: 4,
      background: fill,
    },
  })
    .composite([{ input: content, gravity: 'centre' }])
    .flatten({ background: fill })
    .png()
    .toFile(outputDirectory + fileName);
}

await plainIcon(192, 'icon-192.png');
await plainIcon(512, 'icon-512.png');
// Maskable icons must keep their content inside the central 80% circle.
await paddedIcon(512, 0.56, 'icon-maskable-512.png');
// iOS fills transparency with black and rounds corners itself, so give it an opaque tile.
await paddedIcon(180, 0.64, 'apple-touch-icon.png');

console.log('Icons written to', outputDirectory);
