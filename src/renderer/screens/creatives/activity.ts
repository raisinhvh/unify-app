/**
 * What the agent of a creative does, in words for someone who does not write code: "Looking at golem.png" instead of a
 * tool call. Creative steps carry their own label, which the agent wrote for the user.
 */
import type { Creative } from '@engine/creatives/types';
import type { SidebarToolEvent } from '../../protocol';
import { viewState } from '../../store';

type Call = Pick<SidebarToolEvent, 'title' | 'detail' | 'full' | 'internal' | 'children'> & { kind?: SidebarToolEvent['kind'] };

export interface Words {
  /** While it runs. */
  now: string;
  /** When it is finished. */
  done: string;
  /** It changed the creative, so it is worth a line of its own. */
  step?: boolean;
}

/** What the engine says until the first step; it stays there as long as the agent only gathers things. */
const defaultNow = 'Working on the brief';

const imageFile = /\.(png|jpe?g|webp|gif|bmp|svg)$/i;
const mediaProgram = /^(ffmpeg|ffprobe|magick|yt-dlp)\b/i;

const words = (now: string, done: string, step?: boolean): Words => (step ? { now, done, step } : { now, done });

function fileName(call: Call): string | undefined {
  const name = call.detail?.split(/[\\/]/).pop()?.trim();
  return name && /\.\w{1,5}$/.test(name) ? name : undefined;
}

/** The label the agent gave a step: inside the whole call, or already picked out as the detail. */
function stepLabel(call: Call): string | undefined {
  const quoted = /"(?:label|name)"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(call.full ?? '')?.[1];
  if (quoted) {
    try {
      return String(JSON.parse(quoted)).trim() || undefined;
    } catch {
      // A cut off call: the detail may still have it.
    }
  }
  return call.detail && !call.detail.startsWith('{') ? call.detail : undefined;
}

/** The tools of the creative itself. Without an own title they arrive as "Creative edit". */
function creativeWords(call: Call): Words | undefined {
  const label = () => stepLabel(call);
  switch (call.title.toLowerCase().replace(/^creative[ _]/, '')) {
    case 'edit':
      // The plain "Edit" is a file.
      return call.kind === 'edit' || !/^creative/i.test(call.title) ? undefined : words(label() ?? 'Changing the picture', label() ?? 'Changed the picture', true);
    case 'show':
    case 'stage':
      return words(label() ?? 'Working on the scene', label() ?? 'Worked on the scene', true);
    case 'render':
      return words('Rendering the scene', 'Rendered the scene', true);
    case 'milestone':
      return words('Saving a version', label() ? `Saved "${label()}"` : 'Saved a version', true);
    case 'go back':
    case 'restore':
      return words('Going back to an earlier version', label() ? `Went back to "${label()}"` : 'Went back to an earlier version', true);
    case 'finish':
    case 'final picture':
    case 'final':
      return words('Finishing', 'Finished', true);
    case 'picture':
      return words('Checking how it looks', 'Checked how it looks');
    case 'look':
      return words('Looking at the scene', 'Looked at the scene');
    case 'footage':
      return words('Looking through a recording', 'Looked through a recording');
    case 'style':
      return words('Reading the style', 'Read the style');
    case 'suggest style':
    case 'suggest_style':
      return words('Suggesting a change to the style', 'Suggested a change to the style');
    default:
      return undefined;
  }
}

function otherWords(call: Call): Words {
  const title = call.title.toLowerCase();
  const file = fileName(call);
  if (call.internal) return words('Checking its notes', 'Checked its notes');
  switch (title) {
    case 'web search':
    case 'fetch':
      return words('Looking on the web', 'Looked on the web');
    case 'image':
    case 'generate image':
      if (call.kind !== 'read') return words('Making an image', 'Made an image');
      break;
    case 'generate sound':
      return words('Making a sound', 'Made a sound');
    case 'media':
      return words('Sending you something', 'Sent you something');
    case 'browser':
      return words('Using the browser', 'Used the browser');
    case 'question':
      return words('Asking you something', 'Asked you something');
    case 'delegate':
    case 'wait':
      return words('Waiting for a helper', 'Had help with a part');
    case 'plan':
    case 'todo':
      return words('Planning', 'Planned the next steps');
    case 'skill':
      return words('Reading a guide', 'Read a guide');
  }
  switch (call.kind) {
    case 'read':
      if (file && imageFile.test(file)) return words(`Looking at ${file}`, `Looked at ${file}`);
      return file ? words(`Reading ${file}`, `Read ${file}`) : words('Looking through files', 'Looked through files');
    case 'search':
      return words('Searching the project', 'Searched the project');
    case 'shell':
      return mediaProgram.test(title)
        ? words('Preparing footage', 'Prepared footage')
        : words('Running a command', 'Ran a command');
    case 'edit':
      return file ? words(`Writing ${file}`, `Wrote ${file}`) : words('Writing a file', 'Wrote a file');
    case 'subagent':
      return words('Waiting for a helper', 'Had help with a part');
    default:
      return words('Working', 'Did something small');
  }
}

/** Several calls in one: the last one that changed the creative speaks for all of them, else the last one. */
export function callWords(call: Call): Words {
  if (call.children?.length) {
    const children = call.children.map(callWords);
    return [...children].reverse().find(child => child.step) ?? children.at(-1)!;
  }
  return creativeWords(call) ?? otherWords(call);
}

/** What the agent does this very moment, from its chat, because the record only knows the steps of the creative. */
export function liveNow(creative: Creative): string {
  const own = creative.now && creative.now !== defaultNow ? creative.now : undefined;
  const timeline = viewState.timeline[creative.chatId] ?? [];
  if (!timeline.length) return own ?? 'Getting started';
  for (let index = timeline.length - 1; index >= 0; index -= 1) {
    const entry = timeline[index];
    // Running calls are among the newest entries; older ones belong to an earlier turn.
    if (entry.kind === 'message' && entry.role === 'user') break;
    if (entry.kind !== 'tool' || entry.event.state !== 'running') continue;
    const child = entry.event.children?.slice().reverse().find(item => item.state === 'running');
    if (child) return callWords(child).now;
    return creativeWords(entry.event) ? own ?? callWords(entry.event).now : callWords(entry.event).now;
  }
  return 'Thinking';
}
