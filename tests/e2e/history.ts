import type { ConversationSummary, SavedTurn, SaveMessageRequest } from '@adaptiveai/shared';
import { type BrowserContext, expect } from '@playwright/test';
import { accessToken } from './account';

// One server per browser test. The Worker and SQL integration suite verifies the actual writes.
export async function mockHistory(context: BrowserContext) {
  const saved = new Map<string, { conversation: ConversationSummary; turns: SavedTurn[] }>();
  await context.route('**/api/v1/conversations**', (route) => {
    const request = route.request();
    expect(request.headers().authorization).toBe(`Bearer ${accessToken}`);
    const url = new URL(request.url());
    const [, id, resource] = url.pathname.split('/conversations').at(-1)?.split('/') ?? [];
    const updatedAt = new Date().toISOString();
    if (!id) {
      const sorted = [...saved.values()]
        .map((item) => item.conversation)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      const start = sorted.findIndex((item) => item.id === url.searchParams.get('beforeId')) + 1;
      if (start) expect(url.searchParams.get('beforeTime')).toBe(sorted[start - 1]?.updatedAt);
      const conversations = sorted.slice(start, start + 25);
      const last = conversations.at(-1);
      const nextCursor =
        last && start + conversations.length < sorted.length
          ? { id: last.id, updatedAt: last.updatedAt }
          : null;
      return route.fulfill({ json: { conversations, nextCursor } });
    }
    const item = saved.get(id);
    if (request.method() === 'POST') {
      expect(resource).toBe('messages');
      const input: SaveMessageRequest = request.postDataJSON();
      expect(Object.keys(input).sort()).toEqual(['clientRequestId', 'content', 'create']);
      const result = item?.turns.find((t) => t.id === input.clientRequestId);
      if (result) return route.fulfill({ json: result });
      expect(input.create).toBe(!item);
      const conversation = item?.conversation ?? { id, title: input.content.slice(0, 48), updatedAt };
      const turns = item?.turns ?? [];
      const turn = {
        id: input.clientRequestId,
        sequence: turns.length * 2 + 1,
        content: input.content,
        response: `Reply to ${input.content}`,
        truncated: false,
      };
      saved.set(id, { conversation: { ...conversation, updatedAt }, turns: [...turns, turn] });
      return route.fulfill({ json: turn });
    }
    if (!item) return route.fulfill({ status: 404, json: { error: { code: 'NOT_FOUND' } } });
    if (request.method() === 'DELETE') {
      saved.delete(id);
      return route.fulfill({ status: 204 });
    }
    if (request.method() === 'PATCH') {
      item.conversation = { ...item.conversation, title: request.postDataJSON().title, updatedAt };
      return route.fulfill({ json: item.conversation });
    }
    const before = url.searchParams.get('before');
    const eligible = item.turns.filter((turn) => !before || turn.sequence < Number(before));
    const turns = eligible.slice(-20);
    const nextBefore = eligible.length > turns.length ? turns[0]?.sequence : null;
    return route.fulfill({ json: { conversation: item.conversation, turns, nextBefore } });
  });
  return saved;
}
