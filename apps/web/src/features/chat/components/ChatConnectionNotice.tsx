import type { ChatConnection, ChatRuntime } from '../hooks/useChatRuntime';

interface ChatConnectionNoticeProps {
  connection: ChatConnection;
  signedIn: boolean;
  unconfirmed: boolean;
  onRetry: () => void;
}

function runtimeLabel(runtime: ChatRuntime, signedIn: boolean) {
  const provider =
    runtime.mode === 'workers-ai'
      ? 'Cloudflare Workers AI'
      : runtime.mode === 'gemini'
        ? 'Gemini'
        : 'Demo chat';
  if (runtime.hosted && runtime.reason === 'region') return `${provider} is unavailable in your region.`;
  if (!runtime.available) {
    if (runtime.hosted) return `${provider} is unavailable for signed-in accounts. Please try again later.`;
    return `${provider} is unavailable. Check the server configuration.`;
  }
  const storage = signedIn ? 'Completed exchanges are saved to your account.' : 'Chats clear on refresh.';
  if (runtime.hosted) return `${provider} · 5 sends per day · ${storage}`;
  if (runtime.mode === 'workers-ai') return '5 sends per network per day, subject to a shared daily limit.';
  if (runtime.trial) return `Scripted demo · ${storage}`;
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
    <p className={`composer-footnote ${runtime?.trial ? 'trial-footnote' : ''}`} id="composer-hint">
      <span role="status">{text}</span>
      {unconfirmed && (
        <span className="provider-disclosure">Resolve the first message above or start a new chat.</span>
      )}
      {runtime?.available && runtime.mode === 'workers-ai' && (
        <span className="provider-disclosure">
          {runtime.hosted
            ? 'Cloudflare processes your prompts and recent chat. Avoid sensitive information.'
            : 'Cloudflare Workers AI processes your prompt and recent messages. Guest chats aren’t saved.'}
        </span>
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
