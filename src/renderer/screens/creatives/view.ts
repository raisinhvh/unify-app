/**
 * What the live view is showing and what the user has marked on it. Shared by the picture, the strip, the composer and
 * the list of subjects, and reset when another creative is chosen.
 */
import { createSignal } from 'solid-js';
import type { Creative, FrameArea } from '@engine/creatives/types';
import { readPersisted, writePersisted } from '../../persist';
import { finalSource, liveSource, type ImageSource } from './images';

/** 'live', 'final' or a milestone id. Undefined follows the work: the final once it is done, the live frame before. */
const [chosenView, setChosenView] = createSignal<string>();
/** What a press on the picture does: change layers, or mark a part for a note. */
const [tool, setTool] = createSignal<'edit' | 'mark'>('edit');
/** True until the first area was drawn with the marking tool; the picture is dimmed and a hint shows. */
const [marking, setMarking] = createSignal(false);
const [markedArea, setMarkedArea] = createSignal<FrameArea>();
const [hoveredSubject, setHoveredSubject] = createSignal<string>();
const [smallPreview, setSmallPreview] = createSignal(false);

/** How the 3D scene shows while there is also a picture. Kept between visits. */
export type SceneMode = 'window' | 'large' | 'tucked';
export type Corner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
const [sceneMode, setSceneModeSignal] = createSignal(readPersisted<SceneMode>('creatives.scene.mode', 'window'));
const [sceneCorner, setSceneCornerSignal] = createSignal(readPersisted<Corner>('creatives.scene.corner', 'bottom-right'));

export function setSceneMode(mode: SceneMode): void {
  setSceneModeSignal(mode);
  writePersisted('creatives.scene.mode', mode);
}

export function setSceneCorner(corner: Corner): void {
  setSceneCornerSignal(corner);
  writePersisted('creatives.scene.corner', corner);
}

export {
  sceneCorner,
  sceneMode,
  tool,
  chosenView,
  hoveredSubject,
  markedArea,
  marking,
  setHoveredSubject,
  setMarkedArea,
  setSmallPreview,
  smallPreview,
};

export function defaultView(creative: Creative): string {
  return creative.status === 'done' && creative.final ? 'final' : 'live';
}

export function currentView(creative: Creative): string {
  const chosen = chosenView();
  if (chosen === 'final' && creative.final) return chosen;
  if (chosen && creative.milestones.some(milestone => milestone.id === chosen)) return chosen;
  return chosen === 'live' ? chosen : defaultView(creative);
}

/** The creative has layers to change. Older ones only have a flat picture. */
export const hasLayers = (creative: Creative): boolean => !!creative.picture?.layers.length;

/** The 3D scene takes the main area: the user asked for it, or there is no picture yet. */
export function sceneIsMain(creative: Creative): boolean {
  if (!creative.sceneShot || isOlderView(creative)) return false;
  return !hasLayers(creative) || sceneMode() === 'large';
}

/** The layers are on screen and can be changed. */
export const canEdit = (creative: Creative): boolean => (
  hasLayers(creative) && !isOlderView(creative) && !sceneIsMain(creative) && !smallPreview()
);

/** An older stage: the user looks back, so nothing can be marked. */
export function isOlderView(creative: Creative): boolean {
  const view = currentView(creative);
  return view !== 'live' && view !== 'final';
}

export function viewSource(creative: Creative): ImageSource | undefined {
  const view = currentView(creative);
  if (view === 'final') return finalSource(creative);
  const milestone = creative.milestones.find(item => item.id === view);
  return milestone ? { id: creative.id, file: milestone.frame } : liveSource(creative);
}

export function showView(creative: Creative, view: string | undefined): void {
  setChosenView(view === undefined || view === defaultView(creative) ? undefined : view);
  setMarking(false);
  if (isOlderView(creative)) setMarkedArea(undefined);
}

/** Starts drawing an area. From an older stage it first goes back to the current picture. */
export function startMarking(creative: Creative): void {
  setSmallPreview(false);
  if (isOlderView(creative)) setChosenView(undefined);
  // Notes are about the picture, not about the scene that lies over it.
  if (hasLayers(creative) && sceneMode() === 'large') setSceneMode('window');
  setTool('mark');
  setMarking(true);
}

export function stopMarking(): void {
  setTool('edit');
  setMarking(false);
}

export function markArea(creative: Creative, area: FrameArea): void {
  setSmallPreview(false);
  if (isOlderView(creative)) setChosenView(undefined);
  setMarking(false);
  setMarkedArea(area);
}

export function resetView(): void {
  setChosenView(undefined);
  setTool('edit');
  setMarking(false);
  setMarkedArea(undefined);
  setHoveredSubject(undefined);
  setSmallPreview(false);
}
