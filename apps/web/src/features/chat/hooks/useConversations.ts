import type { ConversationCursor } from '@adaptiveai/shared';
import { useCallback, useEffect, useState } from 'react';
import { ChatRequestError } from '../api/chatClient';
import type { HistoryClient } from '../api/historyClient';
import { type Conversation, createConversation } from '../model/conversation';
import { appendSummaries, moveToFront, prependMessages } from '../model/savedConversations';

type PageState = { status: 'ready' | 'loading' } | { status: 'error'; message: string };

export interface HistoryPage {
  state: PageState;
  load: () => void;
}

function readError(error: unknown, fallback: string): PageState {
  return { status: 'error', message: error instanceof ChatRequestError ? error.message : fallback };
}

/** The workspace is keyed by verified owner. Its list and transcript requests die with it. */
export function useConversations(history?: HistoryClient) {
  const [conversations, setConversations] = useState<Conversation[]>(() => [createConversation()]);
  const first = conversations[0];
  const [activeId, setActiveId] = useState(first?.id);
  const [cursor, setCursor] = useState<ConversationCursor | null>(null);
  const [list, setList] = useState<PageState>({ status: history ? 'loading' : 'ready' });
  const [messages, setMessages] = useState<PageState>({ status: 'ready' });

  if (!first) throw new Error('A chat session must contain at least one conversation.');
  const active = conversations.find((item) => item.id === activeId) ?? first;
  const before = active.saved && active.saved !== 'unloaded' ? active.saved.nextBefore : null;
  const openingList = cursor === null && list.status !== 'ready';
  const openingChat = active.saved === 'unloaded';

  const updateConversation = useCallback(
    (id: string, update: (item: Conversation) => Conversation, recent = false) => {
      setConversations((items) =>
        recent ? moveToFront(items, id, update) : items.map((item) => (item.id === id ? update(item) : item)),
      );
    },
    [],
  );

  useEffect(() => {
    if (!history || list.status !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    void history.list(cursor, signal).then(
      (page) => {
        if (signal.aborted) return;
        const latest = page.conversations[0];
        if (cursor) {
          setConversations((items) => appendSummaries(items, page.conversations));
        } else if (latest) {
          setConversations(appendSummaries([], page.conversations));
          setActiveId(latest.id);
          setMessages({ status: 'loading' });
        }
        setCursor(page.nextCursor);
        setList({ status: 'ready' });
      },
      (error: unknown) => {
        if (!signal.aborted) setList(readError(error, 'Could not load your conversations.'));
      },
    );
    return () => controller.abort();
  }, [history, list.status, cursor]);

  useEffect(() => {
    if (!history || messages.status !== 'loading') return;
    const controller = new AbortController();
    const { signal } = controller;
    void history.messages(active.id, before, signal).then(
      (page) => {
        if (signal.aborted) return;
        updateConversation(active.id, (item) => prependMessages(item, page));
        setMessages({ status: 'ready' });
      },
      (error: unknown) => {
        if (!signal.aborted) setMessages(readError(error, 'Could not load messages for this conversation.'));
      },
    );
    return () => controller.abort();
  }, [history, active.id, messages.status, before, updateConversation]);

  function activate(item: Conversation) {
    setActiveId(item.id);
    setMessages({ status: item.saved === 'unloaded' ? 'loading' : 'ready' });
  }

  function newConversation() {
    if (openingList) return;
    const empty = conversations.find((item) => !item.saved && !item.turns.length && !item.draft);
    if (empty) return activate(empty);
    const created = createConversation();
    setConversations((items) => [created, ...items]);
    activate(created);
  }

  function selectConversation(id: string) {
    const target = conversations.find((item) => item.id === id);
    if (target) activate(target);
  }

  async function rename(id: string, title: string, signal: AbortSignal) {
    if (!history) return;
    const saved = await history.rename(id, title, signal);
    if (!signal.aborted) updateConversation(id, (item) => ({ ...item, title: saved.title }), true);
  }

  async function remove(id: string, signal: AbortSignal) {
    if (!history) return;
    await history.remove(id, signal);
    if (signal.aborted) return;
    setConversations((items) => items.filter((item) => item.id !== id));
    if (active.id === id) newConversation();
  }

  const conversationPage: HistoryPage = { state: list, load: () => setList({ status: 'loading' }) };
  const messagePage: HistoryPage = { state: messages, load: () => setMessages({ status: 'loading' }) };

  return {
    active,
    conversations,
    updateConversation,
    newConversation,
    selectConversation,
    openingList,
    openingChat,
    conversationPage: cursor || openingList ? conversationPage : null,
    messagePage: before || openingChat ? messagePage : null,
    actions: history ? { rename, remove } : null,
  };
}
