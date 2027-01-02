/** Dev only: a grey scene with two box figures, standing in for the shots of the 3D scene. */
import type { SceneSubject } from '@engine/creatives/types';

/** Where the two stand, 0..1 of the picture, and how far their arms are up, in degrees. */
export interface ClayPose {
  hero: number;
  heroArm: number;
  golem: number;
  golemArm: number;
  light: number;
}

export const clayPoses: ClayPose[] = [
  { hero: 0.34, heroArm: 20, golem: 0.62, golemArm: 15, light: 0.4 },
  { hero: 0.34, heroArm: 20, golem: 0.68, golemArm: 115, light: 0.4 },
  { hero: 0.27, heroArm: 130, golem: 0.68, golemArm: 115, light: 0.7 },
  { hero: 0.34, heroArm: 20, golem: 0.62, golemArm: 15, light: 0.7 },
];

export function between(from: ClayPose, to: ClayPose, share: number): ClayPose {
  const eased = share * share * (3 - 2 * share);
  const mix = (key: keyof ClayPose) => from[key] + (to[key] - from[key]) * eased;
  return {
    hero: mix('hero'),
    heroArm: mix('heroArm'),
    golem: mix('golem'),
    golemArm: mix('golemArm'),
    light: mix('light'),
  };
}

const heroTall = 0.46;
const golemTall = 0.82;

function shade(color: [number, number, number], light: number): string {
  return `rgb(${color.map(part => Math.round(part * light)).join(' ')})`;
}

/** A box with a lit front, a darker side and a light top. */
function box(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  color: [number, number, number],
  light: number,
): void {
  const depth = Math.min(width, height) * 0.22;
  context.fillStyle = shade(color, light * 0.6);
  context.beginPath();
  context.moveTo(x + width, y);
  context.lineTo(x + width + depth, y - depth);
  context.lineTo(x + width + depth, y + height - depth);
  context.lineTo(x + width, y + height);
  context.fill();
  context.fillStyle = shade(color, light * 1.25);
  context.beginPath();
  context.moveTo(x, y);
  context.lineTo(x + depth, y - depth);
  context.lineTo(x + width + depth, y - depth);
  context.lineTo(x + width, y);
  context.fill();
  context.fillStyle = shade(color, light);
  context.fillRect(x, y, width, height);
}

function figure(
  context: CanvasRenderingContext2D,
  middle: number,
  floor: number,
  tall: number,
  arm: number,
  color: [number, number, number],
  light: number,
): void {
  const unit = tall / 10;
  const limb = (x: number, turn: number) => {
    context.save();
    context.translate(x, floor - unit * 7.6);
    context.rotate(turn * Math.PI / 180);
    box(context, -unit * 0.75, 0, unit * 1.5, unit * 4, color, light * 0.92);
    context.restore();
  };
  context.fillStyle = 'rgb(0 0 0 / 0.25)';
  context.beginPath();
  context.ellipse(middle, floor, unit * 3.4, unit * 0.6, 0, 0, Math.PI * 2);
  context.fill();
  limb(middle + unit * 2.6, -arm * 0.4);
  box(context, middle - unit * 1.7, floor - unit * 4, unit * 1.6, unit * 4, color, light * 0.85);
  box(context, middle + unit * 0.1, floor - unit * 4, unit * 1.6, unit * 4, color, light * 0.85);
  box(context, middle - unit * 1.8, floor - unit * 7.8, unit * 3.6, unit * 3.8, color, light);
  box(context, middle - unit, floor - unit * 10, unit * 2, unit * 2, color, light * 1.05);
  limb(middle - unit * 2.6, arm);
}

export function drawClay(pose: ClayPose, width: number, height: number): HTMLCanvasElement {
  const element = document.createElement('canvas');
  element.width = width;
  element.height = height;
  const context = element.getContext('2d')!;
  const back = context.createLinearGradient(0, 0, 0, height);
  back.addColorStop(0, '#77736f');
  back.addColorStop(0.66, '#9a948d');
  back.addColorStop(0.661, '#5f5a55');
  back.addColorStop(1, '#45413d');
  context.fillStyle = back;
  context.fillRect(0, 0, width, height);
  const reach = Math.min(width, height * 1.4);
  const light = 0.75 + pose.light * 0.35;
  figure(context, width * pose.golem, height * 0.9, reach * golemTall * 0.62, pose.golemArm, [150, 138, 130], light);
  figure(context, width * pose.hero, height * 0.95, reach * heroTall * 0.62, pose.heroArm, [188, 180, 170], light);
  return element;
}

export function claySubjects(pose: ClayPose, format: { width: number; height: number }): SceneSubject[] {
  const reach = Math.min(format.width, format.height * 1.4) * 0.62;
  const around = (middle: number, floor: number, tall: number) => ({
    x: middle - tall * 0.42 / format.width,
    y: floor - tall * 1.04 / format.height,
    width: tall * 0.84 / format.width,
    height: tall * 1.06 / format.height,
  });
  return [
    { name: 'Hero', box: around(pose.hero, 0.95, reach * heroTall), backdrop: false },
    { name: 'Golem', box: around(pose.golem, 0.9, reach * golemTall), backdrop: false },
    { name: 'Floor', backdrop: true },
  ];
}
