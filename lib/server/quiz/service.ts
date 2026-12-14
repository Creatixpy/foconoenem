import 'server-only';

import type { SupabaseClient } from '@supabase/supabase-js';
import {
  QUIZ_AUTHENTIC_PER_DISCIPLINE,
  QUIZ_QUESTIONS_PER_DISCIPLINE,
  normalizeText,
  toPublicQuestion,
  type Discipline,
} from '@/lib/contracts/quiz';
import {
  QuizRepositoryError,
  createQuizAttempt,
  getAttemptByRequestId,
  getQuizCatalogQuestions,
  type CatalogQuestion,
  type QuizAttempt,
  type QuizSelection,
} from '@/lib/db/repositories/quizzes';
import type { Database } from '@/types/supabase';
import type { UserAiRuntime } from '@/lib/server/ai/provider';
import { mapWithConcurrency } from './concurrency';
import { generateQuestionsForDiscipline, QUIZ_GENERATION_BATCH } from './generator';

const GENERATION_CONCURRENCY = 2;

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const randomIndex = Math.floor(Math.random() * (index + 1));
    [copy[index], copy[randomIndex]] = [copy[randomIndex], copy[index]];
  }
  return copy;
}

function repetitionCost(question: CatalogQuestion, selected: QuizSelection[]) {
  const topic = normalizeText(question.topic ?? '');
  const level = normalizeText(question.difficulty ?? '');
  const rated = ['facil', 'media', 'dificil'].includes(level);
  let cost = (topic ? 0 : 2) + (rated ? 0 : 1);
  for (const previous of selected) {
    if (topic && topic === normalizeText(previous.topic ?? '')) cost += 2;
    if (rated && level === normalizeText(previous.difficulty ?? '')) cost += 1;
  }
  return cost;
}

function takeQuestions(pool: CatalogQuestion[], selected: QuizSelection[], used: Set<string>, target: number) {
  while (selected.length < target) {
    let best: CatalogQuestion | undefined;
    let cost = Infinity;
    for (const question of pool) {
      if (used.has(normalizeText(question.text)) || (best && !best.recentlySeen && question.recentlySeen)) continue;
      const penalty = repetitionCost(question, selected);
      if (!best || (best.recentlySeen && !question.recentlySeen) || penalty < cost) {
        best = question;
        cost = penalty;
      }
    }
    if (!best) break;
    used.add(normalizeText(best.text));
    selected.push(best);
  }
}

function publicAttempt(attempt: QuizAttempt, disciplines: Discipline[]) {
  const existing = new Set(attempt.questions.map((question) => question.discipline));
  if (existing.size !== disciplines.length || !disciplines.every((subject) => existing.has(subject))) {
    throw new QuizRepositoryError('conflict', 'Este identificador já foi usado com outro simulado.');
  }
  return {
    attemptId: attempt.id,
    expiresAt: attempt.expiresAt,
    questions: attempt.questions.map(toPublicQuestion),
  };
}

export async function prepareQuiz(
  client: SupabaseClient<Database>,
  loadRuntime: () => Promise<UserAiRuntime>,
  input: { userId: string; requestId: string; disciplines: Discipline[]; signal?: AbortSignal },
) {
  const startedAt = performance.now();
  const disciplines = [...new Set(input.disciplines)];
  const { userId, requestId, signal } = input;
  signal?.throwIfAborted();
  const existing = await getAttemptByRequestId(client, userId, requestId, signal);
  if (existing) return publicAttempt(existing, disciplines);
  if (process.env.QUIZ_CREATION_PAUSED === 'true') throw new Error('Simulados temporariamente pausados.');

  // Access is required even for a draw served entirely from the catalog.
  signal?.throwIfAborted();
  const runtime = await loadRuntime();
  signal?.throwIfAborted();
  const metrics = { catalogUnavailable: false, generated: 0, generationFailures: 0, shortfalls: 0, fallbackItems: 0 };
  const stored = await getQuizCatalogQuestions(client, disciplines, userId, signal).catch(() => {
    signal?.throwIfAborted();
    metrics.catalogUnavailable = true;
    return [];
  });
  const used = new Set<string>();
  const excluded = new Set(stored.map((question) => normalizeText(question.text)));
  let providerFailure: { error: unknown } | undefined;

  try {
    const selections = await mapWithConcurrency(disciplines, GENERATION_CONCURRENCY, async (discipline, stop) => {
      signal?.throwIfAborted();
      const available = stored.filter((question) => question.discipline === discipline);
      const authentic = available.filter((question) => question.source?.type === 'authentic');
      const originals = available.filter((question) => question.source?.type === 'original');
      const selected: QuizSelection[] = [];
      takeQuestions(authentic, selected, used, QUIZ_AUTHENTIC_PER_DISCIPLINE);
      if (selected.length < QUIZ_AUTHENTIC_PER_DISCIPLINE) metrics.shortfalls++;
      // Both plans can fill gaps in the exam bank. Reserve the usual three
      // places for on-demand generation on Max, even with a full catalog.
      const max = runtime.subscription.hasMaxAccess;
      takeQuestions(originals, selected, used, max ? QUIZ_AUTHENTIC_PER_DISCIPLINE : QUIZ_QUESTIONS_PER_DISCIPLINE);
      if (!max) {
        const cached = available.filter((question) => question.source?.type === 'ai');
        takeQuestions(cached, selected, used, QUIZ_QUESTIONS_PER_DISCIPLINE);
      }

      while (selected.length < QUIZ_QUESTIONS_PER_DISCIPLINE) {
        stop.throwIfAborted();
        signal?.throwIfAborted();
        runtime.signal?.throwIfAborted();
        if (providerFailure) {
          // Stop scheduling calls after an exhausted batch. Keep the 7/3
          // split where possible and never use the temporary cache on Max.
          takeQuestions(originals, selected, used, QUIZ_QUESTIONS_PER_DISCIPLINE);
          takeQuestions(authentic, selected, used, QUIZ_QUESTIONS_PER_DISCIPLINE);
          if (selected.length !== QUIZ_QUESTIONS_PER_DISCIPLINE) throw providerFailure.error;
          break;
        }
        const count = Math.min(QUIZ_GENERATION_BATCH, QUIZ_QUESTIONS_PER_DISCIPLINE - selected.length);
        try {
          const batch = await generateQuestionsForDiscipline(runtime, { discipline, count, excluded, stop });
          if (batch.length !== count) throw new Error('Lote de questões incompleto.');
          const stems = new Set<string>();
          for (const question of batch) {
            const stem = normalizeText(question.text);
            if (excluded.has(stem) || stems.has(stem) || question.discipline !== discipline) {
              throw new Error('Questão inválida.');
            }
            stems.add(stem);
          }
          for (const stem of stems) {
            excluded.add(stem);
            used.add(stem);
          }
          selected.push(...batch);
          metrics.generated += batch.length;
          metrics.fallbackItems += batch.filter(({ provider }) => provider === 'fallback').length;
        } catch (error) {
          stop.throwIfAborted();
          signal?.throwIfAborted();
          runtime.signal?.throwIfAborted();
          metrics.generationFailures++;
          providerFailure = { error };
        }
      }
      return selected;
    });

    signal?.throwIfAborted();
    const questions = shuffle(selections.flat());
    if (questions.length !== disciplines.length * QUIZ_QUESTIONS_PER_DISCIPLINE ||
        used.size !== questions.length || disciplines.some((discipline) =>
          questions.filter((question) => question.discipline === discipline).length !== QUIZ_QUESTIONS_PER_DISCIPLINE)) {
      throw new Error('O simulado está incompleto.');
    }
    const attempt = await createQuizAttempt(client, { userId, requestId, disciplines, questions }, signal);
    const result = publicAttempt(attempt, disciplines);
    console.info('quiz.prepared', {
      ...metrics,
      total: result.questions.length,
      authentic: result.questions.filter(({ source }) => source?.type === 'authentic').length,
      originals: result.questions.filter(({ source }) => source?.type === 'original').length,
      durationMs: Math.round(performance.now() - startedAt),
      bytes: Buffer.byteLength(JSON.stringify(result)),
    });
    return result;
  } catch (error) {
    // Another request with this ID may have succeeded while a provider or a
    // response failed. Recover its persisted draw without retrying a write.
    if (!signal?.aborted && !(error instanceof QuizRepositoryError && error.kind === 'conflict')) {
      const saved = await getAttemptByRequestId(client, userId, requestId, signal).catch(() => null);
      if (saved) return publicAttempt(saved, disciplines);
    }
    if (!signal?.aborted) console.warn('quiz.unavailable', {
      ...metrics, durationMs: Math.round(performance.now() - startedAt),
    });
    throw error;
  }
}
