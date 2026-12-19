import { MAX_HISTORY_MESSAGES, MAX_MESSAGE_LENGTH, MAX_RESPONSE_LENGTH } from './chat';
import { hasOnlyKeys, isRecord, isUuid, parseContent, type RequestValidation } from './validation';

export const MAX_TITLE_LENGTH = 120;

export interface ConversationCursor {
  id: string;
  updatedAt: string;
}

export interface ConversationSummary extends ConversationCursor {
  title: string;
}

export interface ConversationPage {
  conversations: ConversationSummary[];
  nextCursor: ConversationCursor | null;
}

export interface SaveMessageRequest {
  clientRequestId: string;
  content: string;
  create: boolean;
  acceptGemini?: true;
  acceptWorkersAI?: true;
}

/** One committed user/assistant pair. The ID is stable across retries. */
export interface SavedTurn {
  id: string;
  sequence: number;
  content: string;
  response: string;
  truncated: boolean;
}

export interface MessagePage {
  conversation: ConversationSummary;
  turns: SavedTurn[];
  nextBefore: number | null;
}

export interface PreparedTurn {
  turn: SavedTurn | null;
  history: SavedTurn[];
}

export function parseSaveMessageRequest(value: unknown): RequestValidation<SaveMessageRequest> {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['clientRequestId', 'content', 'create', 'acceptGemini', 'acceptWorkersAI']) ||
    ('acceptGemini' in value && value.acceptGemini !== true) ||
    ('acceptWorkersAI' in value && value.acceptWorkersAI !== true) ||
    ('acceptGemini' in value && 'acceptWorkersAI' in value) ||
    !isUuid(value.clientRequestId) ||
    typeof value.create !== 'boolean'
  ) {
    return { success: false, message: 'Send a request ID, a message and a creation flag.' };
  }
  const content = parseContent(value.content, MAX_MESSAGE_LENGTH);
  if (!content || content.includes('\0') || /\p{Cs}/u.test(content)) {
    return { success: false, message: 'Use between 1 and 4,000 characters.' };
  }
  const data: SaveMessageRequest = { clientRequestId: value.clientRequestId, content, create: value.create };
  if (Object.hasOwn(value, 'acceptGemini') && value.acceptGemini === true) data.acceptGemini = true;
  if (Object.hasOwn(value, 'acceptWorkersAI') && value.acceptWorkersAI === true) data.acceptWorkersAI = true;
  return { success: true, data };
}

export function parseRenameConversation(value: unknown): RequestValidation<{ title: string }> {
  const title =
    isRecord(value) && hasOnlyKeys(value, ['title']) && parseContent(value.title, MAX_TITLE_LENGTH);
  if (!title || /[\p{Cc}\p{Cs}]/u.test(title)) {
    return { success: false, message: 'Use a single-line title between 1 and 120 characters.' };
  }
  return { success: true, data: { title } };
}

// Preserve server microseconds. Rounding a time cursor to JS milliseconds can skip rows.
export function isHistoryTimestamp(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().startsWith(value.slice(0, 10))
  );
}

export function isConversationSummary(value: unknown): value is ConversationSummary {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ['id', 'title', 'updatedAt']) &&
    isUuid(value.id) &&
    isHistoryTimestamp(value.updatedAt) &&
    parseRenameConversation({ title: value.title }).success
  );
}

export function isConversationPage(value: unknown): value is ConversationPage {
  if (!isRecord(value) || !hasOnlyKeys(value, ['conversations', 'nextCursor'])) return false;
  const { conversations, nextCursor } = value;
  if (
    !Array.isArray(conversations) ||
    conversations.length > 25 ||
    !conversations.every(isConversationSummary) ||
    new Set(conversations.map((c) => c.id)).size !== conversations.length
  )
    return false;
  const last = conversations.at(-1);
  return (
    nextCursor === null ||
    (isRecord(nextCursor) &&
      hasOnlyKeys(nextCursor, ['id', 'updatedAt']) &&
      last !== undefined &&
      nextCursor.id === last.id &&
      nextCursor.updatedAt === last.updatedAt)
  );
}

export function isSavedTurn(value: unknown): value is SavedTurn {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ['id', 'sequence', 'content', 'response', 'truncated']) &&
    isUuid(value.id) &&
    typeof value.sequence === 'number' &&
    Number.isSafeInteger(value.sequence) &&
    value.sequence > 0 &&
    !!parseContent(value.content, MAX_MESSAGE_LENGTH) &&
    !!parseContent(value.response, MAX_RESPONSE_LENGTH) &&
    typeof value.truncated === 'boolean'
  );
}

function orderedTurns(value: unknown, limit: number): value is SavedTurn[] {
  if (!Array.isArray(value) || value.length > limit || !value.every(isSavedTurn)) return false;
  return (
    new Set(value.map((t) => t.id)).size === value.length &&
    value.every((turn, i) => turn.sequence > (value[i - 1]?.sequence ?? 0))
  );
}

export function isMessagePage(value: unknown): value is MessagePage {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ['conversation', 'turns', 'nextBefore']) &&
    isConversationSummary(value.conversation) &&
    orderedTurns(value.turns, 20) &&
    (value.nextBefore === null || (value.turns.length > 0 && value.nextBefore === value.turns[0]?.sequence))
  );
}

export function isPreparedTurn(value: unknown): value is PreparedTurn {
  return (
    isRecord(value) &&
    hasOnlyKeys(value, ['turn', 'history']) &&
    (value.turn === null || isSavedTurn(value.turn)) &&
    orderedTurns(value.history, MAX_HISTORY_MESSAGES / 2)
  );
}
