/**
 * Dev only: answers the Creatives screen with believable data and keeps one creative working on its layers and its 3D
 * scene, so the motion of it all can be judged in a browser. Loaded by mockBridge.ts only under vite dev.
 *
 *   ?creatives=empty      nothing made yet
 *   ?creatives=noblender  nothing made yet and Blender was not found
 *   ?creatives=error      the first request fails
 *   ?creatives=still      nothing moves by itself (for comparing screenshots)
 *   ?creatives=edit       still, with a finished creative and one of its layers selected
 *   ?creatives=video      a video being made, selected at start, with an agent that keeps working on it
 *   ?creatives=video-empty    a video just started: nothing there, then clips arrive
 *   ?creatives=video-notools  the video tools are missing
 */
import type {
  Creative,
  CreativeAsset,
  BrokenProcess,
  CreativeProcess,
  CreativePush,
  CreativeReply,
  CreativeRequest,
  CreativeStep,
} from '@engine/creatives/types';
import { composeAsync, type Pixels } from '@engine/creatives/compose';
import { applyChanges, freeName, newLayer, newTime, type Picture, type PictureChange } from '@engine/creatives/picture';
import { freeTrack } from '@engine/creatives/timeline';
import { CREATIVE_FORMATS } from '@engine/creatives/types';
import type { SidebarHostMessage, SidebarWebviewMessage } from '../protocol';
import { agentWork } from './creatives/agentWork';
import { answerMockStyleChange, createChatMock, mockStyleChanges } from './creatives/chatMock';
import { clayPoses, claySubjects, between, drawClay, type ClayPose } from './creatives/clayScene';
import { layerFile, layerUrl, placed, textContent } from './creatives/layers';
import { fightPicture } from './creatives/fightPicture';
import { runVideoAgent, videoCreative, videoId } from './creatives/videoMock';
import { videoMedia } from './creatives/videoMedia';
import c1 from './creatives/c1.jpg';
import s1 from './creatives/s1.jpg';
import s2 from './creatives/s2.jpg';
import s3 from './creatives/s3.jpg';
import s5 from './creatives/s5.jpg';
import v1 from './creatives/v1.jpg';

const pictures: Record<string, string> = {
  c1,
  s1,
  s2,
  s3,
  s5,
  v1,
};
const minute = 60_000;
const replyDelay = 90;
const noteDelay = 2_000;
const workDelay = 5_000;
/** After a change, until it says what comes next. */
const nextDelay = 2_600;
/** The width of the flat pictures made from layers. */
const frameWidth = 640;
const motionFrames = 14;

const [wide, tall] = CREATIVE_FORMATS;

const ownProcess: CreativeProcess = {
  id: 'own-1',
  name: 'Flat and bright',
  description: 'Simple shapes, strong colours and no shadows.',
  excerpt: 'Keep every shape simple. Use three colours at most. Light it evenly, with no shadows, and leave a third of the picture empty for a title.',
  kind: 'thumbnail',
  usesBlender: false,
};

const styles: CreativeProcess[] = [
  ownProcess,
  {
    id: 'clay-giants',
    name: 'Clay giants',
    description: 'Something huge over something small, in soft clay and low sun.',
    excerpt: 'Put the giant behind the hero.',
    kind: 'thumbnail',
    usesBlender: true,
    cover: 1,
  },
  {
    id: 'fast-shorts',
    name: 'Fast shorts',
    description: 'Cuts on the beat, big words and no pauses.',
    excerpt: 'Open on the best moment.',
    kind: 'video',
    usesBlender: false,
    cover: 1,
  },
];
const brokenStyles: BrokenProcess[] = [{
  id: 'neon-night',
  name: 'Neon night',
  kind: 'thumbnail',
  problem: 'The cover "images/look.png" is not a file in the folder.',
}];
const covers: Record<string, string> = { 'clay-giants': s2, 'fast-shorts': v1 };

const assets: CreativeAsset[] = [
  { path: 'models/Golem.glb', name: 'Golem.glb', kind: 'model' },
  { path: 'models/Hero.glb', name: 'Hero.glb', kind: 'model' },
  { path: 'animations/Golem roar.fbx', name: 'Golem roar.fbx', kind: 'animation' },
  { path: 'images/ui/golem_icon.png', name: 'golem_icon.png', kind: 'image' },
  { path: 'images/a rather long folder name/Golem arena at sunset, second version.png', name: 'Golem arena at sunset, second version.png', kind: 'image' },
  { path: 'sounds/golem_step.ogg', name: 'golem_step.ogg', kind: 'audio' },
  { path: 'video/trailer.mp4', name: 'trailer.mp4', kind: 'video' },
];

function stepList(id: string, now: number, labels: (string | Partial<CreativeStep>)[]): CreativeStep[] {
  return labels.map((entry, index) => ({
    id: `${id}-step-${index}`,
    label: typeof entry === 'string' ? entry : '',
    at: now - (labels.length - index) * minute,
    ...(typeof entry === 'string' ? {} : entry),
  }));
}

function mockCreatives(now: number, editing: boolean): Creative[] {
  const base = {
    kind: 'thumbnail' as const,
    project: { name: 'Example project', path: 'C:/Projects/Example project' },
    processId: '',
    processName: '',
    canUndo: false,
    canRedo: false,
    updatedAt: now,
    notes: [],
    scene: true,
  };
  const milestone = (name: string, frame: string) => ({
    id: `milestone-${name}`,
    name,
    at: now - 5 * minute,
    frame,
  });
  const list: Creative[] = [
    {
      ...base,
      id: 'golem-fight',
      chatId: 'chat-1',
      name: 'Golem fight',
      brief: '@Hero charging at a giant @Golem, seen from low down.',
      format: { ...wide },
      status: editing ? 'done' : 'working',
      now: editing ? undefined : 'Checking how it reads when small',
      createdAt: now - 12 * minute,
      frame: 'frame-1',
      picture: fightPicture(),
      revision: 9,
      sceneShot: { frame: 'scene-0', at: now, changed: [] },
      subjects: claySubjects(clayPoses[0], wide),
      checks: [
        { id: 'size', level: 'ok', text: 'Size is 1920 x 1080' },
        { id: 'cover', level: 'warn', text: 'Hero covers part of Golem' },
      ],
      steps: stepList('golem-fight', now, [
        'Placed Hero and Golem at 3x scale',
        'Dropped the camera low so the golem towers',
        { label: 'Tried a wide lens', failed: true },
        'Posed the hero mid swing',
        { label: 'Moved the sword away from the hero\'s face', fromNote: true },
        'Added Golem and Hero as layers',
        'Added the words',
        'Put a warm glow behind Golem',
      ]),
      milestones: [
        milestone('Blocked in', 's1'),
        milestone('Camera', 's2'),
        milestone('Posed', 's3'),
        milestone('Set dressed', 's5'),
      ],
    },
    {
      ...base,
      id: 'golem-short',
      chatId: 'chat-2',
      name: 'Golem short cover',
      brief: 'The same fight for a short.',
      format: { ...tall },
      status: 'working',
      now: 'Framing for 9:16',
      createdAt: now - 20 * minute,
      frame: 'scene-tall',
      revision: 4,
      sceneShot: { frame: 'scene-tall', at: now, changed: [] },
      subjects: claySubjects(clayPoses[0], tall),
      checks: [{ id: 'size', level: 'ok', text: 'Size is 1080 x 1920' }],
      steps: stepList('golem-short', now, ['Copied the scene from Golem fight', 'Turned the camera upright']),
      milestones: [milestone('Blocked in', 'scene-tall')],
    },
    {
      ...base,
      // From before there were layers: one flat picture, and no 3D scene.
      scene: false,
      processId: ownProcess.id,
      processName: ownProcess.name,
      id: 'hero-close',
      chatId: 'chat-3',
      name: 'Hero close-up',
      brief: 'The hero looking up at something huge.',
      format: { ...wide },
      status: 'waiting',
      problem: 'Pick a version',
      createdAt: now - 60 * minute,
      frame: 'c1',
      revision: 3,
      subjects: [],
      checks: [],
      steps: stepList('hero-close', now, ['Made a rough version', 'Tried three angles']),
      milestones: [milestone('Rough', 'c1')],
    },
    {
      ...base,
      id: 'size-comparison',
      chatId: 'chat-4',
      name: 'Size comparison',
      brief: 'How big the golem is next to the hero.',
      format: { ...wide },
      status: 'done',
      createdAt: now - 26 * 60 * minute,
      frame: 's2',
      revision: 12,
      subjects: [
        { name: 'Hero', box: { x: 0.18, y: 0.28, width: 0.33, height: 0.72 }, backdrop: false },
        { name: 'Golem', box: { x: 0.4, y: 0, width: 0.4, height: 0.9 }, backdrop: false },
      ],
      checks: [
        { id: 'size', level: 'ok', text: 'Size is 1920 x 1080' },
        { id: 'cut', level: 'ok', text: 'Nothing is cut off' },
      ],
      steps: stepList('size-comparison', now, ['Placed both side by side', 'Set an even light', 'Rendered the final picture']),
      milestones: [milestone('Blocked in', 's1'), milestone('Lit', 's2')],
      final: {
        file: 'final.png',
        at: now - 25 * 60 * minute,
        width: 1920,
        height: 1080,
      },
    },
  ];
  // Each one needs its own notes, or a note sent to one shows on all of them.
  return list.map(creative => ({ ...creative, notes: [], styleChanges: mockStyleChanges[creative.id] }));
}

const wait = (delay: number) => new Promise(resolve => {
  window.setTimeout(resolve, delay);
});

async function dataUrl(address: string): Promise<string> {
  const blob = await (await fetch(address)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export function createMockCreatives(
  emit: (message: SidebarHostMessage) => void,
  mode: string | null,
): (message: SidebarWebviewMessage) => boolean {
  const noCreatives = mode === 'empty' || mode === 'noblender';
  const videoMode = mode?.startsWith('video') === true;
  let videoReady = mode !== 'video-notools';
  let videoStarted = false;
  /** Counts the exports of each video, so that a stopped one stays quiet. */
  const exports = new Map<string, number>();
  let creatives = noCreatives ? [] : mockCreatives(Date.now(), mode === 'edit');
  if (videoMode) {
    const { id: _id, chatId: _chat, name: _name, brief: _brief, format: _format, ...base } = creatives[0];
    creatives.unshift(videoCreative({
      ...base,
      problem: undefined,
      notes: [],
      final: undefined,
      sceneShot: undefined,
    }, Date.now(), mode === 'video-empty'));
  }
  let processes = noCreatives ? [] : styles;
  let brokenProcesses = noCreatives ? [] : brokenStyles;
  let blenderPath = mode === 'noblender' ? undefined : 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe';
  let failNext = mode === 'error';
  let counter = 0;
  let working = false;
  /** Flat pictures of layered creatives, made when they are asked for. */
  const frames = new Map<string, { picture: Picture; format: Creative['format'] }>();
  const shots = new Map<string, { pose: ClayPose; format: Creative['format'] }>([
    ['scene-0', { pose: clayPoses[0], format: wide }],
    ['scene-tall', { pose: clayPoses[0], format: tall }],
  ]);
  const history = new Map<string, { past: Picture[]; future: Picture[] }>();

  const send = (message: CreativeReply | CreativePush) => emit(structuredClone(message) as unknown as SidebarHostMessage);
  const find = (id: string): Creative => {
    const creative = creatives.find(item => item.id === id);
    if (!creative) throw new Error('This creative is gone.');
    return creative;
  };
  const chat = createChatMock(emit);
  const changed = (creative: Creative) => {
    creative.updatedAt = Date.now();
    send({ type: 'creativeChanged', creative });
  };

  for (const creative of creatives) {
    if (creative.kind !== 'video' && creative.picture && creative.frame) frames.set(creative.frame, { picture: creative.picture, format: creative.format });
  }

  const historyOf = (creative: Creative) => {
    const known = history.get(creative.id) ?? { past: [], future: [] };
    history.set(creative.id, known);
    return known;
  };

  /** Puts a picture in place and tells the screen, as the engine does after every change. */
  const show = (creative: Creative, picture: Picture) => {
    const { past, future } = historyOf(creative);
    counter += 1;
    creative.picture = picture;
    creative.canUndo = past.length > 0;
    creative.canRedo = future.length > 0;
    creative.revision += 1;
    if (creative.kind === 'video') creative.frame = 's5';
    else {
      creative.frame = `frame-${Date.now()}-${counter}`;
      frames.set(creative.frame, { picture, format: creative.format });
    }
    changed(creative);
  };

  const change = (creative: Creative, changes: PictureChange[], by: 'user' | 'agent') => {
    if (!creative.picture) throw new Error('This picture has no layers.');
    const before = creative.picture;
    const after = applyChanges(before, changes, { by, at: Date.now() });
    const { past, future } = historyOf(creative);
    past.push(before);
    future.length = 0;
    return after;
  };

  const travel = (creative: Creative, from: 'past' | 'future', to: 'past' | 'future') => {
    const steps = historyOf(creative);
    const picture = steps[from].pop();
    if (!picture || !creative.picture) return;
    steps[to].push(creative.picture);
    show(creative, picture);
  };

  const addStep = (creative: Creative, label: string, more: Partial<CreativeStep> = {}) => {
    counter += 1;
    creative.steps.push({
      id: `${creative.id}-more-${counter}`,
      label,
      at: Date.now(),
      ...more,
    });
    chat.step(creative, label);
  };

  let pose = 0;
  const moveScene = (creative: Creative, changedSubjects: string[], label: string) => {
    const from = clayPoses[pose % clayPoses.length];
    pose += 1;
    const to = clayPoses[pose % clayPoses.length];
    send({
      type: 'creativeSceneMotion',
      id: creative.id,
      frames: Array.from({ length: motionFrames }, (_, index) => (
        drawClay(between(from, to, index / (motionFrames - 1)), 480, 270).toDataURL('image/jpeg', 0.8)
      )),
      changed: changedSubjects,
    });
    const frame = `scene-${pose}`;
    shots.set(frame, { pose: to, format: creative.format });
    creative.sceneShot = { frame, at: Date.now(), changed: changedSubjects };
    creative.subjects = claySubjects(to, creative.format);
    creative.revision += 1;
    addStep(creative, label, { scene: true });
    changed(creative);
  };

  let turn = 0;
  /** One finished step of the agent: in the scene, or on the layers. */
  const advance = (creative: Creative) => {
    if (creative.status !== 'working') return;
    if (!creative.picture) {
      addStep(creative, 'Checked how it reads when small');
      creative.now = 'Looking for what to improve';
      changed(creative);
      return;
    }
    const work = agentWork[turn % agentWork.length];
    turn += 1;
    creative.now = work.now;
    const { now } = agentWork[turn % agentWork.length];
    window.setTimeout(() => {
      if (creative.status !== 'working') return;
      creative.now = now;
      chat.start(creative, turn % 2 ? { title: 'Creative picture' } : { title: 'Read', kind: 'read', detail: 'layers/golem.png' });
      changed(creative);
    }, nextDelay);
    if (work.scene) {
      moveScene(creative, work.scene, work.label);
      return;
    }
    try {
      const changes = work.changes(creative.picture);
      if (!changes.length) return;
      const after = change(creative, changes, 'agent');
      send({
        type: 'creativeEdited',
        id: creative.id,
        label: work.label,
        changes,
      });
      addStep(creative, work.label);
      show(creative, after);
    } catch {
      // The user set this by hand, or took the layer away. The agent leaves it and goes on.
    }
  };

  const startVideoAgent = () => {
    if (videoStarted || !videoMode) return;
    videoStarted = true;
    void runVideoAgent({
      chat,
      send,
      changed,
      work: (creative, label, changes) => {
        const after = change(creative, changes, 'agent');
        send({
          type: 'creativeEdited',
          id: creative.id,
          label,
          changes,
        });
        addStep(creative, label);
        show(creative, after);
      },
    }, () => creatives.find(item => item.id === videoId), mode === 'video-empty');
  };

  /** A new clip of the user's, three seconds long, on the first free track above the shots. */
  const newClip = (creative: Creative, layer: ReturnType<typeof newLayer>, at: number) => {
    const fps = creative.format.fps ?? 30;
    layer.time = newTime(at, 3, freeTrack(creative.picture!, false, at, 3, fps, 1));
    return layer;
  };

  const exportVideo = async (creative: Creative): Promise<string | undefined> => {
    const turn = (exports.get(creative.id) ?? 0) + 1;
    exports.set(creative.id, turn);
    for (let step = 0; step <= 40; step += 1) {
      if (exports.get(creative.id) !== turn) return undefined;
      send({ type: 'creativeExporting', id: creative.id, done: step / 40 });
      await wait(150);
    }
    send({ type: 'creativeExporting', id: creative.id });
    return 'C:/Users/You/Videos/Golem fight video';
  };

  const flat = async (name: string): Promise<string | undefined> => {
    const frame = frames.get(name);
    if (!frame) return undefined;
    const { picture, format } = frame;
    const sources = new Map<string, Pixels>();
    for (const { content } of picture.layers) {
      if (content.type === 'fill' || sources.has(content.file)) continue;
      const drawing = await layerFile(content.file);
      sources.set(content.file, drawing.getContext('2d')!.getImageData(0, 0, drawing.width, drawing.height));
    }
    const width = frameWidth;
    const height = Math.round(frameWidth * format.height / format.width);
    const made = await composeAsync({
      picture,
      format,
      width,
      height,
      source: file => sources.get(file),
    }, async () => void await wait(4));
    const element = document.createElement('canvas');
    element.width = width;
    element.height = height;
    element.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(made!.data), width, height), 0, 0);
    return element.toDataURL('image/jpeg', 0.9);
  };

  const image = async (file: string, longSide?: number): Promise<string> => {
    if (file.startsWith('layers/')) return layerUrl(file, longSide);
    const shot = shots.get(file);
    if (shot) {
      const scale = 1280 / Math.max(shot.format.width, shot.format.height);
      return drawClay(shot.pose, shot.format.width * scale, shot.format.height * scale).toDataURL('image/jpeg', 0.9);
    }
    return await flat(file) ?? dataUrl(pictures[file] ?? s2);
  };

  const startWorking = () => {
    if (working || mode === 'still' || mode === 'edit') return;
    working = true;
    window.setInterval(() => {
      const creative = creatives.find(item => item.id === 'golem-fight');
      if (creative) advance(creative);
    }, workDelay);
  };

  const answer = async (request: CreativeRequest): Promise<unknown> => {
    await wait(replyDelay);
    switch (request.type) {
      case 'creativesOpen':
        if (failNext) {
          failNext = false;
          throw new Error('Your creatives could not be read.');
        }
        chat.open(creatives);
        startWorking();
        startVideoAgent();
        if (mode === 'edit') {
          window.setTimeout(() => void import('../screens/creatives/editor').then(editor => editor.select('hero')), 700);
        }
        return {
          blender: { path: blenderPath },
          video: { ready: videoReady, canInstall: true },
          mediaBase: '/dev/creatives/video/',
          processes,
          brokenProcesses,
          creatives,
        };
      case 'creativeStart': {
        const id = `new-${Date.now()}`;
        const { draft } = request;
        const creative: Creative = {
          id,
          chatId: id,
          kind: draft.kind ?? 'thumbnail',
          ...(draft.kind === 'video' ? { picture: { layers: [], effects: [], yours: {}, deleted: [] } } : {}),
          name: draft.brief.replace(/@/g, '').split(/[\n.,]/)[0].slice(0, 40),
          brief: draft.brief,
          project: draft.project,
          processId: draft.processId,
          processName: processes.find(process => process.id === draft.processId)?.name ?? '',
          format: draft.format,
          status: 'starting',
          now: 'Working on the brief',
          createdAt: Date.now(),
          updatedAt: Date.now(),
          revision: 0,
          canUndo: false,
          canRedo: false,
          subjects: [],
          checks: [],
          steps: [],
          milestones: [],
          notes: [],
        };
        creatives.unshift(creative);
        window.setTimeout(() => {
          creative.status = 'working';
          creative.frame = draft.format.height > draft.format.width ? 'v1' : 's1';
          if (creative.kind === 'video') creative.frame = undefined;
          creative.revision = 1;
          creative.now = 'Improving the rough version';
          creative.steps.push({
            id: `${id}-first`,
            label: 'Made a rough version',
            at: Date.now(),
          });
          chat.heard(creative, creative.brief);
          chat.say(creative, 'I\'ll start with a rough version, then improve it.');
          chat.step(creative, 'Made a rough version');
          changed(creative);
        }, 3_000);
        return creative;
      }
      case 'creativeNote': {
        const creative = find(request.id);
        const note = {
          id: `note-${Date.now()}`,
          text: request.text,
          at: Date.now(),
          area: request.area,
          delivered: false,
        };
        creative.notes.push(note);
        if (creative.status !== 'working') chat.heard(creative, request.text);
        if (creative.status !== 'working') creative.now = 'Reading your note';
        creative.status = 'working';
        changed(creative);
        window.setTimeout(() => {
          note.delivered = true;
          creative.now = 'Working on your note';
          chat.say(creative, 'Got it, I\'ll change that now.');
          changed(creative);
          if (creative.id !== 'golem-fight') window.setTimeout(() => advance(creative), noteDelay);
        }, noteDelay);
        return undefined;
      }
      case 'creativeStyleChange': {
        const creative = find(request.id);
        answerMockStyleChange(creative, request.changeId, request.accept);
        changed(creative);
        return undefined;
      }
      case 'creativePause':
      case 'creativeResume': {
        const creative = find(request.id);
        creative.status = request.type === 'creativePause' ? 'paused' : 'working';
        changed(creative);
        return undefined;
      }
      case 'creativeRename': {
        const creative = find(request.id);
        creative.name = request.name;
        changed(creative);
        return undefined;
      }
      case 'creativeDelete':
        find(request.id);
        creatives = creatives.filter(creative => creative.id !== request.id);
        send({ type: 'creativeRemoved', id: request.id });
        return undefined;
      case 'creativeImage':
        return image(request.file, request.longSide);
      case 'creativeEdit': {
        const creative = find(request.id);
        show(creative, change(creative, request.changes, 'user'));
        return undefined;
      }
      case 'creativeUndo':
        travel(find(request.id), 'past', 'future');
        return undefined;
      case 'creativeRedo':
        travel(find(request.id), 'future', 'past');
        return undefined;
      case 'creativeAddImage': {
        const creative = find(request.id);
        const content = {
          type: 'image' as const,
          file: 'layers/picked.png',
          width: 420,
          height: 420,
        };
        const id = request.layer ?? `picked-${Date.now()}`;
        const added = newLayer(id, freeName(creative.picture!, 'Star'), content, placed(960, 540, 420, 420));
        if (creative.kind === 'video' && !request.layer) newClip(creative, added, request.at ?? 0);
        show(creative, change(creative, [request.layer
          ? { do: 'content', layer: request.layer, content }
          : { do: 'add', layer: added }], 'user'));
        return id;
      }
      case 'creativeText': {
        const creative = find(request.id);
        const current = creative.picture?.layers.find(layer => layer.id === request.layer)?.content;
        const before = current?.type === 'text' ? current : {
          text: 'Text',
          font: 'Arial Black',
          bold: true,
          size: 160,
          color: '#ffffff',
        };
        const content = textContent({
          text: request.text.text ?? before.text,
          font: request.text.font ?? before.font,
          bold: request.text.bold ?? before.bold,
          size: request.text.size ?? before.size,
          color: request.text.color ?? before.color,
        });
        const id = request.layer ?? `text-${Date.now()}`;
        const added = newLayer(id, freeName(creative.picture!, 'Text'), content, placed(960, 540, content.width, content.height));
        if (creative.kind === 'video' && !request.layer) newClip(creative, added, request.at ?? 0);
        show(creative, change(creative, [request.layer
          ? { do: 'content', layer: request.layer, content }
          : { do: 'add', layer: added }], 'user'));
        return id;
      }
      case 'creativeMedia': {
        if (!videoReady) throw new Error('The video tools are needed to read this recording.');
        const info = videoMedia[request.file];
        if (!info) throw new Error('This recording is gone.');
        return info;
      }
      case 'creativeInstallVideo':
        await wait(2_500);
        videoReady = true;
        return { ready: true, canInstall: true };
      case 'creativeStopExport':
        exports.set(request.id, (exports.get(request.id) ?? 0) + 1);
        send({ type: 'creativeExporting', id: request.id });
        return undefined;
      case 'creativeAssets': {
        const query = request.query.toLowerCase();
        return request.project ? assets.filter(asset => asset.path.toLowerCase().includes(query)) : [];
      }
      case 'creativeProcessCover':
        return dataUrl(covers[request.id]);
      case 'creativeRemoveProcess':
        processes = processes.filter(process => process.id !== request.id);
        brokenProcesses = brokenProcesses.filter(process => process.id !== request.id);
        send({ type: 'creativeProcesses', processes, brokenProcesses });
        return undefined;
      case 'creativeRefreshProcesses':
        return undefined;
      case 'creativeExport': {
        const creative = find(request.id);
        if (creative.kind !== 'video') return 'C:/Users/You/Pictures/Size comparison';
        if (!videoReady) throw new Error('The video tools are needed to export a video.');
        return exportVideo(creative);
      }
      case 'creativeChooseBlender':
        blenderPath = 'C:/Program Files/Blender Foundation/Blender 4.5/blender.exe';
        return { path: blenderPath };
    }
  };

  return raw => {
    if (!raw.type.startsWith('creative')) return false;
    const request = raw as unknown as CreativeRequest & { requestId?: string };
    answer(request).then(
      data => send({
        type: 'creativeReply',
        requestId: request.requestId,
        ok: true,
        data,
      }),
      (error: Error) => send({
        type: 'creativeReply',
        requestId: request.requestId,
        ok: false,
        message: error.message,
      }),
    );
    return true;
  };
}
