/** 'auto' follows free video memory; 'small' is Whisper; 'parakeet' stays on Parakeet however full the card is. */
export type VoiceModel = 'auto' | 'small' | 'parakeet';
export const VOICE_MODELS: readonly VoiceModel[] = ['auto', 'small', 'parakeet'];
export const normalizeVoiceModel = (value: unknown): VoiceModel =>
  VOICE_MODELS.includes(value as VoiceModel) ? value as VoiceModel : 'auto';
