import { READ_GUARD } from './contextGuards';

/** Self-contained Cordis plugin written next to the ACP patch (the engine is bundled). */
export const dshContextGuardSource = `import { readFileSync, statSync } from 'node:fs';
import { resolve, extname } from 'node:path';

export const name = 'unify-read-guard';
export function apply(ctx) {
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    if (exec.name !== 'read' || result.isError || decision.kind !== 'accept') return decision;
    const args = exec.arguments ?? {};
    if (args.offset != null || args.limit != null || args.ranges != null || typeof args.file_path !== 'string') return decision;
    const display = args.file_path;
    const file = resolve(exec.agent?.session?.header?.cwd ?? process.cwd(), result.meta?.path ?? result.value?.path ?? display);
    if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.svgz', '.pdf', '.ipynb'].includes(extname(file).toLowerCase())) return decision;
    let bytes, lines;
    try {
      const info = statSync(file);
      if (!info.isFile()) return decision;
      bytes = info.size;
      if (bytes <= ${READ_GUARD.maxBytes} && bytes < ${READ_GUARD.maxLines * 8}) return decision;
      if (bytes <= ${READ_GUARD.countLimitBytes}) {
        const buffer = readFileSync(file);
        if (buffer.subarray(0, 8192).includes(0)) return decision;
        lines = 0;
        for (const byte of buffer) if (byte === 10) lines++;
        if (buffer.length && buffer[buffer.length - 1] !== 10) lines++;
        if (bytes <= ${READ_GUARD.maxBytes} && lines <= ${READ_GUARD.maxLines}) return decision;
      }
    } catch { return decision; }
    const size = lines === undefined ? (bytes >= 1000000 ? (bytes / 1000000).toFixed(1) + ' MB' : Math.round(bytes / 1000) + ' KB')
      : lines.toLocaleString('en-US') + ' lines, ' + (bytes >= 1000000 ? (bytes / 1000000).toFixed(1) + ' MB' : Math.round(bytes / 1000) + ' KB');
    return { kind: 'block', feedback: [{ type: 'text', text: 'Read guard: ' + display + ' is too big to read whole (' + size + '). Search it for what you need first, then read only those parts: pass offset and limit (at most ${READ_GUARD.maxLines} lines), or read_file ranges.' }] };
  });
}
`;
