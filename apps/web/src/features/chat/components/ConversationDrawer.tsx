import './ConversationDrawer.css';
import { type RefObject, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../../components/Icon';
import type { HistoryPage } from '../hooks/useConversations';
import type { Conversation } from '../model/conversation';
import { ConversationAction, type ConversationActions, type Edit } from './ConversationAction';
import { HistoryStatus } from './HistoryStatus';

interface ConversationDrawerProps {
  dialogRef: RefObject<HTMLDialogElement | null>;
  conversations: Conversation[];
  activeId: string;
  openingList: boolean;
  activeBusy: boolean;
  actions: ConversationActions | null;
  page: HistoryPage | null;
  onNewChat: () => void;
  onSelect: (id: string) => void;
}

export function ConversationDrawer({
  dialogRef,
  conversations,
  activeId,
  openingList,
  activeBusy,
  actions,
  page,
  onNewChat,
  onSelect,
}: ConversationDrawerProps) {
  const [edit, setEdit] = useState<Edit | null>(null);
  const newChat = useRef<HTMLButtonElement>(null);
  const nextRow = useRef<number | null>(null);
  const visible = actions
    ? conversations.filter((item) => item.saved || item.turns.length || item.draft)
    : conversations;

  function loadOlder() {
    nextRow.current = visible.length;
    page?.load();
  }

  useLayoutEffect(() => {
    const drawer = dialogRef.current;
    const index = nextRow.current;
    if (index === null || page?.state.status === 'loading') return;
    nextRow.current = null;
    if (!drawer?.open || document.activeElement !== document.body) return;
    const firstNewRow = drawer.querySelectorAll<HTMLButtonElement>('.history-item')[index];
    const retry = drawer.querySelector<HTMLButtonElement>('.history-link');
    (firstNewRow ?? retry ?? newChat.current)?.focus();
  }, [page?.state.status, dialogRef]);

  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: A native modal dialog already handles Escape. This click only dismisses the backdrop. */}
      <dialog
        ref={dialogRef}
        className="history-dialog"
        aria-labelledby="history-title"
        onClick={(event) => {
          if (event.target === event.currentTarget) dialogRef.current?.close();
        }}
      >
        <div className="history-panel">
          <div className="modal-heading">
            <h2 id="history-title">Conversations</h2>
            <button
              type="button"
              className="icon-button"
              aria-label="Close sidebar"
              onClick={() => dialogRef.current?.close()}
            >
              <Icon name="close" />
            </button>
          </div>
          <button
            type="button"
            ref={newChat}
            className="new-chat-button"
            onClick={onNewChat}
            disabled={openingList}
          >
            <Icon name="plus" size={18} />
            New chat
          </button>
          <div className="history-list">
            {!visible.length && !openingList && <p className="history-status">No saved conversations yet.</p>}
            {visible.map((item) => {
              const active = activeId === item.id;
              const disabled = (active && activeBusy) || page?.state.status === 'loading';
              const local = actions && !item.saved;
              return (
                <div key={item.id} className={`history-row ${active ? 'active' : ''}`}>
                  <button
                    type="button"
                    aria-label={`Open conversation: ${item.title}`}
                    aria-current={active ? 'true' : undefined}
                    className="history-item"
                    onClick={() => {
                      onSelect(item.id);
                      dialogRef.current?.close();
                    }}
                  >
                    <Icon name="chat" size={17} />
                    <span>{item.title}</span>
                    {local && (
                      <small>
                        {active && activeBusy ? 'Sending' : item.turns.length ? 'Unconfirmed' : 'Draft'}
                      </small>
                    )}
                    {!actions && <Icon name="chevron" size={13} />}
                  </button>
                  {actions && item.saved && (
                    <>
                      <button
                        type="button"
                        className="history-edit"
                        aria-label={`Rename conversation: ${item.title}`}
                        title="Rename conversation"
                        disabled={disabled}
                        onClick={() => setEdit({ action: 'rename', item })}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M15 5l4 4M4 20l5-1 11-11a2.8 2.8 0 0 0-4-4L5 15z" />
                        </svg>
                      </button>
                      <button
                        type="button"
                        className="history-edit delete"
                        aria-label={`Delete conversation: ${item.title}`}
                        title="Delete conversation"
                        disabled={disabled}
                        onClick={() => setEdit({ action: 'delete', item })}
                      >
                        <svg viewBox="0 0 24 24" aria-hidden="true">
                          <path d="M3 6h18M9 6V3h6v3m-10 0 1 14q0 1 2 1h8q2 0 2-1l1-14m-9 4v7m4-7v7" />
                        </svg>
                      </button>
                    </>
                  )}
                </div>
              );
            })}
            {page && (
              <HistoryStatus
                kind="conversations"
                page={{ state: page.state, load: loadOlder }}
                initial={openingList}
              />
            )}
          </div>
          <p className="history-privacy">
            {actions
              ? 'Completed exchanges are saved to your account. Drafts stay in this tab.'
              : 'Chats clear when you refresh.'}
          </p>
        </div>
      </dialog>
      {edit && actions && (
        <ConversationAction
          {...edit}
          actions={actions}
          onClose={() => {
            if (!conversations.some((item) => item.id === edit.item.id)) newChat.current?.focus();
            setEdit(null);
          }}
        />
      )}
    </>
  );
}
