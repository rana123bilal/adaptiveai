import type { DemoScenario } from '@adaptiveai/shared';
import { type ChatProvider, cancellationError, ProviderUnavailableError } from './provider';

/** Fixed scripted replies only. This adapter makes no network or model calls. */
export class MockChatProvider implements ChatProvider {
  readonly model = 'adaptiveai-mock-v1' as const;

  constructor(private readonly scenario: DemoScenario = 'reply') {}

  async generate({
    content,
    signal,
  }: {
    content: string;
    signal: AbortSignal;
  }): Promise<{ content: string }> {
    await wait(this.scenario === 'slow' ? 5_000 : 600, signal);
    if (this.scenario === 'error') throw new ProviderUnavailableError();
    return { content: createReply(content) };
  }
}

function wait(milliseconds: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(cancellationError());
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      reject(cancellationError());
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function createReply(content: string): string {
  const question = content.toLowerCase();

  if (/\b(memory|memories|remember|learn|learning|correction|feedback)\b/.test(question)) {
    return 'AdaptiveAI is designed to remember useful information through a careful review loop.\n\n1. You submit a correction or preference.\n2. It is validated and approved.\n3. The approved information becomes private memory.\n4. Relevant memory is retrieved to help with future answers.\n\nThis demo does not store long-term memory or change model weights. For now, it lets you try the conversation experience.';
  }
  if (/\b(architectur\w*|stack|built|build|technolog\w*|cloudflare|supabase|react|gemini)\b/.test(question)) {
    return 'AdaptiveAI has three main parts.\n\n• React, TypeScript, and Tailwind power the interface.\n• A Cloudflare Worker validates messages and returns scripted replies in this demo. A separate local Worker or eligible signed-in chat can use Gemini.\n• Supabase handles optional email sign-in. Signed-in users can save conversation history in PostgreSQL when configured.\n\nThis demo sends no messages to Gemini.';
  }
  if (/\b(evaluat\w*|measur\w*|improv\w*|benchmark\w*|accurac\w*)\b/.test(question)) {
    return 'Improvement needs a fair comparison. The evaluation plan runs the same held-out questions twice: once without long-term memory, and once with approved memory.\n\nWe will compare task success, retrieval quality, latency, and failures while keeping the model and settings consistent.\n\nNo evaluation results exist yet. This response is a scripted preview of how AdaptiveAI will explain its work.';
  }
  if (/\b(privacy|private|secure|security|data|save|stored)\b/.test(question)) {
    return 'Guest chats stay in this browser tab and disappear on refresh. With saved chats enabled, signed-in users can reopen or delete their own conversations. Supabase verifies each account and PostgreSQL limits access to the owner.\n\nThis scripted demo does not send your messages to Gemini.';
  }
  if (/\b(hello|hi|hey|welcome)\b/.test(question)) {
    return 'Welcome to AdaptiveAI. This demo uses scripted replies.\n\nAsk about the architecture, how memory will work, or how we plan to measure improvement.';
  }
  if (/\b(help|can you|capabilit\w*|demo|test|cancel|retry)\b/.test(question)) {
    return 'This demo has scripted answers to three starter questions.\n\n• How will AdaptiveAI remember a correction?\n• How does the architecture work?\n• How will you measure improvement?\n\nLive Gemini chat is available in local mode or for eligible signed-in users when enabled.';
  }
  return 'This demo uses scripted replies. Try asking “How will memory work?”, “What is the architecture?”, or “How will you measure improvement?”';
}
