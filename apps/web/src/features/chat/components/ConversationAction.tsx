import { MAX_TITLE_LENGTH, parseRenameConversation } from '@adaptiveai/shared';
import { useEffect, useRef, useState } from 'react';
import { ChatRequestError } from '../api/chatClient';
import type { Conversation } from '../model/conversation';

export interface ConversationActions {
  rename: (id: string, title: string, signal: AbortSignal) => Promise<void>;
  remove: (id: string, signal: AbortSignal) => Promise<void>;
}

export interface Edit {
  item: Conversation;
  action: 'rename' | 'delete';
}

interface ConversationActionProps extends Edit {
  actions: ConversationActions;
  onClose: () => void;
}

export function ConversationAction({ item, action, actions, onClose }: ConversationActionProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const renaming = action === 'rename';

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
    input.current?.select();
    return () => pending.current?.abort();
  }, []);

  async function submit() {
    if (pending.current) return;
    const title = renaming ? parseRenameConversation({ title: input.current?.value }) : null;
    if (title && !title.success) {
      setError(title.message);
      input.current?.focus();
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setError('');
    try {
      if (action === 'delete') {
        await actions.remove(item.id, controller.signal);
      } else if (title) {
        await actions.rename(item.id, title.data.title, controller.signal);
      }
      if (!controller.signal.aborted) dialog.current?.close();
    } catch (error) {
      if (controller.signal.aborted) return;
      setError(
        error instanceof ChatRequestError ? error.message : 'Could not update this conversation. Try again.',
      );
      setBusy(false);
      pending.current = null;
    }
  }

  return (
    <dialog
      className="history-action"
      ref={dialog}
      aria-labelledby="history-action-title"
      onClose={onClose}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <h2 id="history-action-title">{renaming ? 'Rename conversation' : 'Delete conversation?'}</h2>
        {renaming ? (
          <label>
            Conversation title
            <input
              ref={input}
              defaultValue={item.title}
              maxLength={MAX_TITLE_LENGTH}
              required
              readOnly={busy}
            />
          </label>
        ) : (
          <p>“{item.title}” and all its messages will be deleted from your account. This can’t be undone.</p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="history-action-buttons">
          <button
            type="button"
            className="history-link"
            onClick={() => dialog.current?.close()}
            disabled={busy}
          >
            Cancel
          </button>
          <button type="submit" className={renaming ? 'save-title' : 'confirm-delete'} disabled={busy}>
            {renaming ? (busy ? 'Saving…' : 'Save title') : busy ? 'Deleting…' : 'Delete conversation'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
