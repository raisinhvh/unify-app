/** Small drawings the app's icon set does not have, in the same stroke. */
import type { JSX } from 'solid-js';

const drawings = {
  eye: [
    'M1.7 8C3 5.2 5.3 3.7 8 3.7S13 5.2 14.3 8C13 10.8 10.7 12.3 8 12.3S3 10.8 1.7 8Z',
    'M8 9.9A1.9 1.9 0 1 0 8 6.1A1.9 1.9 0 0 0 8 9.9Z',
  ],
  eyeOff: [
    'M6.3 4C6.8 3.8 7.4 3.7 8 3.7C10.7 3.7 13 5.2 14.3 8C13.9 8.9 13.3 9.7 12.7 10.3',
    'M4.3 5C3.2 5.7 2.3 6.7 1.7 8C3 10.8 5.3 12.3 8 12.3C9.1 12.3 10.1 12 11 11.6',
    'M2.7 2.7L13.3 13.3',
  ],
  undo: ['M5.7 3L2.7 6L5.7 9', 'M2.7 6H9.5C11.6 6 13.3 7.6 13.3 9.6S11.6 13.2 9.5 13.2H6.7'],
  redo: ['M10.3 3L13.3 6L10.3 9', 'M13.3 6H6.5C4.4 6 2.7 7.6 2.7 9.6S4.4 13.2 6.5 13.2H9.3'],
  cube: ['M8 1.9L13.3 4.9V11.1L8 14.1L2.7 11.1V4.9L8 1.9Z', 'M2.7 4.9L8 8L13.3 4.9', 'M8 8V14.1'],
  crop: ['M4.3 1.7V11.7H14.3', 'M1.7 4.3H11.7V14.3'],
  flip: ['M8 2V14', 'M5.7 4.3L2 11.7H5.7V4.3Z', 'M10.3 4.3L14 11.7H10.3V4.3Z'],
  play: ['M5 3.1V12.9L12.7 8L5 3.1Z'],
  pause: ['M5.3 3.3V12.7', 'M10.7 3.3V12.7'],
  split: ['M8 1.9V14.1', 'M5.7 4.5H2.3V11.5H5.7', 'M10.3 4.5H13.7V11.5H10.3'],
  duplicate: ['M5.7 5.7H13.3V13.3H5.7V5.7Z', 'M3.9 10.3H2.7V2.7H10.3V3.9'],
  trash: ['M2.7 4.3H13.3', 'M6 4.3V2.7H10V4.3', 'M4 4.3L4.6 13.3H11.4L12 4.3', 'M6.7 6.9V10.7', 'M9.3 6.9V10.7'],
  magnet: ['M3.3 2.7H6.1V8.3A1.9 1.9 0 0 0 9.9 8.3V2.7H12.7V8.3A4.7 4.7 0 0 1 3.3 8.3V2.7Z', 'M3.3 5.3H6.1', 'M9.9 5.3H12.7'],
  zoomIn: ['M7 11.7A4.7 4.7 0 1 0 7 2.3A4.7 4.7 0 0 0 7 11.7Z', 'M10.4 10.4L13.7 13.7', 'M5 7H9', 'M7 5V9'],
  zoomOut: ['M7 11.7A4.7 4.7 0 1 0 7 2.3A4.7 4.7 0 0 0 7 11.7Z', 'M10.4 10.4L13.7 13.7', 'M5 7H9'],
  fit: ['M2 3.3V12.7', 'M14 3.3V12.7', 'M4.3 8H11.7', 'M6.3 6L4.3 8L6.3 10', 'M9.7 6L11.7 8L9.7 10'],
  stages: ['M8 13.7A5.7 5.7 0 1 0 8 2.3A5.7 5.7 0 0 0 8 13.7Z', 'M8 4.9V8L10.3 9.5'],
  text: ['M3.3 4.7V3.3H12.7V4.7', 'M8 3.3V12.7', 'M6.3 12.7H9.7'],
  addFile: ['M13 7V13.3H3V2.7H8', 'M11.7 1.9V5.9', 'M9.7 3.9H13.7'],
  stop: ['M4.3 4.3H11.7V11.7H4.3V4.3Z'],
  sound: ['M2.3 6.3H4.7L7.7 3.7V12.3L4.7 9.7H2.3V6.3Z', 'M10.1 6.1C11 7.1 11 8.9 10.1 9.9', 'M12 4.3C13.9 6.3 13.9 9.7 12 11.7'],
} as const;

export type GlyphName = keyof typeof drawings;

export function Glyph(props: { name: GlyphName; size?: number }): JSX.Element {
  return (
    <svg
      class="icon"
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.25"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {drawings[props.name].map(d => <path d={d} />)}
    </svg>
  );
}

/** An icon button with one of these drawings. */
export function GlyphButton(props: {
  name: GlyphName;
  label: string;
  active?: boolean;
  disabled?: boolean;
  class?: string;
  onClick: () => void;
}): JSX.Element {
  return (
    <button
      type="button"
      class={`creative-glyph-button ${props.class ?? ''}`}
      classList={{ active: props.active }}
      aria-label={props.label}
      aria-pressed={props.active}
      title={props.label}
      disabled={props.disabled}
      onClick={event => {
        event.stopPropagation();
        props.onClick();
      }}
    >
      <Glyph name={props.name} />
    </button>
  );
}
