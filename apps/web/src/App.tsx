import { useMemo } from 'react';
import { AccountMenu } from './features/auth/components/AccountMenu';
import { useAuth } from './features/auth/hooks/useAuth';
import { createHistoryClient } from './features/chat/api/historyClient';
import { ChatWorkspace } from './features/chat/ChatWorkspace';

export function App() {
  const auth = useAuth();
  const { chatKey, request } = auth;
  const history = useMemo(
    () =>
      chatKey === 'guest' ? undefined : createHistoryClient((path, init) => request(chatKey, path, init)),
    [chatKey, request],
  );
  // Preserve the workspace during token renewal, but hide it until the Worker confirms the owner.
  const verifyingOwner = auth.status === 'loading' && auth.chatKey !== 'guest';
  return (
    <>
      {verifyingOwner && (
        <p className="session-check" role="status">
          Checking session…
        </p>
      )}
      <div hidden={verifyingOwner} inert={verifyingOwner}>
        <ChatWorkspace key={chatKey} history={history} account={<AccountMenu auth={auth} />} />
      </div>
    </>
  );
}
