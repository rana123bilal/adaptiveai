import { RequestError } from './http';
import { GeminiChatProvider, GeminiProviderError } from './providers/gemini';
import type { ChatGenerationInput } from './providers/provider';

/** The caller owns authorization, usage limits and system instructions for its entry point. */
export async function generateGeminiReply(input: ChatGenerationInput, apiKey: string, instructions: string) {
  try {
    const provider = new GeminiChatProvider(apiKey);
    const result = await provider.generate({ ...input, instructions });
    return { ...result, model: provider.model };
  } catch (error) {
    if (error instanceof GeminiProviderError) throw new RequestError(error.status, error.code, error.message);
    throw error;
  }
}
