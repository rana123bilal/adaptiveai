import './ChatWorkspace.css';
import { type ReactNode, useRef } from 'react';
import { Icon } from '../../components/Icon';
import { Orb } from '../../components/Orb';
import type { HistoryClient } from './api/historyClient';
import { ChatComposer } from './components/ChatComposer';
import { ChatTranscript } from './components/ChatTranscript';
import { ConversationDrawer } from './components/ConversationDrawer';
import { GeminiConsent } from './components/GeminiConsent';
import { HistoryStatus } from './components/HistoryStatus';
import { useChat } from './hooks/useChat';
import { useChatRuntime } from './hooks/useChatRuntime';
import type { Turn } from './model/conversation';

interface ChatWorkspaceProps {
  account: ReactNode;
  history?: HistoryClient | undefined;
}

export function ChatWorkspace({ account, history }: ChatWorkspaceProps) {
  const { connection, retryConnection } = useChatRuntime(Boolean(history));
  const runtime = connection.status === 'ready' ? connection.runtime : null;
  const chat = useChat(runtime, history);
  const drawer = useRef<HTMLDialogElement>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const opening = chat.openingList ? chat.conversationPage : chat.openingChat ? chat.messagePage : null;
  const isEmpty = chat.active.turns.length === 0;

  function newChat() {
    chat.newConversation();
    drawer.current?.close();
    requestAnimationFrame(() => composer.current?.focus());
  }

  function send(text?: string) {
    chat.send(text);
    composer.current?.focus();
  }

  function retry(turn: Turn) {
    chat.retry(turn);
    composer.current?.focus();
  }

  function stop() {
    chat.stop();
    composer.current?.focus();
  }

  return (
    <div className="app-outer">
      <a className="skip-link" href={opening ? '#history-loading' : '#message-input'}>
        {opening ? 'Skip to chat history' : 'Skip to message'}
      </a>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {chat.announcement}
      </div>
      <div className="app-shell">
        <nav className="icon-rail" aria-label="Workspace">
          <div className="brand-mark" aria-hidden="true">
            <span>A</span>
            <i />
          </div>
          <div className="rail-group">
            <button
              type="button"
              className="rail-button selected"
              aria-label="New chat"
              disabled={chat.openingList}
              onClick={newChat}
            >
              <Icon name="plus" />
              <span className="rail-tooltip">New chat</span>
            </button>
            <button
              type="button"
              className="rail-button"
              aria-label="Open sidebar"
              onClick={() => drawer.current?.showModal()}
            >
              <Icon name="history" />
              <span className="rail-tooltip">Your chats</span>
            </button>
          </div>
        </nav>

        <section className="workspace" aria-label="AdaptiveAI chat">
          <header className="workspace-header">
            <div className="header-brand">
              <span>
                Adaptive<span className="brand-ai">AI</span>
              </span>
              {(!isEmpty || chat.openingChat) && (
                <>
                  <span className="header-divider" />
                  <span className="header-context">{chat.active.title}</span>
                </>
              )}
            </div>
            {account}
          </header>
          <main className={`chat-content ${isEmpty ? 'is-empty' : 'has-messages'}`}>
            {opening ? (
              <div className="history-opening" id="history-loading" tabIndex={-1}>
                <HistoryStatus
                  page={opening}
                  kind={chat.openingList ? 'conversations' : 'messages'}
                  initial
                />
              </div>
            ) : isEmpty ? (
              <div className="welcome">
                <Orb />
                <div className="welcome-copy">
                  <h1>How can I help today?</h1>
                </div>
              </div>
            ) : (
              <ChatTranscript
                key={chat.active.id}
                conversation={chat.active}
                signedIn={Boolean(history)}
                page={chat.messagePage}
                busy={chat.sending || !runtime?.available}
                onRetry={retry}
              />
            )}
            {!opening && (
              <ChatComposer
                inputRef={composer}
                conversationId={chat.active.id}
                draft={chat.active.draft}
                sending={chat.sending}
                signedIn={Boolean(history)}
                unconfirmed={chat.unconfirmed}
                showStarters={isEmpty}
                connection={connection}
                onRetryConnection={() => {
                  retryConnection();
                  composer.current?.focus();
                }}
                onDraftChange={chat.setDraft}
                onSend={send}
                onStop={stop}
              />
            )}
          </main>
        </section>
      </div>

      {chat.needsConsent && (
        <GeminiConsent
          onDecision={(accept) => {
            chat.resolveConsent(accept);
            composer.current?.focus();
          }}
        />
      )}
      <ConversationDrawer
        dialogRef={drawer}
        conversations={chat.conversations}
        activeId={chat.active.id}
        openingList={chat.openingList}
        activeBusy={chat.sending || chat.messagePage?.state.status === 'loading'}
        actions={chat.actions}
        page={chat.conversationPage}
        onNewChat={newChat}
        onSelect={chat.selectConversation}
      />
    </div>
  );
}
