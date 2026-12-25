/**
 * A tooltip that only shows while it has something to add: the whole text of a cell or value that was cut.
 *
 *   ref={element => cutTooltip(element, () => (isCut() ? text() : undefined))}
 */
import { tooltip } from '../../../../components';

export function cutTooltip(element: HTMLElement, text: () => string | undefined): void {
  // Added before the tooltip's own listener, so it can keep that one from running.
  element.addEventListener('pointerenter', event => {
    if (!text()) {
      event.stopImmediatePropagation();
    }
  });
  tooltip(element, () => text() ?? '', { rich: false });
}
