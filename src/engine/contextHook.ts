import { handleContextHook } from './runtime/contextHookLogic';

let text = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { text += chunk; });
process.stdin.on('end', () => {
  try {
    const input = JSON.parse(text.replace(/^﻿/, ''));
    const result = handleContextHook(process.argv[2] as 'claude' | 'codex', input);
    if (result) process.stdout.write(JSON.stringify(result));
  } catch {
    // Hooks are advisory; an invalid invocation must never break a tool call.
  }
});
