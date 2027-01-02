/** What went wrong, or what just happened, as a line under the header. It takes as many lines as it needs. */
import { createEffect, createSignal, Show, type JSX } from 'solid-js';
import { Button, IconButton } from '../../../../renderer/components';
import type { NoticeData } from '../../../../renderer/components/Notice';
import { Collapse } from '../../../../renderer/motion';
import { notice, setNotice } from '../../../../renderer/screens/creatives/state';

export function PhoneNotice(): JSX.Element {
  /** Kept so the words stay while the line folds away. */
  const [shown, setShown] = createSignal<NoticeData>();
  createEffect(() => {
    const current = notice();
    if (current) setShown(current);
  });
  return (
    <Collapse open={!!notice()}>
      <div class="phone-creative-notice" data-tone={shown()?.tone} role="status">
        <span class="phone-creative-notice-text">{shown()?.message}</span>
        <Show when={shown()?.action}>
          {action => (
            <Button class="phone-creative-notice-action" onClick={() => action().run()}>
              {action().label}
            </Button>
          )}
        </Show>
        <IconButton icon="close" label="Dismiss" class="phone-creative-tap" onClick={() => setNotice(undefined)} />
      </div>
    </Collapse>
  );
}
