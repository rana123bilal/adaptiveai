import { useEffect, useState } from 'react';
import type { ChatRuntimeResponse } from '@adaptiveai/shared';
import { requestChatRuntime } from './api';

export type ChatConnection =
  | { status: 'loading' }
  | { status: 'ready'; runtime: ChatRuntimeResponse }
  | { status: 'error' };

export function useChatRuntime() {
  const [connection, setConnection] = useState<ChatConnection>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    setConnection({ status: 'loading' });
    void requestChatRuntime(controller.signal).then((runtime) => {
      if (current) setConnection({ status: 'ready', runtime });
    }).catch(() => {
      if (current && !controller.signal.aborted) setConnection({ status: 'error' });
    });
    return () => {
      current = false;
      controller.abort();
    };
  }, [attempt]);

  return { connection, retryConnection: () => setAttempt((value) => value + 1) };
}
