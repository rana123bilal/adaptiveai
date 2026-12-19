import type { ChatRuntimeResponse } from '@adaptiveai/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { requestChatRuntime } from '../api/chatClient';

type HostedRuntime = NonNullable<ChatRuntimeResponse['account']>;
export type ChatRuntime = Pick<ChatRuntimeResponse, 'mode' | 'available' | 'model'> & {
  hosted: boolean;
  reason: HostedRuntime['reason'];
};

export type ChatConnection =
  { status: 'loading' } | { status: 'ready'; runtime: ChatRuntime } | { status: 'error' };

export function useChatRuntime(signedIn: boolean) {
  const [connection, setConnection] = useState<ChatConnection>({ status: 'loading' });
  const pending = useRef<AbortController | null>(null);

  const retryConnection = useCallback(() => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setConnection({ status: 'loading' });
    void requestChatRuntime(controller.signal)
      .then((runtime) => {
        if (controller.signal.aborted) return;
        // A hosted account has its own readiness. Never substitute the guest demo when it is unavailable.
        const account = signedIn ? runtime.account : undefined;
        setConnection({
          status: 'ready',
          runtime: { ...(account ?? runtime), hosted: Boolean(account), reason: account?.reason },
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setConnection({ status: 'error' });
      });
  }, [signedIn]);

  useEffect(() => {
    retryConnection();
    return () => pending.current?.abort();
  }, [retryConnection]);

  return { connection, retryConnection };
}
