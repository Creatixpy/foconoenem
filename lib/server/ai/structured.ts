import 'server-only';

import { InvalidAiOutput } from '@/lib/ai/groq';
import { runGroqAttempts } from '@/lib/ai/retry';
import type { z } from 'zod';
import type { UserAiRuntime } from '@/lib/server/ai/provider';

type StructuredCompletionInput<TSchema extends z.ZodType> = {
  runtime: UserAiRuntime;
  schema: TSchema;
  label: string;
  system: string;
  user: string;
  temperature: number;
  maxTokens: number;
};

export async function requestStructuredCompletion<TSchema extends z.ZodType>(
  input: StructuredCompletionInput<TSchema>
): Promise<{ data: z.infer<TSchema>; provider: string; model: string }> {
  return runGroqAttempts(async (attempt) => {
    const response = await input.runtime.complete({
      label: input.label,
      signal: input.runtime.signal,
      messages: [
        { role: 'system', content: input.system },
        { role: 'user', content: input.user },
      ],
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      topP: 1,
      expectJson: true,
      maxAttempts: 1,
      providerOffset: attempt,
    });
    const validation = parseStructuredJson(input.schema, response.content);
    if (!validation.success) throw new InvalidAiOutput(`A IA retornou dados inválidos: ${validation.error}`);
    return { data: validation.data, provider: response.provider, model: response.model };
  }, input.runtime.signal);
}

export function parseStructuredJson<TSchema extends z.ZodType>(
  schema: TSchema,
  content: string
): { success: true; data: z.infer<TSchema> } | { success: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch {
    return { success: false, error: 'JSON inválido' };
  }

  const validation = schema.safeParse(parsed);
  return validation.success
    ? { success: true, data: validation.data }
    : { success: false, error: validation.error.issues[0]?.message ?? 'schema inválido' };
}
