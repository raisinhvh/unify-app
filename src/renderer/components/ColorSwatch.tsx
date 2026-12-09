/**
 * <ColorSwatch value="#ff8800" onInput={setColour} onCommit={save} label="Glow colour" />
 * A 20px swatch that opens the system colour picker, plus the hex as an editable field beside it.
 *
 *   - Picking: the native input sits invisibly over the swatch, so a click opens the OS picker; its live `input`
 *     events go to `onInput` and the closing `change` to `onCommit`.
 *   - Typing: `#rgb`, `rgb`, `#rrggbb` or `rrggbb`; each valid value goes to `onInput`, Enter or blur commits it
 *     (normalised to lowercase `#rrggbb`), Escape or an invalid entry restores the current value.
 *   - The swatch presses like any button (motion/press); its colour changes at once (it is the readout).
 *
 * Styles are inline (theme tokens) so the primitive carries no stylesheet of its own.
 */
import { createEffect, createSignal, on, type JSX } from 'solid-js';
import { pressable } from '../motion';

export interface ColorSwatchProps {
  /** `#rrggbb`. */
  value: string;
  onInput: (value: string) => void;
  onCommit?: (value: string) => void;
  /** True while the hex field is being edited or the picker is open. */
  onActiveChange?: (active: boolean) => void;
  label?: string;
  disabled?: boolean;
}

/** `#abc`, `abc`, `#aabbcc` or `aabbcc` → `#aabbcc`; anything else → undefined. */
export function normalizeHex(text: string): string | undefined {
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim());
  if (!match) return undefined;
  const digits = match[1].toLowerCase();
  if (digits.length === 6) return `#${digits}`;
  return `#${digits[0]}${digits[0]}${digits[1]}${digits[1]}${digits[2]}${digits[2]}`;
}

export function ColorSwatch(props: ColorSwatchProps): JSX.Element {
  const [text, setText] = createSignal(props.value);
  const [editing, setEditing] = createSignal(false);
  let picking = false;

  // Follow the value unless the user is typing in the field.
  createEffect(on(() => props.value, value => {
    if (!editing()) setText(value);
  }));

  const setActive = (active: boolean) => props.onActiveChange?.(active);

  const commitText = () => {
    const parsed = normalizeHex(text());
    if (parsed) {
      setText(parsed);
      if (parsed !== props.value) props.onInput(parsed);
      props.onCommit?.(parsed);
    } else {
      setText(props.value);
    }
  };

  return (
    <span
      class="color-swatch"
      style={{
        display: 'inline-flex',
        'align-items': 'center',
        gap: '8px',
        'min-width': '0',
      }}
    >
      <span
        ref={element => pressable(element, 0.9)}
        style={{
          position: 'relative',
          display: 'inline-block',
          flex: 'none',
          width: '20px',
          height: '20px',
          'border-radius': 'var(--radius-small)',
          border: 'var(--line-box)',
          background: props.value,
          'box-sizing': 'border-box',
          opacity: props.disabled ? 0.45 : 1,
        }}
      >
        <input
          type="color"
          aria-label={props.label ? `${props.label} picker` : 'Colour picker'}
          value={props.value}
          disabled={props.disabled}
          onFocus={() => {
            picking = true;
            setActive(true);
          }}
          onBlur={() => {
            if (!picking) return;
            picking = false;
            setActive(false);
          }}
          onInput={event => {
            const parsed = normalizeHex(event.currentTarget.value);
            if (parsed) props.onInput(parsed);
          }}
          onChange={event => {
            const parsed = normalizeHex(event.currentTarget.value);
            if (parsed) props.onCommit?.(parsed);
          }}
          style={{
            position: 'absolute',
            inset: '0',
            width: '100%',
            height: '100%',
            margin: '0',
            padding: '0',
            border: 'none',
            opacity: '0',
            cursor: props.disabled ? 'default' : 'pointer',
          }}
        />
      </span>
      <input
        type="text"
        spellcheck={false}
        maxLength={7}
        aria-label={props.label ? `${props.label} hex` : 'Hex colour'}
        value={text()}
        disabled={props.disabled}
        onFocus={() => {
          setEditing(true);
          setActive(true);
        }}
        onBlur={() => {
          commitText();
          setEditing(false);
          setActive(false);
        }}
        onInput={event => {
          const next = event.currentTarget.value;
          setText(next);
          const parsed = normalizeHex(next);
          if (parsed && parsed !== props.value) props.onInput(parsed);
        }}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commitText();
          } else if (event.key === 'Escape') {
            event.preventDefault();
            setText(props.value);
            event.currentTarget.blur();
          }
        }}
        style={{
          'box-sizing': 'border-box',
          width: '76px',
          height: '26px',
          margin: '0',
          padding: '0 8px',
          color: editing() ? 'var(--text)' : 'inherit',
          background: 'var(--bg)',
          border: 'var(--line-box)',
          'border-color': editing() ? 'var(--text3)' : undefined,
          'border-radius': 'var(--radius-control)',
          'box-shadow': 'var(--shadow-control)',
          outline: 'none',
          'font-family': 'var(--font-mono)',
          'font-size': 'calc(12px * var(--text-scale, 1))',
          'font-variant-numeric': 'tabular-nums',
        }}
      />
    </span>
  );
}
