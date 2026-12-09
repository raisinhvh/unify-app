/**
 * The few phone-only icons the desktop icon set has no match for (inbox tab, QR, link, bell), drawn the same way:
 * 16-unit grid, 1.25 stroke, round caps, currentColor.
 */
import type { JSX } from 'solid-js';

const paths = {
  inbox: 'M2.5 9.5 4.2 3.8a1 1 0 0 1 1-.8h5.6a1 1 0 0 1 1 .8l1.7 5.7v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 9.5h3.2l.8 1.5h3l.8-1.5h3.2',
  qr: 'M2.5 2.5h4v4h-4zM9.5 2.5h4v4h-4zM2.5 9.5h4v4h-4zM9.5 9.5h1.5v1.5M13.5 9.5v1.5M9.5 13.5h4M11.5 11.5v2',
  link: 'M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.1-2.1a2.6 2.6 0 0 0-3.7-3.7l-.6.6M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.4 8.9a2.6 2.6 0 0 0 3.7 3.7l.6-.6',
  bell: 'M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.6 14a1.5 1.5 0 0 0 2.8 0',
} as const;

export type GlyphName = keyof typeof paths;

export function Glyph(props: { name: GlyphName; size?: number }): JSX.Element {
  return (
    <svg
      class="glyph"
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
      <path d={paths[props.name]} />
    </svg>
  );
}
