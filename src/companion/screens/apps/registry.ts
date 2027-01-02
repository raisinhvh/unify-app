/**
 * The phone's own view of each app in the desktop's Apps screen (src/renderer/screens/apps/registry.ts has the names and
 * icons). An app without one is still listed, and says that it is only on the PC.
 *
 * To bring an app to the phone: add its channel in src/main/companion/appChannels.ts and its view here.
 */
import { lazy, type Component } from 'solid-js';
import type { OpenedApp } from '../../nav';

export interface PhoneAppProps {
  /** Changes when the app is asked to show another item while it is open. */
  opened: OpenedApp;
}

/** Fills the page and draws its own header, with a way back to the tabs (closeApp in nav.ts). */
export const phoneApps: Record<string, Component<PhoneAppProps>> = {
  creatives: lazy(() => import('./creatives/CreativesApp')),
  scheduler: lazy(() => import('./scheduler/SchedulerApp')),
};
