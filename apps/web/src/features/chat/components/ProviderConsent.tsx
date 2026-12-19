import './ProviderConsent.css';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';

interface ProviderConsentProps {
  provider: 'gemini' | 'workers-ai';
  onDecision: (accept: boolean) => void;
}

export function ProviderConsent({ provider, onDecision }: ProviderConsentProps) {
  const google = provider === 'gemini';
  const name = google ? 'Gemini' : 'Cloudflare Workers AI';
  const dialog = useRef<HTMLDialogElement>(null);
  const [eligible, setEligible] = useState(false);
  const [understood, setUnderstood] = useState(false);
  const ready = understood && (!google || eligible);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function finish(accept: boolean) {
    dialog.current?.close();
    onDecision(accept);
  }

  return (
    <dialog
      className="provider-consent"
      ref={dialog}
      aria-labelledby="provider-title"
      aria-describedby="provider-data provider-limit"
      onCancel={() => finish(false)}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) finish(true);
        }}
      >
        <div className="modal-heading">
          <h2 id="provider-title">Before you use {name}</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={() => finish(false)}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <p id="provider-data">
          {google
            ? 'Google receives your prompts and recent chat history. Google may use them and Gemini’s replies to improve its products. Human reviewers may read them.'
            : 'Cloudflare Workers AI processes your prompts and recent messages to generate replies. Completed exchanges are saved to your account.'}
        </p>
        <p id="provider-limit">You have up to 5 sends per day. Failed attempts count toward this limit.</p>
        {google && (
          <label>
            <input
              type="checkbox"
              required
              checked={eligible}
              onChange={(event) => setEligible(event.target.checked)}
            />
            I’m at least 18 and will use Gemini only for professional purposes.
          </label>
        )}
        <label>
          <input
            type="checkbox"
            required
            checked={understood}
            onChange={(event) => setUnderstood(event.target.checked)}
          />
          {google
            ? 'I understand how Google may use this chat. I’ll keep personal, sensitive and confidential information out of my prompts and chat history.'
            : 'I agree to send my prompts and recent messages to Cloudflare Workers AI. I’ll keep sensitive information out of this chat.'}
        </label>
        <div className="provider-actions">
          <button type="button" onClick={() => finish(false)}>
            Cancel
          </button>
          <button type="submit" disabled={!ready}>
            Agree and send
          </button>
        </div>
      </form>
    </dialog>
  );
}
