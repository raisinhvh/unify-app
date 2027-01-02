/** Repairs for what small Whisper writes when a clip holds little or no speech. */

/** The same one to six words five times or more in a row: Whisper stuck in a loop. Numbers can repeat on purpose. */
const LOOP = /(?<![\p{L}\p{N}])((?:[\p{L}'’]+[\s,.!?-]+){0,5}?[\p{L}'’]+)(?:[\s,.!?-]+\1(?![\p{L}\p{N}])){4,}/giu;
/** What Whisper writes for noise, and nobody dictates on its own. */
const NOISE_ONLY = /^(?:the|you|thank you|thanks for watching|thank you for watching)$/i;

/** `checked`: the speech detector heard speech in this clip, so short answers are kept as they are. */
export function tidyWhisper(text: string, checked: boolean): string {
  const tidy = text.replace(LOOP, '$1');
  const words = tidy.replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  return !words || !checked && NOISE_ONLY.test(words) ? '' : tidy;
}
