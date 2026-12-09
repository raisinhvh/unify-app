/** Building blocks the hand-drawn settings pages share (SettingsScreen.tsx, CompanionPage.tsx). */
import { Show, type JSX } from 'solid-js';

export function SectionHead(props: { title: string; children?: JSX.Element }): JSX.Element {
  return (
    <div class="settings-section-head">
      <h2 class="type-heading">{props.title}</h2>
      <Show when={props.children}>
        <div class="settings-section-actions">{props.children}</div>
      </Show>
    </div>
  );
}

/** A flat info row (label + caption on the left, anything on the right), same rhythm as setting rows. */
export function InfoRow(props: { label: JSX.Element; caption?: JSX.Element; leading?: JSX.Element; children?: JSX.Element }): JSX.Element {
  return (
    <div class="setting-row">
      <Show when={props.leading}>
        <div class="setting-row-leading">{props.leading}</div>
      </Show>
      <div class="setting-row-text">
        <div class="setting-row-label">{props.label}</div>
        <Show when={props.caption}>
          <div class="setting-row-description type-caption">{props.caption}</div>
        </Show>
      </div>
      <div class="setting-row-control">{props.children}</div>
    </div>
  );
}
