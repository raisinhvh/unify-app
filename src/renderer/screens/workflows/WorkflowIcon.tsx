/**
 * The workflow glyph from Figma 28 (tree rows): two steps joined by a connector. Local to the screen because the
 * shared icon set has no workflow icon; same 16px grid, 1.2 stroke and currentColor as components/icons.ts.
 */
import type { JSX } from 'solid-js';

export function WorkflowIcon(props: { size?: number; class?: string }): JSX.Element {
  const size = () => props.size ?? 16;
  return (
    <svg
      class={props.class}
      width={size()}
      height={size()}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <rect x="2" y="2" width="5" height="5" rx="1.2" />
      <rect x="9" y="9" width="5" height="5" rx="1.2" />
      <path d="M4.5 7V9.5C4.5 10.6046 5.39543 11.5 6.5 11.5H9" />
    </svg>
  );
}
