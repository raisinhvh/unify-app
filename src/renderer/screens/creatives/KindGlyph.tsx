/** Small line drawings that tell project files apart in the "@" menu. */
import type { JSX } from 'solid-js';
import type { CreativeAssetKind } from '@engine/creatives/types';

const paths: Record<CreativeAssetKind, string> = {
  model: 'M8 2 L13.5 5 V11 L8 14 L2.5 11 V5 Z M2.5 5 L8 8 L13.5 5 M8 8 V14',
  image: 'M2.5 3.5 H13.5 V12.5 H2.5 Z M2.5 11 L6.5 7.5 L9 9.5 L11 8 L13.5 10.5',
  audio: 'M3 6.5 V9.5 M6 4 V12 M9 5.5 V10.5 M12 3 V13',
  video: 'M2.5 3.5 H13.5 V12.5 H2.5 Z M6.75 6 L10 8 L6.75 10 Z',
  animation: 'M3 12.5 C5 12.5 5.5 3.5 8 3.5 C10.5 3.5 11 12.5 13 12.5',
};

export function KindGlyph(props: { kind: CreativeAssetKind }): JSX.Element {
  return (
    <span class="creative-kind-glyph" aria-hidden="true">
      <svg
        viewBox="0 0 16 16"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.2"
        stroke-linejoin="round"
        stroke-linecap="round"
      >
        <path d={paths[props.kind]} />
      </svg>
    </span>
  );
}
