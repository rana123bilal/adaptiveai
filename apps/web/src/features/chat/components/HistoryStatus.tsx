import type { HistoryPage } from '../hooks/useConversations';

interface HistoryStatusProps {
  page: HistoryPage;
  kind: 'conversations' | 'messages';
  initial?: boolean;
}

export function HistoryStatus({ page: { state, load }, kind, initial }: HistoryStatusProps) {
  return (
    <div className="history-status">
      {state.status === 'loading' && <p role="status">Loading {kind}…</p>}
      {state.status === 'error' && <p role="alert">{state.message}</p>}
      {state.status !== 'loading' && (
        <button type="button" className="history-link" onClick={load}>
          {state.status === 'error' ? 'Retry loading' : initial ? 'Load' : 'Load older'} {kind}
        </button>
      )}
    </div>
  );
}
