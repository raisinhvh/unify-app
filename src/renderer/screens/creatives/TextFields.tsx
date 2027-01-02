/** The words of a text layer and how they look. The letters are drawn by the engine, so they follow a moment later. */
import { createEffect, createSignal, on, type JSX } from 'solid-js';
import { MAX_TEXT, type TextContent } from '@engine/creatives/picture';
import { Button, ColorSwatch } from '../../components';
import { changeText, flush, setWriting, writing } from './editor';
import { NumberField } from './NumberField';
import { QuietMenu } from './QuietMenu';

/** Bold, readable faces that come with Windows. The agent may use others; then that one is in the list too. */
const fonts = [
  'Arial',
  'Arial Black',
  'Bahnschrift',
  'Comic Sans MS',
  'Franklin Gothic Medium',
  'Georgia',
  'Impact',
  'Segoe UI',
  'Segoe UI Black',
  'Trebuchet MS',
  'Verdana',
];

export function TextFields(props: { layer: string; content: TextContent }): JSX.Element {
  let field!: HTMLTextAreaElement;
  const [words, setWords] = createSignal(props.content.text);
  const [typing, setTyping] = createSignal(false);
  const [fontAnchor, setFontAnchor] = createSignal<HTMLElement>();
  const [choosing, setChoosing] = createSignal(false);
  const list = () => (fonts.includes(props.content.font) ? fonts : [props.content.font, ...fonts]);

  createEffect(on(() => props.content.text, next => {
    if (!typing()) setWords(next);
  }));
  // After the settings have opened, so that the browser does not scroll to a place that is still moving.
  createEffect(on(writing, id => {
    if (id !== props.layer) return;
    setWriting(undefined);
    queueMicrotask(() => {
      field.focus({ preventScroll: true });
      field.select();
    });
  }));

  return (
    <div class="creative-words">
      <textarea
        ref={field}
        class="creative-words-input type-body"
        rows={2}
        maxLength={MAX_TEXT}
        aria-label="Words"
        spellcheck={false}
        value={words()}
        onFocus={() => setTyping(true)}
        onInput={event => {
          setWords(event.currentTarget.value);
          changeText(props.layer, { text: event.currentTarget.value });
        }}
        onBlur={() => {
          flush();
          setTyping(false);
          if (!words().trim()) setWords(props.content.text);
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
      />
      <div class="creative-words-row">
        <Button
          ref={setFontAnchor}
          variant="secondary"
          class="creative-font"
          trailingIcon="chevron"
          aria-haspopup="menu"
          aria-expanded={choosing()}
          onClick={() => setChoosing(!choosing())}
        >
          <span class="creative-ellipsis">{props.content.font}</span>
        </Button>
        <Button
          variant="secondary"
          class={`creative-bold ${props.content.bold ? 'active' : ''}`}
          aria-pressed={props.content.bold}
          onClick={() => changeText(props.layer, { bold: !props.content.bold }, true)}
        >
          Bold
        </Button>
        <QuietMenu
          anchor={fontAnchor()}
          open={choosing()}
          choices
          items={list().map(font => ({
            label: font,
            checked: font === props.content.font,
            style: { 'font-family': `"${font}"` },
            run: () => changeText(props.layer, { font }, true),
          }))}
          onClose={() => setChoosing(false)}
        />
      </div>
      <div class="creative-words-row">
        <ColorSwatch
          value={props.content.color}
          label="Text colour"
          onInput={color => changeText(props.layer, { color })}
          onCommit={color => changeText(props.layer, { color }, true)}
        />
        <NumberField
          label="Text size"
          letter="Size"
          value={props.content.size}
          min={4}
          max={2000}
          onPull={size => changeText(props.layer, { size })}
          onCommit={size => changeText(props.layer, { size })}
        />
      </div>
    </div>
  );
}
