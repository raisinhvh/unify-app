/**
 * What a layer is, small: its picture on a checker, its colour, a letter in the colour of its text, a picture out of its
 * recording, or a note for a sound.
 */
import { createEffect, createSignal, Match, Switch, type JSX } from 'solid-js';
import type { Layer } from '@engine/creatives/picture';
import type { MediaInfo } from '@engine/creatives/types';
import { createImage } from './images';
import { thumbSource } from './hitTest';
import { fileUrl, mediaInfo } from './making';

export function LayerThumb(props: { creative: string; layer: Layer }): JSX.Element {
  const url = createImage(() => {
    const { content } = props.layer;
    return content.type === 'image' ? thumbSource(props.creative, content.file) : undefined;
  });
  const fill = () => {
    const { content } = props.layer;
    if (content.type !== 'fill') return undefined;
    return content.to ? `linear-gradient(${180 + content.angle}deg, ${content.color}, ${content.to})` : content.color;
  };
  const [strip, setStrip] = createSignal<MediaInfo['strip']>();
  createEffect(() => {
    const { content } = props.layer;
    if (content.type !== 'video') return setStrip(undefined);
    mediaInfo(props.creative, content.file).then(info => setStrip(info.strip), () => undefined);
  });
  /** The small picture from a third into the recording, filling the thumbnail's 46 by 30. */
  const picture = (): JSX.CSSProperties | undefined => {
    const current = strip();
    if (!current) return undefined;
    const wide = 30 * current.width / current.height;
    const index = Math.floor((current.count - 1) / 3);
    return {
      width: '100%',
      height: '100%',
      'background-image': `url("${fileUrl(props.creative, current.file)}")`,
      'background-size': `${current.count * wide}px 30px`,
      'background-position': `${(46 - wide) / 2 - index * wide}px 0`,
    };
  };
  const textColor = () => (props.layer.content.type === 'text' ? props.layer.content.color : undefined);
  return (
    <span
      class="creative-thumb"
      classList={{ checker: props.layer.content.type === 'image' }}
      aria-hidden="true"
    >
      <Switch>
        <Match when={fill()}>
          {background => <span class="creative-thumb-fill" style={{ background: background() }} />}
        </Match>
        <Match when={textColor()}>
          {color => <span class="creative-thumb-letter" style={{ color: color() }}>T</span>}
        </Match>
        <Match when={picture()}>
          {style => <span style={style()} />}
        </Match>
        <Match when={props.layer.content.type === 'audio'}>
          <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" style={{ opacity: 0.55 }}>
            <path d="M6 12.5V3.5l7-1.5v9" />
            <circle cx="4.25" cy="12.5" r="1.75" />
            <circle cx="11.25" cy="11" r="1.75" />
          </svg>
        </Match>
        <Match when={url()}>
          <img src={url()} alt="" draggable={false} style={{ transform: props.layer.placement.flip ? 'scaleX(-1)' : undefined }} />
        </Match>
      </Switch>
    </span>
  );
}
