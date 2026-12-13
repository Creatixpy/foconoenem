import 'server-only';

import Groq from 'groq-sdk';

export type GroqProvider = {
  name: string;
  client: Groq;
  model: string;
};

const DEFAULT_MODEL = process.env.GROQ_MODEL ?? 'openai/gpt-oss-120b';
const DEFAULT_FALLBACK_MODEL = process.env.GROQ_FALLBACK_MODEL ?? 'llama-3.3-70b-versatile';
const parsedAttempts = Number(process.env.GROQ_MAX_ATTEMPTS ?? '2');
export const GROQ_MAX_ATTEMPTS = Number.isFinite(parsedAttempts)
  ? Math.min(2, Math.max(1, Math.trunc(parsedAttempts)))
  : 2;

const GROQ_TIMEOUT_MS = 30_000;

function createGroqProvider(apiKey: string | null | undefined, model: string, name: string): GroqProvider | null {
  if (!apiKey) {
    return null;
  }

  return {
    name,
    client: new Groq({ apiKey, maxRetries: 0, timeout: GROQ_TIMEOUT_MS }),
    model,
  };
}

export async function buildGroqProviders(): Promise<GroqProvider[]> {
  const providers: GroqProvider[] = [];

  const primary = createGroqProvider(process.env.GROQ_API_KEY, DEFAULT_MODEL, 'primary');
  if (!primary) {
    throw new Error('GROQ_API_KEY não configurada.');
  }
  providers.push(primary);

  const fallback = createGroqProvider(
    process.env.GROQ_FALLBACK_API_KEY,
    DEFAULT_FALLBACK_MODEL,
    'fallback'
  );
  if (fallback) {
    providers.push(fallback);
  }

  return providers;
}

export class TransientAiError extends Error {}
export class InvalidAiOutput extends TransientAiError {}

export function completionText(completion: {
  choices?: Array<{ message?: { content?: string | null }; finish_reason?: string | null }>;
}): string {
  const choice = completion?.choices?.[0];
  const content = choice?.message?.content;
  if (typeof content !== 'string' || !content.trim() || (choice?.finish_reason && choice.finish_reason !== 'stop')) {
    throw new InvalidAiOutput('Resposta vazia ou incompleta da IA.');
  }
  return content.trim();
}

export function isRetryableGroqError(error: unknown): boolean {
  if (error instanceof TransientAiError || error instanceof Groq.APIConnectionError) return true;
  const status =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : null;

  if (status !== null && (status === 408 || status === 409 || status === 429 || status >= 500)) {
    return true;
  }

  if (status === 400 && error && typeof error === 'object' && 'error' in error) {
    const payload = error.error;
    const detail = payload && typeof payload === 'object' && 'error' in payload
      ? payload.error
      : payload;

    // JSON mode can reject model output before our schema validator receives it.
    if (detail && typeof detail === 'object' && 'code' in detail && detail.code === 'json_validate_failed') {
      return true;
    }
  }

  return false;
}
