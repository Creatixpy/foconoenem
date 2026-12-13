import {
  buildGroqProviders,
  GROQ_MAX_ATTEMPTS,
  type GroqProvider,
  isRetryableGroqError,
} from './groq';

type RetryOptions = {
  maxAttempts?: number;
  providerOffset?: number;
  providers?: GroqProvider[];
  signal?: AbortSignal;
};

// A structured workflow spends its budget here and restricts each transport
// call to one attempt. News workflows validate inside the transport callback.
export async function runGroqAttempts<T>(
  operation: (attempt: number) => Promise<T>,
  signal?: AbortSignal,
  limit = GROQ_MAX_ATTEMPTS,
): Promise<T> {
  const attempts = Math.min(GROQ_MAX_ATTEMPTS, Math.max(1, Math.trunc(limit) || 1));
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const result = await operation(attempt);
      signal?.throwIfAborted();
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (attempt + 1 >= attempts || !isRetryableGroqError(error)) throw error;
    }
  }
}

export async function withGroqRetry<T>(
  label: string,
  fn: (provider: GroqProvider) => Promise<T>,
  options: RetryOptions = {},
): Promise<{ result: T; provider: string }> {
  options.signal?.throwIfAborted();
  const providers = options.providers ?? await buildGroqProviders();
  const offset = Math.max(0, options.providerOffset ?? 0);
  return runGroqAttempts(async (attempt) => {
    const provider = providers[Math.min(offset + attempt, providers.length - 1)];
    if (!provider) throw new Error('Serviço de IA indisponível.');
    try {
      const result = await fn(provider);
      return { result, provider: provider.name };
    } catch (error) {
      // SDK errors can contain prompts and generated text.
      if (!options.signal?.aborted) {
        console.warn('Falha de IA', { label, provider: provider.name, attempt: offset + attempt + 1 });
      }
      throw error;
    }
  }, options.signal, options.maxAttempts);
}
