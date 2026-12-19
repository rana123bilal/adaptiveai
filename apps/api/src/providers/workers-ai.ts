import { MAX_RESPONSE_LENGTH, WORKERS_AI_MODEL } from '@adaptiveai/shared';
import { type ChatGenerationInput, cancellationError } from './provider';

export const WORKERS_MODEL = WORKERS_AI_MODEL;
export const INFERENCE_TIMEOUT_MS = 20_000;

export interface WorkersAI {
  run(model: string, inputs: Record<string, unknown>, options?: { signal?: AbortSignal }): Promise<unknown>;
}

export class WorkersAIError extends Error {
  constructor(
    readonly code:
      | 'PROVIDER_INVALID_RESPONSE'
      | 'PROVIDER_EMPTY'
      | 'PROVIDER_BLOCKED'
      | 'PROVIDER_TIMEOUT'
      | 'PROVIDER_UNAVAILABLE',
  ) {
    super(code);
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// Only the final assistant text is public. Do not copy model reasoning, tools or provider metadata.
function parseAnswer(value: unknown) {
  const invalid = () => new WorkersAIError('PROVIDER_INVALID_RESPONSE');
  if (!record(value)) throw invalid();
  let text: unknown;
  let finishReason: 'stop' | 'length' = 'stop';
  if (Array.isArray(value.choices)) {
    const [choice] = value.choices;
    if (value.choices.length !== 1 || !record(choice)) throw invalid();
    if (choice.finish_reason === 'content_filter') throw new WorkersAIError('PROVIDER_BLOCKED');
    if (choice.finish_reason !== 'stop' && choice.finish_reason !== 'length') throw invalid();
    if (!record(choice.message) || choice.message.role !== 'assistant') throw invalid();
    finishReason = choice.finish_reason;
    text = choice.message.content;
  } else {
    text = value.response;
  }
  if (
    typeof text !== 'string' ||
    text.length > MAX_RESPONSE_LENGTH ||
    text.includes('\0') ||
    /\p{Cs}/u.test(text)
  )
    throw invalid();
  if (!text.trim()) throw new WorkersAIError('PROVIDER_EMPTY');
  return { model: WORKERS_MODEL, content: text.trim(), finishReason };
}

// The binding receives a bounded suffix of full exchanges and no account or network identifiers.
function messages({ content, history = [], instructions }: ChatGenerationInput) {
  let remaining = 4_000;
  let start = history.length;
  while (start >= 2) {
    const prompt = history[start - 2];
    const reply = history[start - 1];
    if (prompt?.role !== 'user' || reply?.role !== 'assistant') break;
    remaining -= prompt.content.length + reply.content.length;
    if (remaining < 0) break;
    start -= 2;
  }
  return [
    { role: 'system', content: instructions },
    ...history.slice(start).map(({ role, content }) => ({ role, content })),
    { role: 'user', content },
  ];
}

export async function inferWorkersAI(input: ChatGenerationInput, binding: WorkersAI) {
  input.signal.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  input.signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, INFERENCE_TIMEOUT_MS);
  try {
    const stop = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(cancellationError()), { once: true });
    });
    const data = await Promise.race([
      binding.run(
        WORKERS_MODEL,
        {
          messages: messages(input),
          reasoning_effort: 'low',
          max_tokens: 768,
          stream: false,
        },
        { signal: controller.signal },
      ),
      stop,
    ]);
    controller.signal.throwIfAborted();
    return parseAnswer(data);
  } catch (error) {
    if (input.signal.aborted) throw cancellationError();
    if (controller.signal.aborted) throw new WorkersAIError('PROVIDER_TIMEOUT');
    if (error instanceof WorkersAIError) throw error;
    throw new WorkersAIError('PROVIDER_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
    input.signal.removeEventListener('abort', cancel);
  }
}
