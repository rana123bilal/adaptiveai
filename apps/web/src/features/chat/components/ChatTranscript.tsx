import './ChatTranscript.css';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { HistoryPage } from '../hooks/useConversations';
import type { Conversation, Turn } from '../model/conversation';
import { ChatTurn } from './ChatTurn';
import { HistoryStatus } from './HistoryStatus';

interface ChatTranscriptProps {
  conversation: Conversation;
  busy: boolean;
  signedIn: boolean;
  page: HistoryPage | null;
  onRetry: (turn: Turn) => void;
}

export function ChatTranscript({ conversation, busy, signedIn, page, onRetry }: ChatTranscriptProps) {
  const transcript = useRef<HTMLElement>(null);
  const endOfMessages = useRef<HTMLDivElement>(null);
  const anchor = useRef<{ element: HTMLElement; top: number } | null>(null);
  const lastTurn = conversation.turns.at(-1);

  useEffect(() => {
    const container = transcript.current;
    container?.scrollTo({ top: container.scrollHeight, behavior: 'instant' });
  }, []);

  useEffect(() => {
    if (!lastTurn) return;
    endOfMessages.current?.scrollIntoView({
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      block: 'end',
    });
  }, [lastTurn]);

  // Keep the first visible exchange in place as older messages are inserted above it.
  function loadOlder() {
    const element = transcript.current?.querySelector<HTMLElement>('.chat-turn');
    if (element) anchor.current = { element, top: element.getBoundingClientRect().top };
    // The paging button disappears. Keep Page Up and arrow keys on the transcript.
    transcript.current?.focus({ preventScroll: true });
    page?.load();
  }

  useLayoutEffect(() => {
    const container = transcript.current;
    const previous = anchor.current;
    if (!container || !previous || page?.state.status === 'loading') return;
    if (page?.state.status !== 'error') {
      container.scrollTop += previous.element.getBoundingClientRect().top - previous.top;
    }
    anchor.current = null;
  }, [page?.state.status]);

  return (
    <section
      ref={transcript}
      className="transcript-scroll"
      tabIndex={signedIn ? -1 : undefined}
      aria-label="Conversation"
    >
      <div className="transcript-inner">
        {page && <HistoryStatus kind="messages" page={{ state: page.state, load: loadOlder }} />}
        {conversation.turns.map((turn) => (
          <ChatTurn key={turn.id} turn={turn} busy={busy} signedIn={signedIn} onRetry={() => onRetry(turn)} />
        ))}
        <div ref={endOfMessages} className="scroll-anchor" />
      </div>
    </section>
  );
}
