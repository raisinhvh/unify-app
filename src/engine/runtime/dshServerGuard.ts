import { SERVER_ROUTE_MESSAGE, startsServer } from './serverCommands';

/** Self-contained Cordis plugin written next to the ACP patch: refuses servers that are not sent with run_in_background. */
export const dshServerGuardSource = `const startsServer = ${startsServer.toString()};

export const name = 'unify-server-guard';
export function apply(ctx) {
  ctx.on('tools/pre-execute', async (exec, next) => {
    try {
      const args = exec.arguments ?? {};
      if ((exec.name === 'pwsh' || exec.name === 'bash') && args.run_in_background !== true && typeof args.command === 'string' && startsServer(args.command)) {
        return { kind: 'deny', reason: ${JSON.stringify(SERVER_ROUTE_MESSAGE)} };
      }
    } catch { /* A failed check must never block a command. */ }
    return next();
  });
}
`;
