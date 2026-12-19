import { describe, expect, it } from 'vitest';
import { appendTurn, createConversation, setTurnState } from './conversation';

describe('conversation turns', () => {
  it('clears only the submitted draft and keeps the first prompt as the title', () => {
    const prompt = 'A long opening question about the architecture of this project';
    const initial = { ...createConversation(), draft: prompt };
    const first = appendTurn(initial, 'first', prompt);
    expect(initial.draft).toBe(prompt);
    expect(initial.turns).toEqual([]);
    expect(first.draft).toBe('');
    expect(first.title).toBe(prompt.slice(0, 48));
    expect(first.turns).toEqual([{ id: 'first', content: prompt, status: 'sending' }]);

    const answered = setTurnState(first, 'first', { status: 'completed', response: 'Answer' });
    const second = appendTurn(answered, 'second', 'Another question');
    expect(second.title).toBe(first.title);
    expect(second.turns).toHaveLength(2);
  });

  it.each([{ status: 'failed', error: 'Request failed' }, { status: 'cancelled' }] as const)(
    'retries a $status turn in place without carrying over the previous attempt',
    (state) => {
      const first = appendTurn(createConversation(), 'first', 'Question');
      const interrupted = setTurnState(first, 'first', state);
      const later = appendTurn(interrupted, 'second', 'Another question');
      const answered = setTurnState(later, 'second', { status: 'completed', response: 'Another answer' });
      const current = { ...answered, draft: 'An unfinished thought' };
      const retry = setTurnState(current, 'first', { status: 'sending' });

      expect(retry.turns[0]).toEqual({ id: 'first', content: 'Question', status: 'sending' });
      expect(current.turns[0]).toMatchObject(state);
      expect(retry.turns[1]).toBe(current.turns[1]);
      expect(retry.draft).toBe(current.draft);

      const result = setTurnState(retry, 'first', {
        status: 'completed',
        response: 'Answer',
        truncated: true,
      });
      expect(result.turns).toEqual([
        { id: 'first', content: 'Question', status: 'completed', response: 'Answer', truncated: true },
        current.turns[1],
      ]);
      expect(result.draft).toBe(current.draft);
    },
  );
});
