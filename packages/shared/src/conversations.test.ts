import { describe, expect, it } from 'vitest';
import {
  isConversationPage,
  isHistoryTimestamp,
  isMessagePage,
  isPreparedTurn,
  isSavedTurn,
  parseRenameConversation,
  parseSaveMessageRequest,
} from './index';

const id = 'a56d9771-58b8-42cd-9ffa-675fb63d298a';
const cursor = { id, updatedAt: '2026-01-03T11:12:13.123456+00:00' };
const conversation = { ...cursor, title: 'Example' };
const turn = { id, sequence: 1, content: 'Hello', response: 'Hi', truncated: false };
const ask = { clientRequestId: id, content: '  Hello  ', create: true };

describe('conversation contracts', () => {
  it('only accepts user-authored prompts and titles', () => {
    expect(parseSaveMessageRequest(ask)).toEqual({ success: true, data: { ...ask, content: 'Hello' } });
    expect(parseRenameConversation({ title: ' Project ' })).toEqual({
      success: true,
      data: { title: 'Project' },
    });
    for (const extra of [
      { userId: id },
      { history: [] },
      { response: 'Forgeries' },
      { model: 'override' },
      { role: 'assistant' },
      { create: 1 },
      { content: ' ' },
      { content: '\u0000' },
      { content: 'a'.repeat(4001) },
      { clientRequestId: 'bad' },
    ]) {
      expect(parseSaveMessageRequest({ ...ask, ...extra }).success).toBe(false);
    }
    for (const value of [
      { title: '' },
      { title: 'a\nb' },
      { title: 'a'.repeat(121) },
      { title: 'other', userId: id },
    ]) {
      expect(parseRenameConversation(value).success).toBe(false);
    }
  });

  it('retains explicit Gemini consent without inferring it from truthy or inherited values', () => {
    expect(parseSaveMessageRequest({ ...ask, acceptGemini: true })).toEqual({
      success: true,
      data: { ...ask, content: 'Hello', acceptGemini: true },
    });
    for (const acceptGemini of [false, undefined, null, 1, 'true', {}]) {
      expect(parseSaveMessageRequest({ ...ask, acceptGemini }).success).toBe(false);
    }
    const inherited = Object.assign(Object.create({ acceptGemini: true }), ask);
    expect(parseSaveMessageRequest(inherited)).toEqual({ success: true, data: { ...ask, content: 'Hello' } });
  });

  it('preserves timestamp precision and requires the next cursor to match the page boundary', () => {
    expect(isHistoryTimestamp('2026-02-31T12:15:00Z')).toBe(false);
    expect(parseSaveMessageRequest({ ...ask, content: '\ud800' }).success).toBe(false);
    const page = { conversations: [conversation], nextCursor: cursor };
    expect(isConversationPage(page)).toBe(true);
    expect(
      isConversationPage({ ...page, nextCursor: { ...cursor, updatedAt: '2026-01-03T11:12:13.123Z' } }),
    ).toBe(false);
    expect(isConversationPage({ ...page, conversations: [conversation, conversation] })).toBe(false);
    expect(isConversationPage({ conversations: [], nextCursor: null })).toBe(true);
    expect(isConversationPage({ conversations: [], nextCursor: cursor })).toBe(false);
  });

  it('requires complete, ordered pairs and rejects hidden data or mismatched pagination', () => {
    expect(isMessagePage({ conversation, turns: [turn], nextBefore: null })).toBe(true);
    for (const override of [
      { nextBefore: 5 },
      { turns: [turn, turn] },
      { turns: [{ ...turn, sequence: 0 }] },
      { conversation: { ...conversation, user_id: id } },
      { turns: [{ ...turn, response: '' }] },
    ]) {
      expect(isMessagePage({ conversation, turns: [turn], nextBefore: null, ...override })).toBe(false);
    }
    expect(isSavedTurn({ ...turn, token: 'sensitive' })).toBe(false);
    expect(isPreparedTurn({ turn: null, history: [turn] })).toBe(true);
    expect(isPreparedTurn({ turn, history: [] })).toBe(true);
    expect(isPreparedTurn({ turn: null, history: Array(7).fill(turn) })).toBe(false);
  });
});

it('accepts consent for exactly one provider and never converts Gemini consent to Workers AI consent', () => {
  const accepted = { ...ask, acceptWorkersAI: true };
  expect(parseSaveMessageRequest(accepted)).toEqual({
    success: true,
    data: { ...accepted, content: 'Hello' },
  });
  expect(parseSaveMessageRequest({ ...accepted, acceptGemini: true }).success).toBe(false);
  for (const acceptWorkersAI of [false, null, 1, 'true', undefined]) {
    expect(parseSaveMessageRequest({ ...ask, acceptWorkersAI }).success).toBe(false);
  }
});
