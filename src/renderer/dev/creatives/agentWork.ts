/** Dev only: what the mock agent does, one entry every few seconds, over and over. The second half takes the first back. */
import { newLayer, type Effect, type Picture, type PictureChange } from '@engine/creatives/picture';
import { effect, words } from './fightPicture';
import { placed, textContent } from './layers';

interface AgentWork {
  /** Said while it is being worked on. */
  now: string;
  /** Said when it is done. */
  label: string;
  changes: (picture: Picture) => PictureChange[];
  /** Works in the 3D scene instead, on these subjects. */
  scene?: string[];
}

const layerOf = (picture: Picture, id: string) => picture.layers.find(layer => layer.id === id);

/** The same effect with other numbers, or nothing when the user took it away. */
function adjust(picture: Picture, layer: string, id: string, values: Record<string, number>): PictureChange[] {
  const current: Effect | undefined = layerOf(picture, layer)?.effects.find(item => item.id === id);
  return current ? [{ do: 'effect', layer, effect: { ...current, values: { ...current.values, ...values } } }] : [];
}

const none = (): PictureChange[] => [];

export const agentWork: AgentWork[] = [
  {
    now: 'Making Hero stand out',
    label: 'Raised the saturation of Hero',
    changes: picture => adjust(picture, 'hero', 'hero-color', { saturation: 1.6, exposure: 0.25 }),
  },
  {
    now: 'Making Golem lean in',
    label: 'Moved and turned Golem',
    changes: () => [{ do: 'set', layer: 'golem', values: { placement: { x: 1180, y: 470, rotation: -9 } } }],
  },
  {
    now: 'Posing Golem in the 3D scene',
    label: 'Raised the arm of Golem',
    changes: none,
    scene: ['Golem'],
  },
  {
    now: 'Adding sparks',
    label: 'Added Sparks',
    changes: picture => {
      const sparks = newLayer('sparks', 'Sparks', {
        type: 'image',
        file: 'layers/sparks.png',
        width: 900,
        height: 600,
      }, placed(960, 420, 1700, 1130));
      sparks.blend = 'screen';
      return layerOf(picture, 'sparks') ? [] : [{ do: 'add', layer: sparks }];
    },
  },
  {
    now: 'Trying shorter words',
    label: 'Changed the words',
    changes: () => [{ do: 'content', layer: 'title', content: textContent({ ...words, text: 'TOO BIG!', size: 230 }) }],
  },
  {
    now: 'Separating Hero from the background',
    label: 'Put an outline on Hero',
    changes: () => [{ do: 'effect', layer: 'hero', effect: effect('hero-outline', 'outline', { size: 9 }, '#ffffff') }],
  },
  {
    now: 'Posing Hero in the 3D scene',
    label: 'Moved Hero into the swing',
    changes: none,
    scene: ['Hero'],
  },
  {
    now: 'Finishing the whole picture',
    label: 'Added grain to the whole picture',
    changes: () => [{ do: 'effect', effect: effect('whole-grain', 'grain') }],
  },
  {
    now: 'Calming the colours',
    label: 'Took the saturation of Hero back a little',
    changes: picture => [
      ...adjust(picture, 'hero', 'hero-color', { saturation: 1, exposure: 0 }),
      { do: 'removeEffect', layer: 'hero', effect: 'hero-outline' },
    ],
  },
  {
    now: 'Straightening Golem',
    label: 'Put Golem back upright',
    changes: () => [{ do: 'set', layer: 'golem', values: { placement: { x: 1290, y: 520, rotation: 0 } } }],
  },
  {
    now: 'Resetting the scene',
    label: 'Put both back in place',
    changes: none,
    scene: ['Hero', 'Golem'],
  },
  {
    now: 'Cleaning up',
    label: 'Took the sparks and the grain away',
    changes: () => [
      { do: 'remove', layer: 'sparks' },
      { do: 'removeEffect', effect: 'whole-grain' },
      { do: 'content', layer: 'title', content: textContent(words) },
    ],
  },
];
