/**
 * One route for servers and watchers: the shell tool's run_in_background option. Sent as a normal command, a server holds
 * the agent up and then looks like a hung command to the watchdog (stuckCommands.ts); detached with & or Start-Process,
 * nothing keeps track of it. Claude Code (contextHookLogic.ts) and DSH (dshServerGuard.ts) refuse those before they run.
 * Codex and Cursor have no such option on their shell tools and no watchdog, so they only get the instruction.
 */

export const SERVER_ROUTE_MESSAGE = 'Not run: this starts a server or watcher that keeps running. Unify has one way to start those: '
  + 'call the shell tool again with run_in_background: true and only the server in that command (no &, nohup, Start-Process or Start-Job). '
  + 'Then check it with separate commands, and stop it when you are done.';

/**
 * True when a shell command (bash, PowerShell or cmd) starts a well-known server or watcher. Text that only mentions one,
 * such as a search pattern, a commit message or a heredoc, does not count.
 * Its source is copied into the DSH plugin with toString(), so it must not use anything outside its own body.
 */
export function startsServer(command: string): boolean {
  const SCRIPT = /^(?:dev|start|serve|watch|preview|storybook)(?:[:_-].*)?$/i;
  const ONE_SHOT = /build|test|check|lint|install|setup|stop|kill/i;
  const SERVER_FILE = /^(?:(?:dev|http|web|static|api|app|mock|test|preview|local)[-_]?)?(?:serve|server)\.(?:py|[cm]?[jt]sx?)$/i;
  const SERVERS = /^(?:http-server|live-server|serve|json-server|uvicorn|gunicorn|hypercorn|waitress-serve|nodemon|ts-node-dev|webpack-dev-server|browser-sync|ngrok|http\.server)$/;
  const WITH_SUBCOMMAND = /^(?:next|nuxt|nuxi|astro|remix|wrangler|ng|gatsby|expo|vitepress|docusaurus|storybook|rojo|argon|hugo|jekyll|mkdocs|webpack|react-scripts|vue-cli-service|electron-vite|tauri|firebase|cargo|dotnet|rails|flask|ollama|caddy|streamlit|jupyter|tsx)$/;
  const SUBCOMMAND = /^(?:dev|start|serve|server|preview|develop|watch|runserver|emulators:start)$/;
  const WATCHERS = /^(?:tsc|esbuild|webpack|rollup|vite|vitest|jest|tailwindcss|sass|tsup|node|tsx|bun|deno)$/;
  const SHORT_WATCH = /^(?:tsc|webpack|rollup|tailwindcss|sass)$/;

  /** Splits a command line into its separate commands, each a list of words without quotes. */
  const split = (text: string): string[][] => {
    const commands: string[][] = [];
    let words: string[] = [];
    let word = '';
    let started = false;
    let quote = '';
    const endWord = (): void => {
      if (started) words.push(word);
      word = '';
      started = false;
    };
    const endCommand = (): void => {
      endWord();
      if (words.length) commands.push(words);
      words = [];
    };
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      const next = text[index + 1];
      if (quote) {
        if (character === '\\' && next === quote && quote === '"') {
          word += next;
          index += 1;
        } else if (character === quote) quote = '';
        else word += character;
      } else if (character === '"' || character === '\'') {
        quote = character;
        started = true;
      } else if ((character === '\\' || character === '`') && (next === '\n' || next === '\r')) {
        endWord();
        index += next === '\r' ? 2 : 1;
      } else if (character === '#' && !started) {
        while (index + 1 < text.length && text[index + 1] !== '\n') index += 1;
      } else if (character === '&' && (text[index - 1] === '>' || next === '>')) {
        word += character;
      } else if (';|&\n(){}'.includes(character)) endCommand();
      else if (/\s/.test(character)) endWord();
      else {
        word += character;
        started = true;
      }
    }
    endCommand();
    return commands;
  };

  const serves = (words: string[]): boolean => {
    let rest = words;
    while (rest.length && /^\w+=/.test(rest[0])) rest = rest.slice(1);
    if (!rest.length) return false;
    const name = (rest[0].split(/[\\/]/).pop() ?? '').toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
    const args = rest.slice(1);
    const positional = args.filter(arg => !arg.startsWith('-'));
    const dropFlags = (list: string[]): string[] => {
      let from = 0;
      while (from < list.length && list[from].startsWith('-')) from += 1;
      return list.slice(from);
    };

    if (/^(?:exec|sudo|env|time|command|call|winpty|cross-env|nohup|setsid|npx|bunx|pnpx)$/.test(name)) return serves(dropFlags(args));
    if (/^(?:bash|sh|zsh|cmd|powershell|pwsh)$/.test(name)) {
      const at = args.findIndex(arg => /^(?:-l?c|\/c|\/k|-command)$/i.test(arg));
      return at >= 0 && split(args.slice(at + 1).join(' ')).some(serves);
    }
    if (/^(?:start-process|saps|start)$/.test(name)) {
      const launched: string[] = [];
      for (let index = 0; index < args.length; index += 1) {
        if (/^-(?:WindowStyle|WorkingDirectory|RedirectStandard\w+|Verb)$/i.test(args[index])) index += 1;
        else if (!/^(?:-(?:FilePath|ArgumentList|Args|NoNewWindow|PassThru|Wait)|\/b|\/min)$/i.test(args[index])) launched.push(...args[index].split(/[\s,]+/).filter(Boolean));
      }
      return serves(launched);
    }

    if (args.some(arg => /^(?:--help|-h|--version)$/.test(arg))) return false;
    if (WATCHERS.test(name) && args.some(arg => /^--(?:watch|watchAll|serve)(?:=(?!false).*)?$/.test(arg) || (arg === '-w' && SHORT_WATCH.test(name)))) return true;
    if (/^(?:npm|pnpm|yarn|bun)$/.test(name)) {
      const plain: string[] = [];
      for (let index = 0; index < args.length && args[index] !== '--'; index += 1) {
        if (/^(?:--prefix|-C|--dir|--cwd|--filter|-F|-w|--workspace)$/.test(args[index])) index += 1;
        else if (!args[index].startsWith('-')) plain.push(args[index]);
      }
      if (/^(?:exec|dlx|x)$/.test(plain[0] ?? '')) return serves(dropFlags(args.slice(args.indexOf(plain[0]) + 1)));
      const script = /^run(?:-script)?$/.test(plain[0] ?? '') ? plain[1] : plain[0];
      if (!script) return false;
      return (SCRIPT.test(script) && !ONE_SHOT.test(script)) || (name === 'bun' && SERVER_FILE.test(script.split(/[\\/]/).pop() ?? ''));
    }
    if (SERVERS.test(name)) return true;
    if (name === 'vite') return !positional.some(arg => arg === 'build' || arg === 'optimize');
    if (WITH_SUBCOMMAND.test(name) && positional.slice(0, 2).some(arg => SUBCOMMAND.test(arg))) return true;
    if (/^(?:flask|caddy|streamlit)$/.test(name)) return positional.includes('run');
    if (name === 'jupyter') return /^(?:lab|notebook)$/.test(positional[0] ?? '');
    if (name === 'rails') return positional[0] === 's';
    if (name === 'php') return args.includes('-S') || (positional[0] === 'artisan' && positional[1] === 'serve');
    if (name === 'docker-compose' || (name === 'docker' && positional[0] === 'compose')) {
      return positional.includes('up') && !args.some(arg => /^(?:-d|--detach|--wait)$/.test(arg));
    }
    if (/^(?:python[\d.]*|py)$/.test(name)) {
      const module = args.indexOf('-m');
      if (module >= 0) return serves(args.slice(module + 1));
      if (args.includes('-c')) return false;
      if (/(?:^|[\\/])manage\.py$/.test(positional[0] ?? '')) return positional[1] === 'runserver';
      return SERVER_FILE.test((positional[0] ?? '').split(/[\\/]/).pop() ?? '');
    }
    if (/^(?:node|tsx|ts-node|deno)$/.test(name)) {
      if (args.some(arg => /^(?:-e|--eval|-p|--print|-c|--check|--test)$/.test(arg))) return false;
      const file = name === 'deno' && positional[0] === 'run' ? positional[1] : positional[0];
      return SERVER_FILE.test((file ?? '').split(/[\\/]/).pop() ?? '');
    }
    return false;
  };

  const text = command
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|$)/g, ' ')
    .replace(/@(['"])\r?\n[\s\S]*?\n\1@/g, ' ');
  return split(text).some(serves);
}
