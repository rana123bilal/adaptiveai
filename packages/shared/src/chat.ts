export const WORKERS_AI_MODEL = '@cf/openai/gpt-oss-20b';

export const MAX_MESSAGE_LENGTH = 4_000;
export const MAX_RESPONSE_LENGTH = 8_000;
export const MAX_HISTORY_MESSAGES = 12;
export const MAX_HISTORY_CHARACTERS = 24_000;

/** Transient, untrusted browser context; never a canonical server transcript. */
export interface ChatContextMessage {
  role: 'user' | 'assistant';
  content: string;
}
