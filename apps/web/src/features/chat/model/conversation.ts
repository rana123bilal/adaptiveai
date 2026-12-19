/** Local tab state; server conversation records will have a separate contract. */
export type TurnState =
  | { status: 'sending' }
  | { status: 'completed'; response: string; truncated?: boolean }
  | { status: 'failed'; error: string }
  | { status: 'cancelled' };

export type Turn = { id: string; content: string } & TurnState;

export interface Conversation {
  id: string;
  title: string;
  draft: string;
  turns: Turn[];
}

export function createConversation(): Conversation {
  return { id: crypto.randomUUID(), title: 'New conversation', draft: '', turns: [] };
}

export function appendTurn(conversation: Conversation, id: string, content: string): Conversation {
  return {
    ...conversation,
    draft: '',
    title: conversation.turns.length === 0 ? content.slice(0, 48) : conversation.title,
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
