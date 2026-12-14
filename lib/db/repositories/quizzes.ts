import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  quizSourceSchema,
  generatedQuestionSchema,
  storedQuestionSchema,
  type CanonicalQuestion,
  type Discipline,
  type QuizResult,
} from '@/lib/contracts/quiz';
import { parseQuizResult, QuizResultMappingError } from '@/lib/contracts/quiz-result';
import type { Database, Json } from '@/types/supabase';
import { DatabaseError, runQuery } from '@/lib/db/query';

type GeneratedQuestionRow = Database['public']['Tables']['generated_questions']['Row'];

export class QuizRepositoryError extends Error {
  constructor(
    public readonly kind: 'not_found' | 'expired' | 'invalid' | 'conflict' | 'database',
    message: string
  ) {
    super(message);
    this.name = 'QuizRepositoryError';
  }
}

function mapRpcError(error: { code?: string; message: string }): QuizRepositoryError {
  const kind =
    error.code === 'P0002'
      ? 'not_found'
      : error.code === 'P0003'
        ? 'expired'
        : error.code === 'P0004' || error.code === '22023'
          ? 'invalid'
          : error.code === 'P0005'
            ? 'conflict'
            : 'database';

  return new QuizRepositoryError(kind, error.message);
}

function rethrowRpcError(error: unknown): never {
  if (error instanceof DatabaseError) throw mapRpcError(error);
  throw error;
}

function normalizeQuestionRow(row: GeneratedQuestionRow, allowLegacy = false): CanonicalQuestion {
  const parsed = (allowLegacy ? storedQuestionSchema : generatedQuestionSchema).safeParse({
    discipline: row.discipline,
    text: row.content,
    alternatives: row.alternatives,
    explanation: row.explanation,
    ...(row.topic ? { topic: row.topic } : {}),
    ...(row.difficulty ? { difficulty: row.difficulty } : {}),
  });

  if (!parsed.success || !parsed.data.discipline) {
    throw new QuizRepositoryError('database', 'O catálogo contém uma questão inválida.');
  }

  const provenance = row.provenance && typeof row.provenance === 'object'
    && !Array.isArray(row.provenance) ? row.provenance : {};
  const source = quizSourceSchema.safeParse({
    type: row.source_type,
    ...(row.source_type === 'authentic' && { year: provenance.year, credit: provenance.credit }),
    ...(row.source_type === 'original' && provenance.visual !== undefined && { visual: provenance.visual }),
  });
  if (!source.success) throw new QuizRepositoryError('database', 'A origem da questão é inválida.');
  return { ...parsed.data, id: row.id, discipline: parsed.data.discipline, source: source.data };
}

export type CatalogQuestion = CanonicalQuestion & { recentlySeen: boolean };
export type AiDraft = Omit<CanonicalQuestion, 'id' | 'source'> & { provider: string; model: string };
export type QuizSelection = CatalogQuestion | AiDraft;
export type QuizAttempt = { id: string; expiresAt: string; questions: CanonicalQuestion[] };

export async function getQuizCatalogQuestions(
  client: SupabaseClient<Database>,
  disciplines: Discipline[],
  userId: string,
  parent?: AbortSignal,
): Promise<CatalogQuestion[]> {
  const rows = await runQuery((signal) => client
    .rpc('get_quiz_catalog_questions', { p_disciplines: disciplines, p_user_id: userId })
    .abortSignal(signal), 'default', parent);

  const candidates: CatalogQuestion[] = [];
  for (const { question, recently_seen } of rows ?? []) {
    try {
      candidates.push({ ...normalizeQuestionRow(question), recentlySeen: recently_seen });
    } catch (error) {
      if (!(error instanceof QuizRepositoryError)) throw error;
      // Legacy rows may not satisfy today's plain-text or choice-order rules.
    }
  }
  const invalid = (rows?.length ?? 0) - candidates.length;
  if (invalid) console.warn('quiz.invalid_catalog_items', { invalid });
  return candidates;
}

async function readIssuedQuestions(
  client: SupabaseClient<Database>,
  attempt: { id: string; expires_at: string },
  parent?: AbortSignal,
): Promise<QuizAttempt> {
  const links = await runQuery((signal) => client
    .from('quiz_attempt_questions')
    .select('position, generated_questions(*)')
    .eq('attempt_id', attempt.id)
    .order('position', { ascending: true })
    .abortSignal(signal), 'fast', parent);

  const questions = (links ?? []).map((link, index) => {
    const row = link.generated_questions;
    if (!row || Array.isArray(row) || link.position !== index) {
      throw new QuizRepositoryError('database', 'A tentativa contém uma referência inválida.');
    }
    return normalizeQuestionRow(row, true);
  });
  if (!questions.length) throw new QuizRepositoryError('database', 'A tentativa não contém questões.');
  return { id: attempt.id, expiresAt: attempt.expires_at, questions };
}

export async function getAttemptByRequestId(
  client: SupabaseClient<Database>,
  userId: string,
  requestId: string,
  parent?: AbortSignal,
): Promise<QuizAttempt | null> {
  const attempt = await runQuery((signal) => client
    .from('quiz_attempts')
    .select('id, expires_at')
    .eq('user_id', userId)
    .eq('request_id', requestId)
    .abortSignal(signal)
    .maybeSingle(), 'fast', parent);

  return attempt ? readIssuedQuestions(client, attempt, parent) : null;
}

export async function createQuizAttempt(
  client: SupabaseClient<Database>,
  input: { userId: string; requestId: string; disciplines: Discipline[]; questions: QuizSelection[] },
  parent?: AbortSignal,
): Promise<QuizAttempt> {
  const attempt = await runQuery((signal) => client
    .rpc('issue_quiz_attempt', {
      p_user_id: input.userId,
      p_request_id: input.requestId,
      p_disciplines: input.disciplines,
      p_items: input.questions.map((question) => 'id' in question ? question.id : question),
    })
    .abortSignal(signal), 'extended', parent
  ).catch(rethrowRpcError);
  if (!attempt || attempt.user_id !== input.userId || attempt.request_id !== input.requestId) {
    throw new QuizRepositoryError('database', 'A tentativa não foi criada.');
  }
  // A concurrent request may have won with a different draw or order.
  return readIssuedQuestions(client, attempt, parent);
}

export async function submitQuizAttempt(
  client: SupabaseClient<Database>,
  input: { attemptId: string; userId: string; selectedAnswers: Record<string, string> },
  parent?: AbortSignal,
): Promise<QuizResult> {
  const data = await runQuery((signal) => client
    .rpc('submit_quiz_attempt', {
      p_attempt_id: input.attemptId,
      p_user_id: input.userId,
      p_selected_answers: input.selectedAnswers as Json,
    })
    .abortSignal(signal), 'default', parent
  ).catch(rethrowRpcError);
  if (!data) throw new QuizRepositoryError('database', 'O resultado não foi persistido.');
  try {
    return parseQuizResult(data);
  } catch (error) {
    if (error instanceof QuizResultMappingError) {
      throw new QuizRepositoryError('database', error.message);
    }
    throw error;
  }
}
