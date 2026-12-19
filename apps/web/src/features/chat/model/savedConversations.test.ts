import type { ConversationSummary, SavedTurn } from '@adaptiveai/shared';
import { describe, expect, it } from 'vitest';
import { appendTurn, type Conversation, createConversation, setTurnState } from './conversation';
import { appendSummaries, confirmTurn, moveToFront, prependMessages } from './savedConversations';

const summary: ConversationSummary = {
  id: 'one',
  title: 'First topic',
  updatedAt: '2026-03-19T13:26:12.123456Z',
};

function reply(sequence: number, id = String(sequence)): SavedTurn {
  return { id, sequence, content: `Question ${id}`, response: `Answer ${id}`, truncated: true };
}

const initial: Conversation = {
  id: summary.id,
  title: 'Earlier title',
  saved: 'unloaded',
  draft: 'My draft',
  turns: [],
};

describe('saved conversations', () => {
  it('uses single-line titles and never cuts a character in half at the database title limit', () => {
    const title = `Opening\n\t  ${'x'.repeat(39)}😀extra`;
    const item = appendTurn(createConversation(), 'first', title);
    expect(item.title).toBe(`Opening ${'x'.repeat(39)}😀`);
    expect(item.turns[0]?.content).toBe(title);
  });

  it('marks a new conversation saved only on confirmation and preserves a draft typed while waiting', () => {
    const pending = appendTurn(createConversation(), 'first', 'Question first');
    expect(pending.saved).toBeUndefined();
    const stopped = setTurnState(pending, 'first', { status: 'cancelled' });
    expect(stopped.saved).toBeUndefined();
    const retried = setTurnState(stopped, 'first', { status: 'sending' });
    const saved = confirmTurn({ ...retried, draft: 'Next message' }, reply(1, 'first'));
    expect(saved.draft).toBe('Next message');
    expect(saved.saved).toEqual({ nextBefore: null });
    expect(saved.turns).toEqual([{ status: 'completed', ...reply(1, 'first') }]);
  });

  it('preserves local edits across overlapping conversation pages and never resurrects deleted chats', () => {
    const second = { ...summary, id: 'two', title: 'Second topic' };
    const merged = appendSummaries([initial], [summary, second]);
    expect(merged).toHaveLength(2);
    expect(merged[0]).toBe(initial);
    expect(merged[1]).toMatchObject({ id: 'two', saved: 'unloaded', draft: '', turns: [] });
    const renamed = moveToFront(merged, 'two', (item) => ({ ...item, title: 'New title' }));
    expect(renamed[0]?.title).toBe('New title');
    expect(renamed[1]).toBe(initial);
    expect(moveToFront(renamed, 'removed', () => initial)).toBe(renamed);
  });

  it('prepends older replies without losing the current draft, edits or scroll anchor', () => {
    const recent = prependMessages(initial, {
      conversation: summary,
      turns: [reply(5), reply(7)],
      nextBefore: 5,
    });
    expect(recent.title).toBe(summary.title);
    expect(recent.saved).toEqual({ nextBefore: 5 });
    const merged = prependMessages(
      { ...recent, title: 'Renamed' },
      {
        conversation: summary,
        turns: [reply(1), reply(3), reply(5)],
        nextBefore: null,
      },
    );
    expect(merged.turns.map((turn) => turn.id)).toEqual(['1', '3', '5', '7']);
    expect(merged.turns.at(-1)).toBe(recent.turns.at(-1));
    expect(merged.title).toBe('Renamed');
    expect(merged.draft).toBe(initial.draft);
    expect(merged.saved).toEqual({ nextBefore: null });
  });

  it.each([
    { sequence: 5, order: ['3', 'target', '7'] },
    { sequence: 9, order: ['3', '7', 'target'] },
  ])('restores a retried reply at server sequence $sequence without duplication', ({ sequence, order }) => {
    const recent = prependMessages(initial, { conversation: summary, turns: [reply(3)], nextBefore: 3 });
    const target = appendTurn(recent, 'target', 'Question target');
    const interrupted = setTurnState(target, 'target', { status: 'failed', error: 'Network' });
    const later = confirmTurn(appendTurn(interrupted, '7', 'Question 7'), reply(7));
    const retry = setTurnState(later, 'target', { status: 'sending' });
    const result = confirmTurn(retry, reply(sequence, 'target'));
    expect(result.turns.map((turn) => turn.id)).toEqual(order);
    expect(result.saved).toEqual({ nextBefore: 3 });
    expect(confirmTurn(result, reply(sequence, 'target'))).toEqual(result);
  });
});
