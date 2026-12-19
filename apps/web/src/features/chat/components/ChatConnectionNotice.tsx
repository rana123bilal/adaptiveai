import type { ChatConnection } from '../hooks/useChatRuntime';

interface ChatConnectionNoticeProps {
  connection: ChatConnection;
  signedIn: boolean;
  unconfirmed: boolean;
  onRetry: () => void;
}

export function ChatConnectionNotice({
  connection,
  signedIn,
  unconfirmed,
  onRetry,
}: ChatConnectionNoticeProps) {
  const runtime = connection.status === 'ready' ? connection.runtime : null;
  const canRetry = connection.status === 'error' || (runtime !== null && !runtime.available);
  const storage = signedIn ? 'Completed exchanges are saved to your account.' : 'Chats clear on refresh.';
  const text =
    connection.status === 'loading'
      ? 'Connecting to the chat server…'
      : connection.status === 'error'
        ? 'Could not connect to the chat server. Please try again.'
        : !runtime?.available
          ? `${runtime?.mode === 'gemini' ? 'Gemini' : 'Demo chat'} is unavailable. Check the server configuration.`
          : `${runtime.mode === 'gemini' ? 'Gemini' : 'Demo replies'} · ${storage}`;

  return (
    <p className="composer-footnote" id="composer-hint">
      <span role="status">
        {unconfirmed ? 'Retry the first response or start a new chat to send another message.' : text}
      </span>
      {runtime?.available && runtime.mode === 'gemini' && (
        <span className="provider-disclosure">Messages and recent replies are sent to Google.</span>
      )}
      {canRetry && (
        <button type="button" className="connection-retry" onClick={onRetry}>
          Retry connection
        </button>
      )}
    </p>
  );
}
