/** What went wrong, or what just happened, as a line under the header. It takes as many lines as it needs. */
import { createEffect, createSignal, Show, type JSX } from 'solid-js';
import { Button, IconButton } from '../../../../renderer/components';
import type { NoticeData } from '../../../../renderer/components/Notice';
import { Collapse } from '../../../../renderer/motion';
import { notice, setNotice } from '../../../../renderer/screens/scheduler/state';

export function SchedulerNotice(): JSX.Element {
  /** Kept so the words stay while the line folds away. */
  const [shown, setShown] = createSignal<NoticeData>();
  createEffect(() => {
    const current = notice();
    if (current) setShown(current);
  });
  return (
    <Collapse open={!!notice()}>
      <div class="phone-scheduler-notice" data-tone={shown()?.tone} role="status">
        <span class="phone-scheduler-notice-text">{shown()?.message}</span>
        <Show when={shown()?.action}>
          {action => (
            <Button class="phone-scheduler-notice-action" onClick={() => action().run()}>
              {action().label}
            </Button>
          )}
        </Show>
        <IconButton icon="close" label="Dismiss" class="phone-scheduler-tap" onClick={() => setNotice(undefined)} />
      </div>
    </Collapse>
  );
}
