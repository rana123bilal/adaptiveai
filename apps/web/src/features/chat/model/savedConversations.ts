import type { ConversationSummary, MessagePage, SavedTurn } from '@adaptiveai/shared';
import type { Conversation, Turn } from './conversation';

/** Keep the local copy of any chat that moved between pages, including its draft. */
export function appendSummaries(items: Conversation[], summaries: ConversationSummary[]): Conversation[] {
  const known = new Set(items.map((item) => item.id));
  const additions = summaries
    .filter(({ id }) => !known.has(id))
    .map(({ id, title }): Conversation => ({ id, title, draft: '', turns: [], saved: 'unloaded' }));
  return [...items, ...additions];
}

function completed(turn: SavedTurn): Turn {
  return { ...turn, status: 'completed' };
}

export function prependMessages(item: Conversation, page: MessagePage): Conversation {
  const known = new Set(item.turns.map((turn) => turn.id));
  const additions = page.turns.filter(({ id }) => !known.has(id)).map(completed);
  return {
    ...item,
    title: item.saved === 'unloaded' ? page.conversation.title : item.title,
    saved: { nextBefore: page.nextBefore },
    turns: [...additions, ...item.turns],
  };
}

/** A retry can recover a lost response or commit after a later prompt. Trust the server order. */
export function confirmTurn(item: Conversation, saved: SavedTurn): Conversation {
  const turns = item.turns.filter(({ id }) => id !== saved.id);
  const later = turns.findIndex(
    (turn) => turn.status === 'completed' && (turn.sequence ?? 0) > saved.sequence,
  );
  turns.splice(later < 0 ? turns.length : later, 0, completed(saved));
  return {
    ...item,
    saved: item.saved ?? { nextBefore: null },
    turns,
  };
}

export function moveToFront(items: Conversation[], id: string, update: (item: Conversation) => Conversation) {
  const item = items.find((item) => item.id === id);
  if (!item) return items;
  return [update(item), ...items.filter((item) => item.id !== id)];
}
