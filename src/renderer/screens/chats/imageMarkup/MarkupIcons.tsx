/** Icons only the drawing toolbar uses, in the app set's style (16px, 1.333 round strokes, currentColor). */
import type { JSX } from 'solid-js';

function StrokeIcon(props: { shape: string; width?: number }): JSX.Element {
  return (
    <svg
      class="icon"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
    >
      <path
        d={props.shape}
        stroke="currentColor"
        stroke-width={props.width ?? 1.33333}
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  );
}

export function ArrowIcon(): JSX.Element {
  return <StrokeIcon shape="M3.33 12.67L12.67 3.33M6.67 3.33H12.67V9.33" />;
}

export function RectangleIcon(): JSX.Element {
  return <StrokeIcon shape="M2.67 3.67H13.33V12.33H2.67V3.67Z" />;
}

export function UndoIcon(): JSX.Element {
  return <StrokeIcon shape="M5.67 2.67L2.67 5.67L5.67 8.67M2.67 5.67H9.67C11.69 5.67 13.33 7.31 13.33 9.33C13.33 11.36 11.69 13 9.67 13H6.67" />;
}

export function RedoIcon(): JSX.Element {
  return <StrokeIcon shape="M10.33 2.67L13.33 5.67L10.33 8.67M13.33 5.67H6.33C4.31 5.67 2.67 7.31 2.67 9.33C2.67 11.36 4.31 13 6.33 13H9.33" />;
}

/** A short line as thick as the size it picks. */
export function LineSizeIcon(props: { width: number }): JSX.Element {
  return (
    <StrokeIcon
      shape="M4 12L12 4"
      width={props.width}
    />
  );
}
