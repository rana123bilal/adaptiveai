import { expect, it, vi } from 'vitest';
import { createHistoryClient } from './historyClient';

const id = '3a2a3d92-d950-47fb-86f5-9bb4a496301f';
const input = { clientRequestId: 'a56d9771-58b8-42cd-9ffa-675fb63d298a', content: 'Hello', create: true };
const turn = {
  id: input.clientRequestId,
  sequence: 1,
  content: input.content,
  response: 'Hi',
  truncated: false,
};
const updatedAt = '2026-01-02T10:20:30.123456+00:00';
const conversation = { id, updatedAt, title: 'Hello' };
const signal = new AbortController().signal;

it('uses the account transport and keeps timestamp precision in pagination', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ conversations: [], nextCursor: null }))
    .mockResolvedValueOnce(Response.json({ conversation, turns: [turn], nextBefore: null }))
    .mockResolvedValueOnce(Response.json(conversation))
    .mockResolvedValueOnce(new Response(null, { status: 204 }));
  const api = createHistoryClient(request);
  await api.list({ id, updatedAt }, signal);
  const url = new URL(request.mock.calls[0]?.[0], 'https://example.test');
  expect(url.searchParams.get('beforeTime')).toBe(updatedAt);
  expect(url.searchParams.get('beforeId')).toBe(id);
  await api.messages(id, 3, signal);
  expect(request.mock.calls[1]?.[0]).toBe(`/conversations/${id}/messages?before=3`);
  await api.rename(id, 'Hello', signal);
  expect(request.mock.calls[2]?.[1]).toMatchObject({ method: 'PATCH', body: '{"title":"Hello"}' });
  await api.remove(id, signal);
  expect(request.mock.calls[3]?.[1].method).toBe('DELETE');
});

it('sends only the prompt, request ID and creation flag, rejecting mismatched replies', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(Response.json(turn))
    .mockResolvedValueOnce(Response.json({ ...turn, id }))
    .mockResolvedValueOnce(
      Response.json({
        conversation: { ...conversation, id: input.clientRequestId },
        turns: [turn],
        nextBefore: null,
      }),
    );
  const api = createHistoryClient(request);
  const extra = { ...input, history: ['untrusted'] };
  await expect(api.send(id, extra, signal)).resolves.toEqual(turn);
  expect(JSON.parse(request.mock.calls[0]?.[1].body)).toEqual(input);
  await expect(api.send(id, input, signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(api.messages(id, null, signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  await expect(api.remove('../me', signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
  expect(request).toHaveBeenCalledTimes(3);
});

it('never exposes storage diagnostics and will not assume a failed delete succeeded', async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ error: { code: 'HISTORY_UNAVAILABLE', message: 'private detail' } }, { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true }));
  const api = createHistoryClient(request);
  await expect(api.list(null, signal)).rejects.toMatchObject({
    code: 'HISTORY_UNAVAILABLE',
    message: expect.not.stringContaining('private detail'),
  });
  await expect(api.remove(id, signal)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
});

it.each([
  ['GEMINI_CONSENT_REQUIRED', 'Review the Gemini disclosure'],
  ['REGION_UNAVAILABLE', 'unavailable in your region'],
  ['USER_DAILY_LIMIT', 'daily limit of 5 Gemini sends'],
  ['PROJECT_DAILY_LIMIT', 'app has reached its daily Gemini limit'],
  ['PROJECT_BUSY', 'busy with other requests'],
  ['GENERATION_ALREADY_ATTEMPTED', 'Failed attempts count'],
  ['EMAIL_UNVERIFIED', 'Verify your email address'],
  ['QUOTA_UNAVAILABLE', 'couldn’t check the Gemini usage limit'],
])('explains %s without disclosing upstream diagnostics', async (code, guidance) => {
  const request = vi
    .fn()
    .mockResolvedValue(Response.json({ error: { code, message: 'private detail' } }, { status: 403 }));
  const api = createHistoryClient(request);
  const response = api.send(id, { ...input, acceptGemini: true }, signal);
  await expect(response).rejects.toMatchObject({ code, message: expect.stringContaining(guidance) });
  await expect(response).rejects.toMatchObject({ message: expect.not.stringContaining('private detail') });
  expect(JSON.parse(request.mock.calls[0]?.[1].body)).toEqual({ ...input, acceptGemini: true });
});
