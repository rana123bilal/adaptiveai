import './AccountMenu.css';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';
import type { AuthController } from '../hooks/useAuth';

export function AccountMenu({ auth }: { auth: AuthController }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const emailInput = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const { status, user, message } = auth;
  useEffect(() => {
    if (open && status === 'signedOut') emailInput.current?.focus();
  }, [open, status]);
  if (status === 'disabled') return null;
  if (status === 'loading' || status === 'signingOut') {
    return (
      <span role="status" className="account-status">
        {status === 'loading' ? 'Checking session…' : 'Signing out…'}
      </span>
    );
  }
  if (status === 'error') {
    return (
      <>
        <div className="account-actions">
          <button type="button" onClick={auth.retry}>
            Retry
          </button>
          <button type="button" onClick={auth.signOut}>
            Sign out
          </button>
        </div>
        <p className="account-notice" role="alert">
          {message}
        </p>
      </>
    );
  }
  const sent = status === 'emailSent';
  const sending = status === 'signingIn';
  const title = user ? 'Your account' : sent ? 'Check your email' : 'Sign in to AdaptiveAI';

  return (
    <>
      <button
        type="button"
        className="account-trigger"
        aria-haspopup="dialog"
        aria-label={user ? 'Account menu' : 'Sign in'}
        onClick={() => {
          dialog.current?.showModal();
          setOpen(true);
        }}
      >
        {user ? (
          <>
            <span className="account-initial">{user.email?.slice(0, 1).toUpperCase() ?? 'A'}</span>
            <Icon name="chevron" size={14} />
          </>
        ) : (
          <>
            <Icon name="mail" size={16} />
            Sign in
          </>
        )}
      </button>
      {message && !open && !sent && (
        <p className="account-notice" role="alert">
          {message}
        </p>
      )}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape is native. Only backdrop clicks need a handler. */}
      <dialog
        className="account-dialog"
        ref={dialog}
        aria-labelledby="account-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialog.current?.close();
        }}
        onClose={() => {
          setOpen(false);
          if (sent) auth.retry();
        }}
      >
        <div className="account-panel">
          <div className="modal-heading">
            <h2 id="account-title" aria-live="polite">
              {title}
            </h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close"
              onClick={() => dialog.current?.close()}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
          {user ? (
            <>
              <p className="account-identity">
                <Icon name="check" size={16} />
                {user.email ?? 'Signed in'}
              </p>
              <p>Completed exchanges are saved to your account. Drafts clear when you refresh or sign out.</p>
              <button type="button" className="account-submit" onClick={auth.signOut}>
                Sign out
              </button>
            </>
          ) : sent ? (
            <>
              <p role="status">{message}</p>
              <button type="button" className="account-submit" onClick={auth.retry}>
                Use another email
              </button>
            </>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const email = new FormData(event.currentTarget).get('email');
                if (typeof email === 'string') auth.signIn(email.trim());
              }}
            >
              <p>
                Sign-in is reserved for the project owner. Visitors can try the demo without an account. Open
                your email link in this browser.
              </p>
              <label htmlFor="account-email">Email address</label>
              <input
                ref={emailInput}
                id="account-email"
                name="email"
                type="email"
                autoComplete="email"
                placeholder="you@example.com"
                maxLength={254}
                required
                readOnly={sending}
              />
              {open && message && (
                <p role="alert" className="account-notice">
                  {message}
                </p>
              )}
              <button type="submit" className="account-submit" disabled={sending}>
                {sending ? 'Sending…' : 'Send sign-in link'}
              </button>
              <p className="account-privacy">Signing in clears guest chats and drafts.</p>
            </form>
          )}
        </div>
      </dialog>
    </>
  );
}
