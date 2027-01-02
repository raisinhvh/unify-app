/** Dev only: the chats behind the mock's creatives, so the little chat of a creative has something to show. */
import type { Creative, StyleChange } from '@engine/creatives/types';
import type { SidebarHostMessage, SidebarTimelineItem, SidebarToolEvent } from '../../protocol';

export interface ChatMock {
  /** Sends what was said before the page opened. */
  open: (creatives: Creative[]) => void;
  /** A call that starts now. The one before it is finished first. */
  start: (creative: Creative, event: Partial<SidebarToolEvent> & { title: string }) => void;
  /** A finished step of the creative itself. */
  step: (creative: Creative, label: string) => void;
  say: (creative: Creative, text: string) => void;
  heard: (creative: Creative, text: string) => void;
  /** The turn is over. */
  rest: (creative: Creative) => void;
}

const wordDelay = 45;

const call = (id: string, event: Partial<SidebarToolEvent> & { title: string }): SidebarTimelineItem => ({
  id: `tool:${id}`,
  kind: 'tool',
  event: { id, kind: 'other', state: 'complete', ...event },
});

const edit = (label: string): Partial<SidebarToolEvent> & { title: string } => ({
  title: 'Creative edit',
  detail: label,
  full: JSON.stringify({ label, changes: [] }),
});

const suggest = (title: string): Partial<SidebarToolEvent> & { title: string } => ({
  title: 'Creative suggest style',
  detail: title,
  full: JSON.stringify({ title }),
});

const minute = 60_000;

/** What the agents suggested for their styles so far, by creative id. Oldest first, like in the record. */
export const mockStyleChanges: Record<string, StyleChange[]> = {
  'golem-fight': [
    {
      id: 'style-change-1',
      at: Date.now() - 6.5 * minute,
      title: 'Start with the camera low',
      description: 'From now on the first sketch already looks up at the giant. You asked for that in both of the last pictures.',
      styleId: 'clay-giants',
      styleName: 'Clay giants',
      status: 'accepted',
      files: [{
        path: 'STYLE.md',
        edits: [{
          before: '- Put the camera at eye height.',
          after: '- Put the camera near the ground and look up at the giant.',
        }],
      }],
    },
    {
      id: 'style-change-2',
      at: Date.now() - 4.5 * minute,
      title: 'Always use a wide lens',
      description: 'A wide lens makes the giant look even bigger, but it also bends the edges of the picture.',
      styleId: 'clay-giants',
      styleName: 'Clay giants',
      status: 'declined',
      files: [{
        path: 'STYLE.md',
        edits: [{
          before: '',
          after: '- Use a wide lens for every picture.',
        }],
      }],
    },
    {
      id: 'style-change-3',
      at: Date.now() - 0.5 * minute,
      title: 'Keep the sword away from the hero\'s face and check it at a small size',
      description: 'You moved the sword away from the face, because it hid what the hero feels. With this change every new picture starts that way.\n\nIt also adds a short list of things to check before a picture is finished.',
      styleId: 'clay-giants',
      styleName: 'Clay giants',
      status: 'open',
      files: [
        {
          path: 'STYLE.md',
          edits: [
            {
              before: '## The hero\n\n- Hold the weapon up high.\n- Show the hero from the side.',
              after: '## The hero\n\n- Hold the weapon up high, but never in front of the face.\n- Turn the hero a little towards the camera, so both eyes can be seen.',
            },
            {
              before: 'Look at the picture once more before you finish.',
              after: 'Go through `guides/before-you-finish.md` before you finish.',
            },
          ],
        },
        {
          path: 'guides/before-you-finish.md',
          added: true,
          edits: [{
            before: '',
            after: '# Before you finish\n\n- Make the picture 256 pixels wide. Can you still tell who is fighting?\n- Is the face of the hero free?\n- Is there room for the title?\n\nA good example: https://example.com/pictures/clay-giants/golem-fight-from-below-with-the-sword-held-high.png\n',
          }],
        },
      ],
    },
  ],
};

/** After which step of the past each suggestion was made. */
const suggestedAfter = [1, 3, 7];

/** What the engine does with an answer. The caller sends the changed record. */
export function answerMockStyleChange(creative: Creative, changeId: string, accept: boolean): void {
  const change = creative.styleChanges?.find(item => item.id === changeId);
  if (!change) throw new Error('That suggestion is no longer there.');
  if (change.status !== 'open') throw new Error('You already answered that suggestion.');
  change.status = accept ? 'accepted' : 'declined';
}

const message = (id: string, role: 'user' | 'assistant', text: string): SidebarTimelineItem => ({
  id,
  kind: 'message',
  role,
  text,
});

const openings: Record<string, string> = {
  'golem-fight': 'I\'ll put the camera **low**, so Golem towers over Hero. First I place both of them in the 3D scene.',
  'golem-video': 'I\'ll cut this to about 20 seconds: a calm start, the impact in the middle, and the title at the end.',
};

function past(creative: Creative): SidebarTimelineItem[] {
  const id = (name: string) => `${creative.id}-${name}`;
  const timeline: SidebarTimelineItem[] = [
    message(id('brief'), 'user', creative.brief),
    call(id('style'), { title: 'Creative style' }),
    call(id('look'), { title: 'Read', kind: 'read', detail: 'models/golem.png' }),
    call(id('search'), { title: 'Search', kind: 'search', detail: 'Golem' }),
    message(id('plan'), 'assistant', openings[creative.id] ?? 'I\'ll start with a rough version, then improve it.'),
  ];
  const changes = mockStyleChanges[creative.id] ?? [];
  creative.steps.forEach((step, index) => {
    timeline.push(call(id(`step-${index}`), { ...edit(step.label), state: step.failed ? 'error' : 'complete' }));
    if (index % 3 === 1) timeline.push(call(id(`check-${index}`), { title: 'Creative picture' }));
    if (index === 4) timeline.push(message(id('halfway'), 'assistant', 'The pose reads well now. Next come the layers and the words.'));
    const change = changes[suggestedAfter.indexOf(index)];
    if (change) timeline.push(call(id(change.id), suggest(change.title)));
  });
  if (creative.status === 'waiting') {
    timeline.push(
      message(id('choice'), 'assistant', 'Two angles work. They tell a different story, so this one is yours to pick.'),
      {
        id: `question:${creative.id}`,
        kind: 'question',
        status: 'pending',
        questions: [{
          question: 'Which angle should I finish?',
          header: 'Angle',
          options: [
            { label: 'From below', description: 'Hero looks small, and the giant feels huge.' },
            { label: 'Over the shoulder', description: 'You see what Hero sees.' },
          ],
        }],
      },
    );
  }
  if (creative.status === 'done') {
    timeline.push(message(id('end'), 'assistant', 'It is finished: both stand side by side in an even light, with room for a title at the top.'));
  }
  return timeline;
}

export function createChatMock(emit: (message: SidebarHostMessage) => void): ChatMock {
  let counter = 0;
  const running = new Map<string, SidebarToolEvent>();

  const finish = (creative: Creative) => {
    const event = running.get(creative.chatId);
    if (!event) return;
    running.delete(creative.chatId);
    emit({ type: 'toolEvent', sessionId: creative.chatId, event: { ...event, state: 'complete' } });
  };
  const busy = (creative: Creative) => emit({ type: 'runState', sessionId: creative.chatId, state: 'thinking' });

  return {
    open: creatives => {
      for (const creative of creatives) {
        const fresh = creative.kind === 'video' && !creative.steps.length;
        emit({
          type: 'timelineState',
          sessionId: creative.chatId,
          timeline: fresh ? [message(`${creative.id}-brief`, 'user', creative.brief)] : past(creative),
          subagents: {},
        });
        if (creative.status === 'working') busy(creative);
      }
    },
    start: (creative, event) => {
      finish(creative);
      counter += 1;
      const entry: SidebarToolEvent = { id: `mock-call-${counter}`, kind: 'other', state: 'running', ...event };
      running.set(creative.chatId, entry);
      emit({ type: 'toolEvent', sessionId: creative.chatId, event: entry });
    },
    step: (creative, label) => {
      finish(creative);
      counter += 1;
      emit({
        type: 'toolEvent',
        sessionId: creative.chatId,
        event: { id: `mock-call-${counter}`, kind: 'other', state: 'complete', ...edit(label) },
      });
    },
    say: (creative, text) => {
      finish(creative);
      counter += 1;
      const entryId = `mock-words-${counter}`;
      text.split(/(?<= )/).forEach((word, index) => {
        window.setTimeout(() => {
          emit({ type: 'assistantDelta', sessionId: creative.chatId, entryId, text: word });
        }, index * wordDelay);
      });
    },
    heard: (creative, text) => {
      counter += 1;
      busy(creative);
      emit({ type: 'userMessage', sessionId: creative.chatId, entryId: `mock-user-${counter}`, text });
    },
    rest: creative => {
      finish(creative);
      emit({ type: 'runState', sessionId: creative.chatId, state: 'idle' });
    },
  };
}
