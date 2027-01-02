/**
 * The apps in the Apps screen, and what each one shows in a chat. Everything of an app is its own chunk, so nothing of
 * it loads until the app is opened or a chat shows its first card.
 */
import { lazy, type Component } from 'solid-js';
import type { AppCard } from '@engine/apps/types';
import type { IconName } from '../../components';
import { feature, setFeature } from '../../store/features';
import { creativeCardSize } from '../creatives/cardShape';

export interface AppChatCardProps {
  card: AppCard;
  sessionId: string;
  /** Opens the app at this item. Missing where the app cannot be opened (a pop-out window, a phone without a view for it). */
  onOpen?: () => void;
}

/** How much room a card takes in px, at the normal text size. */
export interface AppCardSize {
  width: number;
  height: number;
}

export interface AppDefinition {
  id: string;
  name: string;
  description: string;
  icon: IconName;
  /** Fills the screen and draws its own header, with a way back to the list (closeApp in state.ts). */
  screen: Component;
  /** Its card in a chat. Without one the chat shows the plain card (AppChatCard.tsx). */
  chatCard?: Component<AppChatCardProps>;
  /** The room kept for `chatCard` while its code loads, so the chat does not jump. */
  chatCardSize?: (card: AppCard) => AppCardSize;
  /** The small picture of an item in the composer's list. Without one the list shows the app's icon. */
  chatThumb?: Component<{ card: AppCard }>;
  /** "2 creatives" */
  countLabel?: (count: number) => string;
  /** Shows one item (AppCard.id) in the app. Must also work before the app was ever opened. */
  openItem?: (itemId: string) => Promise<void>;
}

export const apps: readonly AppDefinition[] = [
  {
    id: 'creatives',
    name: 'Creatives',
    description: 'Agents make thumbnails while you watch and give notes.',
    icon: 'creative',
    screen: lazy(() => import('../creatives/CreativesScreen')),
    chatCard: lazy(() => import('../creatives/ChatCard')),
    chatCardSize: creativeCardSize,
    chatThumb: lazy(async () => ({ default: (await import('../creatives/ChatCard')).ChatThumb })),
    countLabel: count => `${count} ${count === 1 ? 'creative' : 'creatives'}`,
    openItem: async itemId => (await import('../creatives/state')).showCreative(itemId),
  },
  {
    id: 'scheduler',
    name: 'Scheduler',
    description: 'Agents start tasks by themselves, at the times you choose.',
    icon: 'clock',
    screen: lazy(() => import('../scheduler/SchedulerScreen')),
  },
];

export function findApp(id: string): AppDefinition | undefined {
  return apps.find(app => app.id === id);
}

/** Apps are opt-in: until enabled in the Apps screen, nothing opens or mentions them. */
export const appEnabled = (id: string): boolean => feature(`apps.${id}`);

export const setAppEnabled = (id: string, on: boolean): void => setFeature(`apps.${id}`, on);
