import './GeminiConsent.css';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';

export function GeminiConsent({ onDecision }: { onDecision: (accept: boolean) => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [eligible, setEligible] = useState(false);
  const [understood, setUnderstood] = useState(false);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  function finish(accept: boolean) {
    dialog.current?.close();
    onDecision(accept);
  }

  return (
    <dialog
      className="gemini-consent"
      ref={dialog}
      aria-labelledby="gemini-title"
      aria-describedby="gemini-data gemini-limit"
      onCancel={() => finish(false)}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (eligible && understood) finish(true);
        }}
      >
        <div className="modal-heading">
          <h2 id="gemini-title">Before you use Gemini</h2>
          <button type="button" className="icon-button" aria-label="Close" onClick={() => finish(false)}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <p id="gemini-data">
          Google receives your prompts and recent chat history. Google may use them and Gemini’s replies to
          improve its products. Human reviewers may read them.
        </p>
        <p id="gemini-limit">You have up to 5 sends per day. Failed attempts count toward this limit.</p>
        <label>
          <input
            type="checkbox"
            required
            checked={eligible}
            onChange={(event) => setEligible(event.target.checked)}
          />
          I’m at least 18 and will use Gemini only for professional purposes.
        </label>
        <label>
          <input
            type="checkbox"
            required
            checked={understood}
            onChange={(event) => setUnderstood(event.target.checked)}
          />
          I understand how Google may use this chat. I’ll keep personal, sensitive and confidential
          information out of my prompts and chat history.
        </label>
        <div className="gemini-actions">
          <button type="button" onClick={() => finish(false)}>
            Cancel
          </button>
          <button type="submit" disabled={!eligible || !understood}>
            Agree and send
          </button>
        </div>
      </form>
    </dialog>
  );
}
