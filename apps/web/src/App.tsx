import { AccountMenu } from './features/auth/components/AccountMenu';
import { useAuth } from './features/auth/hooks/useAuth';
import { ChatWorkspace } from './features/chat/ChatWorkspace';

export function App() {
  const auth = useAuth();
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
        <ChatWorkspace key={auth.chatKey} account={<AccountMenu auth={auth} />} />
      </div>
    </>
  );
}
