import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { startsServer } from '../dist/runtime/serverCommands.mjs';
import { dshServerGuardSource } from '../dist/runtime/dshServerGuard.mjs';
import { DshShells } from '../dist/runtime/dshShells.mjs';
import { handleContextHook } from '../dist/runtime/contextHookLogic.mjs';

const SERVERS = [
  'npm run dev',
  'npm start',
  'cd "my app" && npm run dev -- --port 3000',
  'npm --prefix web run dev',
  'PORT=3000 pnpm dev',
  '$env:PORT = "3000"; npm run dev',
  'npm run dev > log.txt 2>&1 & sleep 5; curl localhost:3000',
  'nohup npm run dev &',
  'npx vite --config src/renderer/vite.config.ts --port 5199 --strictPort',
  'npx -y serve dist',
  'pnpm exec next dev',
  'python -m http.server 8000',
  'python serve.py',
  '& "C:\\Program Files\\Python\\python.exe" "tools\\serve.py" 8080',
  'python manage.py runserver',
  'uvicorn app:app --reload',
  'node server.js',
  'rojo serve default.project.json',
  'npx tsc --noEmit --watch',
  'tsc -w',
  'docker compose up',
  'bash -c "npm run dev"',
  'cmd /c "npm run dev"',
  "Start-Process npm -ArgumentList 'run','dev' -WindowStyle Hidden",
  'Start-Process -FilePath python -ArgumentList "-m http.server 8000"',
  'Start-Job { npm run dev }',
];

const ORDINARY = [
  'npm test',
  'npm run build',
  'npm run start:test',
  'npm install serve',
  'npx vite build',
  'git commit -m "npm run dev now works"',
  'git commit -m "fix: start; npm run dev"',
  'grep -rn "npm run dev" .',
  'rg "vite|next dev" src',
  'cat server.js',
  'node --check server.js',
  'node --test test/server.test.js',
  'node -e "setInterval(()=>{}, 1000)"',
  'python -m py_compile serve.py',
  'python build-server.py',
  'docker compose up -d',
  'npx jest --watch=false',
  'npx vite --help',
  'rojo build -o game.rbxl',
  "cat > run.sh <<'EOF'\nnpm run dev\nEOF",
  "@'\nnpm run dev\n'@ | Set-Content run.ps1",
  'echo hi # npm run dev',
  'Start-Process notepad',
  'sleep 5 && curl -s localhost:3000',
];

test('servers and watchers are recognised, and text that only mentions them is not', () => {
  for (const command of SERVERS) assert.equal(startsServer(command), true, command);
  for (const command of ORDINARY) assert.equal(startsServer(command), false, command);
});

test('Claude Code may start a server only with run_in_background', () => {
  const call = (tool, input, route = 'claude') => handleContextHook(route, { hook_event_name: 'PreToolUse', tool_name: tool, tool_input: input, cwd: process.cwd() });
  for (const tool of ['Bash', 'PowerShell']) {
    const refused = call(tool, { command: 'npm run dev' }).hookSpecificOutput;
    assert.equal(refused.permissionDecision, 'deny');
    assert.match(refused.permissionDecisionReason, /run_in_background: true/);
    assert.equal(call(tool, { command: 'npm run dev', run_in_background: true }), undefined);
  }
  assert.equal(call('Bash', { command: 'npm run dev' }, 'codex'), undefined, 'Codex keeps long commands running by itself');
});

test('the DSH plugin may start a server only with run_in_background', async () => {
  const plugin = await import(`data:text/javascript;base64,${Buffer.from(dshServerGuardSource).toString('base64')}`);
  let handler;
  plugin.apply({ on: (event, callback) => { assert.equal(event, 'tools/pre-execute'); handler = callback; } });
  const run = (name, args) => handler({ name, arguments: args }, async () => ({ kind: 'allow' }));
  const refused = await run('pwsh', { command: 'npm run dev' });
  assert.equal(refused.kind, 'deny');
  assert.match(refused.reason, /run_in_background: true/);
  assert.equal((await run('pwsh', { command: 'npm run dev', run_in_background: true })).kind, 'allow');
  assert.equal((await run('bash', { command: 'npm test' })).kind, 'allow');
  assert.equal((await run('read', { file_path: 'server.js' })).kind, 'allow');
});

test('the DSH watchdog leaves background commands alone', () => {
  const runner = (pid, command) => ({ pid, ppid: 1, cpuMs: 0, ioBytes: 0, command: `node C:\\app\\dsh-subprocess-local\\lib\\runner.js -- pwsh.exe -Command "$OutputEncoding = x; ${command}"` });
  const shells = new DshShells();
  shells.started('pwsh', { command: 'python "my tools\\serve.py"', run_in_background: true });
  shells.started('pwsh', { command: 'npm test' });
  shells.started('pwsh', { command: 'Start-Sleep 300; "done"' });
  shells.started('pwsh', { command: 'python "my tools\\serve.py" --check' });
  const samples = [
    { pid: 1, ppid: 0, command: 'dsh', cpuMs: 0, ioBytes: 0 },
    runner(10, 'python \\"my tools\\serve.py\\"'),
    runner(11, 'npm test'),
    runner(12, 'Start-Sleep 300; \\"done\\"'),
    runner(13, 'python \\"my tools\\serve.py\\" --check'),
  ];
  assert.deepEqual(shells.rules.find(samples, 1).map(sample => sample.pid), [11, 12, 13]);
  assert.equal(shells.rules.idleMs(samples[2], 60_000), 60_000);
  assert.equal(shells.rules.idleMs(samples[3], 60_000), 600_000);
});
