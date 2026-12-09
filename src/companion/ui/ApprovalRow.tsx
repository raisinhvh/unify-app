/**
 * The desktop chat's approval row (screens/chats/Timeline.tsx ApprovalRow, which is not exported), with the same
 * markup, classes and posts: Allow / Always allow (only when `canAlwaysAllow`) / Deny. Used outside a chat
 * (Inbox); inside a chat the Timeline draws its own.
 */
import { Match, Show, Switch, type JSX } from 'solid-js';
import { post } from '../../renderer/bridge';
import { Button, Icon, Loader } from '../../renderer/components';
import { Collapse } from '../../renderer/motion';
import type { PendingApproval } from '../nav';

export function ApprovalRow(props: { item: PendingApproval; disabled?: boolean }): JSX.Element {
  const id = () => props.item.id.slice('approval:'.length);
  const pending = () => props.item.status === 'pending';
  return (
    <div class="feed-entry interrupt-row approval-row" classList={{ [`approval-${props.item.status}`]: true }}>
      <div class="interrupt-title">
        <Switch>
          <Match when={pending()}>
            <Loader id="knock" size={12} />
          </Match>
          <Match when={props.item.status === 'allowed'}>
            <Icon name="check" size={12} />
          </Match>
          <Match when={props.item.status === 'rejected'}>
            <Icon name="close" size={12} />
          </Match>
        </Switch>
        <span>{pending() ? props.item.title : props.item.status === 'allowed' ? 'Allowed' : 'Rejected'}</span>
      </div>
      <pre class="approval-detail type-mono">{props.item.detail}</pre>
      <Collapse open={pending()}>
        <div class="interrupt-actions">
          <Button variant="primary" disabled={props.disabled} onClick={() => post({ type: 'approvalResponse', id: id(), allow: true })}>
            Allow
          </Button>
          <Show when={props.item.canAlwaysAllow}>
            <Button
              variant="text"
              disabled={props.disabled}
              onClick={() => post({ type: 'approvalResponse', id: id(), allow: true, always: true })}
            >
              Always allow
            </Button>
          </Show>
          <Button variant="secondary" disabled={props.disabled} onClick={() => post({ type: 'approvalResponse', id: id(), allow: false })}>
            Deny
          </Button>
        </div>
      </Collapse>
    </div>
  );
}
