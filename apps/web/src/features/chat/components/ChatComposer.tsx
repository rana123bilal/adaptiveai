import './ChatComposer.css';
import { MAX_MESSAGE_LENGTH } from '@adaptiveai/shared';
import { type RefObject, useEffect } from 'react';
import { Icon, type IconName } from '../../../components/Icon';
import type { ChatConnection } from '../hooks/useChatRuntime';
import { ChatConnectionNotice } from './ChatConnectionNotice';

const starters: { icon: IconName; title: string; prompt: string }[] = [
  { icon: 'code', title: 'Architecture', prompt: 'Explain the AdaptiveAI architecture.' },
  { icon: 'memory', title: 'Memory', prompt: 'How will validated memory work?' },
  { icon: 'chart', title: 'Evaluation', prompt: 'How will we evaluate improvement?' },
];

const liveStarters: typeof starters = [
  {
    icon: 'code',
    title: 'Explain code',
    prompt: 'Show me a short JavaScript example of a closure and explain how it works.',
  },
  {
    icon: 'chart',
    title: 'Plan a feature',
    prompt: 'Plan a lightweight feedback feature for an AI chat app. Include one metric to track.',
  },
  {
    icon: 'spark',
    title: 'Brainstorm',
    prompt: 'Suggest three creative weekend projects that combine design and machine learning.',
  },
];

interface ChatComposerProps {
  inputRef: RefObject<HTMLTextAreaElement | null>;
  conversationId: string;
  draft: string;
  sending: boolean;
  signedIn: boolean;
  unconfirmed: boolean;
  showStarters: boolean;
  connection: ChatConnection;
  onRetryConnection: () => void;
  onDraftChange: (draft: string) => void;
  onSend: (text?: string) => void;
  onStop: () => void;
}

export function ChatComposer({
  inputRef,
  conversationId,
  draft,
  sending,
  signedIn,
  unconfirmed,
  showStarters,
  connection,
  onRetryConnection,
  onDraftChange,
  onSend,
  onStop,
}: ChatComposerProps) {
  const live = connection.status === 'ready' && connection.runtime.mode === 'workers-ai' && !signedIn;
  const canSend = !unconfirmed && connection.status === 'ready' && connection.runtime.available;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Re-measure the mounted textarea after edits and conversation switches.
  useEffect(() => {
    const element = inputRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 160)}px`;
  }, [draft, conversationId, inputRef]);

  return (
    <div className="composer-dock">
      <div className={`composer-frame ${sending ? 'is-sending' : ''}`}>
        <form
          className="composer"
          onSubmit={(event) => {
            event.preventDefault();
            onSend();
          }}
        >
          <label className="sr-only" htmlFor="message-input">
            Message AdaptiveAI
          </label>
          <textarea
            ref={inputRef}
            id="message-input"
            placeholder="Ask anything…"
            value={draft}
            maxLength={MAX_MESSAGE_LENGTH}
            rows={2}
            aria-describedby="composer-hint"
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!sending && canSend) onSend();
              }
            }}
          />
          <div className="composer-toolbar">
            <div className="composer-right">
              <span className={`character-count ${draft.length > MAX_MESSAGE_LENGTH * 0.9 ? 'visible' : ''}`}>
                {draft.length.toLocaleString()} / {MAX_MESSAGE_LENGTH.toLocaleString()}
              </span>
              {sending ? (
                <button
                  type="button"
                  className="send-button stop-button"
                  aria-label="Stop response"
                  onClick={onStop}
                >
                  <Icon name="stop" size={17} />
                </button>
              ) : (
                <button
                  type="submit"
                  className="send-button"
                  aria-label="Send message"
                  disabled={!canSend || !draft.trim()}
                >
                  <Icon name="arrow" size={21} />
                </button>
              )}
            </div>
          </div>
        </form>
      </div>

      {showStarters && (
        <section className="starter-grid" aria-label="Conversation starters">
          {(live ? liveStarters : starters).map((item, index) => (
            <button
              type="button"
              className="starter-card"
              key={item.title}
              style={{ animationDelay: `${120 + index * 70}ms` }}
              onClick={() => onSend(item.prompt)}
              disabled={!canSend}
            >
              <div className="starter-title">
                <Icon name={item.icon} size={17} />
                <span>{item.title}</span>
              </div>
            </button>
          ))}
        </section>
      )}
      <ChatConnectionNotice
        connection={connection}
        signedIn={signedIn}
        unconfirmed={unconfirmed && !sending}
        onRetry={onRetryConnection}
      />
    </div>
  );
}
