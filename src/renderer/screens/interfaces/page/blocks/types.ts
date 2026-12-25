/**
 * What every block component of an interface page gets (docs/contracts/interface-pages.md, "Renderer"). The block
 * fills its parent (width and height 100%, or its content's height for controls, text and stats without `h`), draws
 * no frame and no title, and scrolls inside itself when it has more than fits. PageView mounts it only when every
 * data source it draws from has data (except `custom`), so a block never handles "nothing fetched yet".
 */
import type { PageBlock } from '../../../../protocol';
import type { PageModel } from '../model';

export interface BlockProps<Block extends PageBlock> {
  model: PageModel;
  /** Reactive: a new object when the definition file changes. */
  block: Block;
}
