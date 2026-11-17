import {
  MAX_HISTORY_CHARACTERS, MAX_HISTORY_MESSAGES, type ChatContextMessage,
} from '@adaptiveai/shared';
import type { Turn } from './model';

/** Transient context only: keep the newest complete pairs before the target turn. */
export function selectChatHistory(turns: readonly Turn[], beforeTurnId?: string): ChatContextMessage[] {
  const end = beforeTurnId === undefined ? turns.length : turns.findIndex((turn) => turn.id === beforeTurnId);
  const history: ChatContextMessage[] = [];
  let characters = 0;

  for (let index = end - 1; index >= 0; index -= 1) {
    const turn = turns[index]!;
    if (turn.status !== 'completed' || !turn.response?.trim()) continue;
    const pairCharacters = turn.content.length + turn.response.length;
    if (history.length + 2 > MAX_HISTORY_MESSAGES || characters + pairCharacters > MAX_HISTORY_CHARACTERS) break;
    history.unshift(
      { role: 'user', content: turn.content },
      { role: 'assistant', content: turn.response },
    );
    characters += pairCharacters;
  }
  return history;
}
