/**
 * Makes every runtime's live edit preview look like Claude's: the edit's input streams in and the diff types out.
 *
 * Claude Code streams a tool call's input as it is written. Other runtimes send it whole: ACP runtimes (DSH, which runs
 * DeepSeek and Codex models, and Cursor) with the call, Codex exec after the edit has landed. An edit input that arrives
 * whole without having streamed is replayed here as a stream of growing JSON prefixes, the same shape Claude's stream
 * has, and the call's finish is held back until the replay ends so the row does not settle before it has typed out.
 */
import { isEditTool, parsePartialJson } from '../runtime/editPreview';

export interface ToolInputEvent {
  id: string;
  name: string;
  input: Record<string, unknown>;
  streaming: boolean;
}

/** Replay speed, about what Claude streams an edit at. */
const CHARS_PER_SECOND = 1200;
/** Shortest and longest replay, so tiny edits still type and huge ones do not hold the row for long. */
const MIN_REPLAY_MS = 450;
const MAX_REPLAY_MS = 2500;
const TICK_MS = 40;

interface Replay {
  timer: ReturnType<typeof setInterval>;
  final: ToolInputEvent;
  pending: (() => void)[];
}

export class EditReplay {
  private readonly streamed = new Set<string>();
  private readonly replays = new Map<string, Replay>();

  /**
   * `emit` receives the input events to show (streamed ones as they come, replayed ones over time).
   * `prime` runs once when a replay starts, with the whole input, so callers can note the files the edit touches.
   */
  constructor(
    private readonly emit: (event: ToolInputEvent) => void,
    private readonly prime?: (event: ToolInputEvent) => void,
  ) {}

  /** Route one tool input event: streamed input passes through, a whole input that never streamed is replayed. */
  input(event: ToolInputEvent): void {
    if (event.streaming) {
      this.streamed.add(event.id);
      this.emit(event);
      return;
    }
    if (this.streamed.has(event.id) || !isEditTool(event.name)) {
      this.emit(event);
      return;
    }
    const running = this.replays.get(event.id);
    if (running) {
      running.final = event;
      return;
    }
    this.start(event);
  }

  /** Runs `run` now, or once the call's replay has finished. */
  after(id: string, run: () => void): void {
    const replay = this.replays.get(id);
    if (replay) {
      replay.pending.push(run);
      return;
    }
    run();
  }

  /** Whether a call's input is being replayed. */
  replaying(id: string): boolean {
    return this.replays.has(id);
  }

  /** Ends every replay at once (turn ended, cancelled), running what waited on them. */
  flush(): void {
    for (const id of [...this.replays.keys()]) {
      this.end(id);
    }
  }

  clear(): void {
    for (const replay of this.replays.values()) {
      clearInterval(replay.timer);
    }
    this.replays.clear();
    this.streamed.clear();
  }

  private start(event: ToolInputEvent): void {
    const json = JSON.stringify(event.input);
    try {
      this.prime?.(event);
    } catch {
      /* Priming only helps bookkeeping; the replay still runs. */
    }
    const duration = Math.min(MAX_REPLAY_MS, Math.max(MIN_REPLAY_MS, (json.length / CHARS_PER_SECOND) * 1000));
    const startedAt = Date.now();
    const replay: Replay = {
      final: event,
      pending: [],
      timer: setInterval(() => {
        const progress = (Date.now() - startedAt) / duration;
        if (progress >= 1) {
          this.end(event.id);
          return;
        }
        const partial = parsePartialJson(json.slice(0, Math.ceil(json.length * progress)));
        if (partial) {
          this.safeEmit({ id: event.id, name: event.name, input: partial, streaming: true });
        }
      }, TICK_MS),
    };
    this.replays.set(event.id, replay);
  }

  private end(id: string): void {
    const replay = this.replays.get(id);
    if (!replay) {
      return;
    }
    clearInterval(replay.timer);
    this.replays.delete(id);
    this.safeEmit({ ...replay.final, streaming: false });
    for (const run of replay.pending) {
      try {
        run();
      } catch {
        /* One waiting callback failing must not strand the rest. */
      }
    }
  }

  private safeEmit(event: ToolInputEvent): void {
    try {
      this.emit(event);
    } catch {
      /* A display callback failing must not stop the replay. */
    }
  }
}
