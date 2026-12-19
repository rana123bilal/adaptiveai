import type { ChatRuntimeResponse } from '@adaptiveai/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { requestChatRuntime } from '../api/chatClient';

export type ChatConnection =
  { status: 'loading' } | { status: 'ready'; runtime: ChatRuntimeResponse } | { status: 'error' };

export function useChatRuntime() {
  const [connection, setConnection] = useState<ChatConnection>({ status: 'loading' });
  const pending = useRef<AbortController | null>(null);

  const retryConnection = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setConnection({ status: 'loading' });
    void requestChatRuntime(controller.signal)
      .then((runtime) => {
        if (!controller.signal.aborted) setConnection({ status: 'ready', runtime });
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnection({ status: 'error' });
      });
  }, []);

  useEffect(() => {
    retryConnection();
    return () => pending.current?.abort();
  }, [retryConnection]);

  return { connection, retryConnection };
}
