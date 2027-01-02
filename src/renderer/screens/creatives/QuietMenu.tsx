/** A short list of things to do or to choose from. It fades in beside its button and never changes size. */
import { For, type JSX } from 'solid-js';
import { Icon, Popover } from '../../components';
import '../../components/menu.css';

export interface QuietMenuItem {
  label: string;
  run: () => void;
  checked?: boolean;
  danger?: boolean;
  disabled?: boolean;
  style?: JSX.CSSProperties;
}

export function QuietMenu(props: {
  anchor: HTMLElement | undefined;
  open: boolean;
  items: QuietMenuItem[];
  /** Keeps room for the check in front of every row. */
  choices?: boolean;
  onClose: () => void;
}): JSX.Element {
  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLElement }) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];
    const index = items.indexOf(document.activeElement as HTMLElement);
    items[(index + step + items.length) % items.length]?.focus();
  };
  return (
    <Popover
      anchor={props.anchor}
      open={props.open}
      onClose={() => props.onClose()}
      placement="bottom-start"
      motion="fade"
      ref={element => queueMicrotask(() => {
        const first = element.querySelector<HTMLElement>('[aria-checked="true"]') ?? element.querySelector('button');
        first?.focus({ preventScroll: true });
      })}
    >
      <div class="menu creative-quiet-menu" role="menu" onKeyDown={onKeyDown}>
        <For each={props.items}>
          {item => (
            <button
              type="button"
              class="menu-item creative-menu-item"
              classList={{ danger: item.danger }}
              role={props.choices ? 'menuitemradio' : 'menuitem'}
              aria-checked={props.choices ? !!item.checked : undefined}
              disabled={item.disabled}
              style={item.style}
              onClick={() => {
                props.onClose();
                item.run();
              }}
            >
              {props.choices && <span class="menu-check">{item.checked && <Icon name="check" size={14} />}</span>}
              {item.label}
            </button>
          )}
        </For>
      </div>
    </Popover>
  );
}
