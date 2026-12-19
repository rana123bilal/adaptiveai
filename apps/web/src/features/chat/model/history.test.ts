import { MAX_HISTORY_CHARACTERS, MAX_HISTORY_MESSAGES, parseGeminiChatRequest } from '@adaptiveai/shared';
import { describe, expect, it } from 'vitest';
import type { Turn } from './conversation';
import { selectChatHistory } from './history';

function completed(id: string, content = `Question ${id}`, response = `Answer ${id}`): Turn {
  return { id, content, response, status: 'completed' };
}

describe('transient chat history', () => {
  it('includes only complete pairs before a retried turn, never later or failed turns', () => {
    const turns: Turn[] = [
      completed('first'),
      { id: 'failed', content: 'Failed question', status: 'failed', error: 'Request failed' },
      { id: 'cancelled', content: 'Stopped question', status: 'cancelled' },
      completed('second'),
      { id: 'target', content: 'Retry this', status: 'failed', error: 'Request failed' },
      completed('later'),
    ];
    expect(selectChatHistory(turns, 'target')).toEqual([
      { role: 'user', content: 'Question first' },
      { role: 'assistant', content: 'Answer first' },
      { role: 'user', content: 'Question second' },
      { role: 'assistant', content: 'Answer second' },
    ]);
    expect(selectChatHistory(turns, 'missing')).toEqual([]);
  });

  it('drops the oldest complete pairs to keep at most twelve messages', () => {
    const turns = Array.from({ length: 8 }, (_, index) => completed(String(index)));
    const history = selectChatHistory(turns);
    expect(history).toHaveLength(MAX_HISTORY_MESSAGES);
    expect(history[0]).toEqual({ role: 'user', content: 'Question 2' });
    expect(history.at(-1)).toEqual({ role: 'assistant', content: 'Answer 7' });
    expect(history.map((message) => message.role)).toEqual(
      Array.from({ length: 6 }, () => ['user', 'assistant']).flat(),
    );
  });

  it('drops oldest pairs to fit the character budget without splitting a pair', () => {
    const turns = [
      completed('old'),
      completed('a', 'u'.repeat(4_000), 'a'.repeat(8_000)),
      completed('b', 'v'.repeat(4_000), 'b'.repeat(8_000)),
    ];
    const history = selectChatHistory(turns);
    expect(history).toHaveLength(4);
    expect(history.reduce((total, message) => total + message.content.length, 0)).toBe(
      MAX_HISTORY_CHARACTERS,
    );
    expect(history[0]?.content).toBe('u'.repeat(4_000));
    expect(
      parseGeminiChatRequest({
        clientRequestId: '00000000-0000-4000-8000-000000000001',
        content: 'Continue',
        history,
      }).success,
    ).toBe(true);
  });

  it('returns no history for a new conversation and skips incomplete responses', () => {
    expect(selectChatHistory([])).toEqual([]);
    expect(
      selectChatHistory([
        // @ts-expect-error A completed turn must have a response. Defend against incomplete data at runtime too.
        { id: 'missing', content: 'No reply', status: 'completed' },
        { id: 'blank', content: 'No reply', status: 'completed', response: '   ' },
        { id: 'sending', content: 'Pending', status: 'sending' },
      ]),
    ).toEqual([]);
  });
});
