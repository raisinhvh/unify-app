/**
 * Dev only: the layer files of the mock creatives. The characters are cut out of two rendered pictures, everything
 * else is drawn here, so the preview has real layers without carrying more image files.
 */
import type { LayerPlacement, TextContent } from '@engine/creatives/picture';
import s2 from './s2.jpg';
import s5 from './s5.jpg';

/** The cut pictures are 1120 wide, the format 1920. */
export const cutScale = 1920 / 1120;

/** Upright and not mirrored, by its middle. */
export const placed = (x: number, y: number, width: number, height: number): LayerPlacement => ({
  x,
  y,
  width,
  height,
  rotation: 0,
  flip: false,
});

type Point = [x: number, y: number];

const heroOutline: Point[] = [
  [523, 0], [548, 0], [597, 209], [617, 210], [620, 221], [600, 227], [602, 244], [635, 242], [651, 307], [607, 320],
  [510, 342], [500, 340], [498, 400], [500, 446], [532, 571], [494, 614], [432, 608], [393, 470], [340, 604], [285, 598],
  [238, 545], [330, 425], [341, 386], [283, 427], [240, 402], [219, 352], [283, 317], [338, 284], [370, 291], [392, 287],
  [384, 281], [398, 211], [458, 197], [506, 235], [502, 262], [588, 245], [577, 228], [559, 229], [557, 215], [576, 211],
];

/** Parts of the golem's right side. The other side stands behind the hero in the picture, so it is mirrored. */
const golemParts: Point[][] = [
  [[620, 122], [709, 138], [716, 141], [716, 318], [620, 318]],
  [[712, 141], [786, 153], [790, 232], [798, 328], [716, 345]],
  [[624, 316], [716, 319], [722, 536], [628, 538]],
];
const golemHead: Point[] = [
  [536, 12], [546, 2], [646, 10], [668, 18], [672, 34], [672, 110], [664, 120], [558, 126], [536, 104],
];
const golemMiddle = 620;

function canvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const element = document.createElement('canvas');
  element.width = Math.round(width);
  element.height = Math.round(height);
  return [element, element.getContext('2d')!];
}

function trace(context: CanvasRenderingContext2D, points: Point[]): void {
  context.beginPath();
  points.forEach(([x, y], index) => (index ? context.lineTo(x, y) : context.moveTo(x, y)));
  context.closePath();
}

async function load(address: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = address;
  await image.decode();
  return image;
}

async function drawHero(): Promise<HTMLCanvasElement> {
  const image = await load(s5);
  const [element, context] = canvas(heroSize.width, heroSize.height);
  context.translate(-heroSize.left, 0);
  trace(context, heroOutline);
  context.clip();
  context.drawImage(image, 0, 0);
  return element;
}

async function drawGolem(): Promise<HTMLCanvasElement> {
  const image = await load(s2);
  const [element, context] = canvas(golemSize.width, golemSize.height);
  const half = golemSize.width / 2;
  for (const side of [1, -1]) {
    for (const part of golemParts) {
      context.save();
      context.translate(half, 0);
      context.scale(side, 1);
      context.translate(-golemMiddle, 0);
      trace(context, part);
      context.clip();
      context.filter = 'brightness(1.5)';
      context.drawImage(image, 0, 0);
      context.restore();
    }
  }
  context.translate(half - 604, 0);
  trace(context, golemHead);
  context.clip();
  context.filter = 'brightness(1.5)';
  context.drawImage(image, 0, 0);
  return element;
}

export const heroSize = { left: 219, width: 433, height: 615 };
export const golemSize = { width: 358, height: 540 };

/** Always the same numbers, so two screenshots can be compared. */
function numbers(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
}

function drawArena(): HTMLCanvasElement {
  const [element, context] = canvas(1600, 900);
  const random = numbers(7);
  const sky = context.createLinearGradient(0, 0, 0, 640);
  sky.addColorStop(0, '#2b1a2e');
  sky.addColorStop(0.7, '#5a2f3f');
  sky.addColorStop(1, '#b8603f');
  context.fillStyle = sky;
  context.fillRect(0, 0, 1600, 900);
  for (const [base, color, height] of [[600, '#4a2937', 190], [640, '#38202c', 120]] as const) {
    context.fillStyle = color;
    context.beginPath();
    context.moveTo(0, 900);
    for (let x = 0; x <= 1600; x += 80) context.lineTo(x, base - random() * height);
    context.lineTo(1600, 900);
    context.fill();
  }
  const ground = context.createLinearGradient(0, 640, 0, 900);
  ground.addColorStop(0, '#6a3a34');
  ground.addColorStop(1, '#2c1a1f');
  context.fillStyle = ground;
  context.fillRect(0, 640, 1600, 260);
  context.lineCap = 'round';
  context.shadowColor = '#ff9a3c';
  context.shadowBlur = 18;
  context.strokeStyle = '#ffd27a';
  for (let index = 0; index < 11; index += 1) {
    let x = random() * 1600;
    let y = 690 + random() * 180;
    context.lineWidth = 2 + random() * 4;
    context.beginPath();
    context.moveTo(x, y);
    for (let part = 0; part < 3; part += 1) {
      x += 40 + random() * 70;
      y += (random() - 0.5) * 34;
      context.lineTo(x, y);
    }
    context.stroke();
  }
  context.shadowBlur = 0;
  for (let index = 0; index < 16; index += 1) {
    const size = 24 + random() * 62;
    const x = index % 2 ? random() * 430 : 1170 + random() * 430;
    const y = 660 + random() * 90;
    context.fillStyle = ['#4d2f33', '#5d3a39', '#3b242a'][index % 3];
    context.beginPath();
    context.moveTo(x - size, y);
    context.lineTo(x - size * 0.6, y - size * 0.8);
    context.lineTo(x + size * 0.4, y - size);
    context.lineTo(x + size, y - size * 0.2);
    context.lineTo(x + size * 0.8, y);
    context.fill();
  }
  return element;
}

function drawGlow(): HTMLCanvasElement {
  const [element, context] = canvas(600, 600);
  const light = context.createRadialGradient(300, 300, 0, 300, 300, 300);
  light.addColorStop(0, 'rgb(255 190 110 / 0.95)');
  light.addColorStop(0.35, 'rgb(255 130 60 / 0.5)');
  light.addColorStop(1, 'rgb(255 110 40 / 0)');
  context.fillStyle = light;
  context.fillRect(0, 0, 600, 600);
  return element;
}

function drawSparks(): HTMLCanvasElement {
  const [element, context] = canvas(900, 600);
  const random = numbers(23);
  context.shadowColor = '#ff8a30';
  context.shadowBlur = 12;
  for (let index = 0; index < 46; index += 1) {
    context.fillStyle = random() > 0.5 ? '#ffe09a' : '#ffb04d';
    context.save();
    context.translate(20 + random() * 860, 20 + random() * 560);
    context.rotate(random() * Math.PI);
    context.fillRect(0, 0, 3 + random() * 14, 3 + random() * 3);
    context.restore();
  }
  return element;
}

/** Draws words as the engine does: the picture is as large as the letters. */
export function drawText(values: Pick<TextContent, 'text' | 'font' | 'bold' | 'size' | 'color'>): HTMLCanvasElement {
  const font = `${values.bold ? 700 : 400} ${values.size}px "${values.font}", sans-serif`;
  const [, ruler] = canvas(1, 1);
  ruler.font = font;
  const lines = values.text.split('\n');
  const width = Math.max(4, ...lines.map(line => ruler.measureText(line).width));
  const [element, context] = canvas(width + 8, lines.length * values.size * 1.12 + 8);
  context.font = font;
  context.fillStyle = values.color;
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  lines.forEach((line, index) => context.fillText(line, element.width / 2, 4 + values.size * 1.12 * (index + 0.5)));
  return element;
}

/** A picture the user would pick from a folder. */
function drawPicked(): HTMLCanvasElement {
  const [element, context] = canvas(420, 420);
  context.translate(210, 210);
  context.fillStyle = '#f2b53c';
  context.beginPath();
  for (let index = 0; index < 10; index += 1) {
    const reach = index % 2 ? 84 : 196;
    const angle = index * Math.PI / 5 - Math.PI / 2;
    context.lineTo(Math.cos(angle) * reach, Math.sin(angle) * reach);
  }
  context.fill();
  return element;
}

const files = new Map<string, Promise<HTMLCanvasElement>>();
const makers: Record<string, () => HTMLCanvasElement | Promise<HTMLCanvasElement>> = {
  'layers/hero.png': drawHero,
  'layers/golem.png': drawGolem,
  'layers/arena.png': drawArena,
  'layers/glow.png': drawGlow,
  'layers/sparks.png': drawSparks,
  'layers/picked.png': drawPicked,
};

/** The drawing behind a layer file, made once. */
export function layerFile(file: string): Promise<HTMLCanvasElement> {
  const known = files.get(file);
  if (known) return known;
  const maker = makers[file];
  const made = maker ? Promise.resolve(maker()) : Promise.reject(new Error('This picture is gone.'));
  files.set(file, made);
  return made;
}

let textCount = 0;

/** Draws the words to a new file and gives the content that points at it. */
export function textContent(values: Pick<TextContent, 'text' | 'font' | 'bold' | 'size' | 'color'>): TextContent {
  textCount += 1;
  const file = `layers/text-${textCount}.png`;
  const drawing = drawText(values);
  files.set(file, Promise.resolve(drawing));
  return {
    type: 'text',
    ...values,
    file,
    width: drawing.width,
    height: drawing.height,
  };
}

/** The drawing as a data URL, no larger than asked. */
export async function layerUrl(file: string, longSide?: number): Promise<string> {
  const drawing = await layerFile(file);
  const scale = Math.min(1, (longSide ?? Infinity) / Math.max(drawing.width, drawing.height));
  if (scale === 1) return drawing.toDataURL();
  const [small, context] = canvas(Math.max(1, drawing.width * scale), Math.max(1, drawing.height * scale));
  context.imageSmoothingQuality = 'high';
  context.drawImage(drawing, 0, 0, small.width, small.height);
  return small.toDataURL();
}
