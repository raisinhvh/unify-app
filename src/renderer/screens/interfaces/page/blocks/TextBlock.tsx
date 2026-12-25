/**
 * A markdown block. Uses the chat's renderer, so raw HTML stays off and links open in the browser. File references
 * (`src/Units.luau:12`) open in the Files pane, in the page's project.
 */
import type { JSX } from 'solid-js';
import type { TextBlock as TextBlockData } from '../../../../protocol';
import { openFileReference, parseFileReference } from '../../../../shell/fileLinks';
import { handleMarkdownClick, renderMarkdown } from '../../../chats/markdown';
import { projectName } from '../../../chats/projects';
import type { BlockProps } from './types';
import '../../../chats/timeline.css';
import './textBlock.css';

export function TextBlock(props: BlockProps<TextBlockData>): JSX.Element {
  /** The chat's handler opens references in a chat's project; a page is not inside a chat. */
  const openChip = (target: EventTarget | null): boolean => {
    const chip = (target as HTMLElement).closest<HTMLElement>('code.file-ref');
    const reference = chip ? parseFileReference(chip.dataset.fileRef ?? chip.textContent ?? '') : undefined;
    if (!reference) {
      return false;
    }
    const path = props.model.project();
    openFileReference(reference, { name: projectName(path), path });
    return true;
  };
  const click = (event: MouseEvent) => {
    if (openChip(event.target)) {
      event.preventDefault();
    } else {
      handleMarkdownClick(event);
    }
  };
  const keyDown = (event: KeyboardEvent) => {
    if ((event.key === 'Enter' || event.key === ' ') && openChip(event.target)) {
      event.preventDefault();
    }
  };
  return (
    <div
      class="markdown text-block type-body"
      innerHTML={renderMarkdown(props.block.text)}
      onClick={click}
      onKeyDown={keyDown}
    />
  );
}
