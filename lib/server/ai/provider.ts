import 'server-only';

import { completionText, isRetryableGroqError, TransientAiError } from '@/lib/ai/groq';
import { withGroqRetry } from '@/lib/ai/retry';
import type { UserSubscriptionSummary } from '@/lib/constants/subscriptions';
import { createAdminClient } from '@/lib/db/server';
import { getUserSubscription, toSubscriptionSummary } from '@/lib/server/subscriptions';

export type AiExecutorMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

export type AiCompletionRequest = {
  label: string;
  signal?: AbortSignal;
  messages: AiExecutorMessage[];
  temperature: number;
  maxTokens: number;
  topP?: number;
  expectJson?: boolean;
  maxAttempts?: number;
  providerOffset?: number;
};

export type AiCompletionResult = {
  content: string;
  provider: string;
  model: string;
  tier: 'standard' | 'max';
};

export type UserAiRuntime = {
  signal?: AbortSignal;
  subscription: UserSubscriptionSummary;
  complete: (request: AiCompletionRequest) => Promise<AiCompletionResult>;
};

function createGroqRuntime(
  subscription: UserSubscriptionSummary,
  tier: AiCompletionResult['tier'],
  signal?: AbortSignal,
): UserAiRuntime {
  return {
    subscription,
    signal,
    async complete(request) {
      const cancellation = request.signal && signal && signal !== request.signal
        ? AbortSignal.any([signal, request.signal]) : request.signal ?? signal;
      const { result, provider } = await withGroqRetry(request.label, async (currentProvider) => {
        const response = await currentProvider.client.chat.completions.create(
          {
            model: currentProvider.model,
            messages: request.messages,
            temperature: request.temperature,
            max_completion_tokens: request.maxTokens,
            top_p: request.topP ?? 1,
            stream: false,
            ...(request.expectJson ? { response_format: { type: 'json_object' as const } } : {}),
          },
          { signal: cancellation }
        );

        return { content: completionText(response), model: currentProvider.model };
      }, {
        signal: cancellation,
        maxAttempts: request.maxAttempts,
        providerOffset: request.providerOffset,
      }).catch((error: unknown) => {
        cancellation?.throwIfAborted();
        // Never persist SDK messages or generated content in submission errors.
        if (isRetryableGroqError(error)) throw new TransientAiError('Falha temporária na resposta da IA.');
        throw new Error('Serviço de IA indisponível.');
      });

      return {
        content: result.content,
        provider,
        model: result.model,
        tier,
      };
    },
  };
}

export async function getUserAiRuntime(userId: string, signal?: AbortSignal): Promise<UserAiRuntime> {
  const adminClient = createAdminClient();
  if (!adminClient) {
    throw new Error('Supabase service role não configurado.');
  }

  const subscription = toSubscriptionSummary(await getUserSubscription(adminClient, userId));
  return createGroqRuntime(subscription, subscription.hasMaxAccess ? 'max' : 'standard', signal);
}
