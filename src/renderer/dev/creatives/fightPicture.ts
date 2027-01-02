/** Dev only: the layered picture the mock agent works on. */
import { EFFECTS, emptyPicture, newLayer, type Effect, type EffectType, type Picture } from '@engine/creatives/picture';
import { cutScale, golemSize, heroSize, placed, textContent } from './layers';

export function effect(id: string, type: EffectType, values: Record<string, number> = {}, color?: string): Effect {
  const spec = EFFECTS[type];
  return {
    id,
    type,
    on: true,
    values: {
      ...Object.fromEntries(Object.entries(spec.fields).map(([key, field]) => [key, field.start])),
      ...values,
    },
    ...(spec.color ? { color: color ?? spec.color } : {}),
  };
}

export const words = {
  text: '50X BIGGER',
  font: 'Arial Black',
  bold: true,
  size: 190,
  color: '#fff3d6',
};

export function fightPicture(): Picture {
  const picture = emptyPicture();
  const image = (name: string, width: number, height: number) => ({
    type: 'image' as const,
    file: `layers/${name}.png`,
    width,
    height,
  });
  const arena = newLayer('arena', 'Arena', image('arena', 1600, 900), placed(960, 540, 1920, 1080));
  arena.effects.push(effect('arena-blur', 'blur', { radius: 5 }));

  const glow = newLayer('glow', 'Warm glow', image('glow', 600, 600), placed(1290, 560, 1300, 1300));
  glow.blend = 'screen';
  glow.opacity = 0.8;

  const golemScale = cutScale * 1.16;
  const golem = newLayer('golem', 'Golem', image('golem', golemSize.width, golemSize.height), placed(1290, 520, golemSize.width * golemScale, golemSize.height * golemScale));
  golem.effects.push(
    effect('golem-color', 'color', { temperature: 0.25, contrast: 1.15 }),
    effect('golem-shadow', 'shadow'),
  );

  const hero = newLayer('hero', 'Hero', image('hero', heroSize.width, heroSize.height), placed(560, 560, heroSize.width * 1.6, heroSize.height * 1.6));
  hero.effects.push(effect('hero-color', 'color', { contrast: 1.05 }));

  const content = textContent(words);
  const title = newLayer('title', 'Title', content, placed(960, 950, content.width, content.height));
  title.effects.push(effect('title-outline', 'outline', { size: 10 }, '#2a1420'));

  picture.layers.push(arena, glow, golem, hero, title);
  picture.effects.push(effect('whole-vignette', 'vignette'));
  return picture;
}
