/** Only completed, server-confirmed turns have a durable sequence. */
export type TurnState =
  | { status: 'sending' }
  | { status: 'completed'; response: string; truncated?: boolean; sequence?: number }
  | { status: 'failed'; error: string; retryable?: boolean }
  | { status: 'cancelled' };

export type Turn = { id: string; content: string } & TurnState;

export interface Conversation {
  id: string;
  title: string;
  draft: string;
  turns: Turn[];
  /** Absent on a guest chat or before the first confirmed reply. */
  saved?: 'unloaded' | { nextBefore: number | null };
}

export function createConversation(): Conversation {
  return { id: crypto.randomUUID(), title: 'New conversation', draft: '', turns: [] };
}

function openingTitle(content: string) {
  const title = content.trim().replace(/[\s\p{Cc}]+/gu, ' ');
  return Array.from(title).slice(0, 48).join('').trim() || 'New conversation';
}

export function appendTurn(conversation: Conversation, id: string, content: string): Conversation {
  return {
    ...conversation,
    draft: '',
    title:
      !conversation.saved && conversation.turns.length === 0 ? openingTitle(content) : conversation.title,
    turns: [...conversation.turns, { id, content, status: 'sending' }],
  };
}

export function setTurnState(conversation: Conversation, turnId: string, state: TurnState): Conversation {
  return {
    ...conversation,
    // Preserve the prompt but discard any error or response from the previous attempt.
    turns: conversation.turns.map((turn) =>
      turn.id === turnId ? { id: turn.id, content: turn.content, ...state } : turn,
    ),
  };
}
