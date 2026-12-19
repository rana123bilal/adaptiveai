import type { ChatConnection, ChatRuntime } from '../hooks/useChatRuntime';

interface ChatConnectionNoticeProps {
  connection: ChatConnection;
  signedIn: boolean;
  unconfirmed: boolean;
  onRetry: () => void;
}

function runtimeLabel(runtime: ChatRuntime, signedIn: boolean) {
  if (runtime.hosted && runtime.reason === 'region') return 'Gemini is unavailable in your region.';
  if (!runtime.available) {
    if (runtime.hosted) return 'Gemini is unavailable for signed-in accounts. Please try again later.';
    return `${runtime.mode === 'gemini' ? 'Gemini' : 'Demo chat'} is unavailable. Check the server configuration.`;
  }
  const storage = signedIn ? 'Completed exchanges are saved to your account.' : 'Chats clear on refresh.';
  if (runtime.hosted) return `Gemini · 5 sends per day · ${storage}`;
  return `${runtime.mode === 'gemini' ? 'Gemini' : 'Demo replies'} · ${storage}`;
}

export function ChatConnectionNotice({
  connection,
  signedIn,
  unconfirmed,
  onRetry,
}: ChatConnectionNoticeProps) {
  const runtime = connection.status === 'ready' ? connection.runtime : null;
  const canRetry = connection.status === 'error' || (runtime !== null && !runtime.available);
  const text =
    connection.status === 'loading'
      ? 'Connecting to the chat server…'
      : connection.status === 'error'
        ? 'Could not connect to the chat server. Please try again.'
        : runtimeLabel(connection.runtime, signedIn);

  return (
    <p className="composer-footnote" id="composer-hint">
      <span role="status">{text}</span>
      {unconfirmed && (
        <span className="provider-disclosure">Resolve the first message above or start a new chat.</span>
      )}
      {runtime?.available && runtime.mode === 'gemini' && (
        <span className="provider-disclosure">
          {runtime.hosted
            ? 'Google may review this chat. Keep personal, sensitive and confidential information out.'
            : 'Messages and recent replies are sent to Google.'}
        </span>
      )}
      {canRetry && (
        <button type="button" className="connection-retry" onClick={onRetry}>
          Retry connection
        </button>
      )}
    </p>
  );
}
