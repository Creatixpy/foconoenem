import { createClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import type { CanonicalQuestion } from '../../lib/contracts/quiz';
import { DB_TIMEOUTS } from '../../lib/db/query';
import { getAttemptByRequestId, getQuizCatalogQuestions, createQuizAttempt } from '../../lib/db/repositories/quizzes';
import type { Database } from '../../types/supabase';

vi.mock('server-only', () => ({}));

function clientWith(fetcher: typeof fetch) {
  return createClient<Database>('https://database.test', 'local-test-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: fetcher },
  });
}

function question(index: number): CanonicalQuestion {
  return {
    id: `01928cf9-4aca-4037-8ba0-673edc94be5${index}`,
    discipline: 'Matemática',
    text: `Questão contextualizada número ${index} da disciplina Matemática.`,
    alternatives: ['A', 'B', 'C', 'D', 'E'].map((id) => ({
      id, text: `Alternativa ${id} do enunciado ${index}`, isCorrect: id === 'B',
    })),
    explanation: 'A alternativa B resolve integralmente as condições propostas no enunciado.',
  };
}

describe('persistência concorrente de questões', () => {
  it('seleciona o catálogo de cinco alternativas sem alterar a RPC dos clientes antigos', async () => {
    const stored = question(1);
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([{
      question: { ...stored, content: stored.text, topic: null, difficulty: null, source_type: 'ai' }, recently_seen: true,
    }]));
    const result = await getQuizCatalogQuestions(clientWith(fetcher), ['Matemática'], 'owner');
    expect(String(fetcher.mock.calls[0][0])).toContain('/rpc/get_quiz_catalog_questions');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      p_disciplines: ['Matemática'], p_user_id: 'owner',
    });
    expect(result[0].recentlySeen).toBe(true);
    expect(result[0].alternatives).toHaveLength(5);
  });

  it('isola uma questão antiga incompatível sem descartar o restante da seleção', async () => {
    const row = { ...question(1), content: question(1).text, source_type: 'ai' };
    const fetcher = vi.fn<typeof fetch>(async () => Response.json([
      { question: { ...row, alternatives: row.alternatives.slice(1) }, recently_seen: true },
      { question: row, recently_seen: false },
    ]));
    const result = await getQuizCatalogQuestions(clientWith(fetcher), ['Matemática'], 'owner');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(row.id);
  });

  it('recupera uma tentativa emitida com quatro alternativas e os mesmos IDs', async () => {
    const stored = { ...question(1), alternatives: question(1).alternatives.slice(0, 4) };
    const attemptId = '01928cf9-4aca-4037-8ba0-673edc94be50';
    const fetcher = vi.fn<typeof fetch>(async (input) => String(input).includes('/quiz_attempt_questions')
      ? Response.json([{ position: 0, generated_questions: { ...stored, content: stored.text, source_type: 'ai' } }])
      : Response.json({ id: attemptId, expires_at: '2026-11-01T00:00:00Z' }));
    const result = await getAttemptByRequestId(clientWith(fetcher), 'qa-user', 'qa-request');
    expect(result?.id).toBe(attemptId);
    expect(result?.questions[0].id).toBe(stored.id);
    expect(result?.questions[0].alternatives).toHaveLength(4);
  });

  it('envia um único lote e usa as questões persistidas por uma criação concorrente', async () => {
    const stored = question(1);
    const { id: _id, ...draft } = question(2);
    const ai = { ...draft, model: 'local', provider: 'primary' };
    const fetcher = vi.fn<typeof fetch>(async (input) => String(input).includes('/quiz_attempt_questions')
      ? Response.json([{ position: 0, generated_questions: {
        ...stored, content: stored.text, source_type: 'authentic',
        provenance: { year: 2024, credit: 'Teste', answer: 'B', rights: 'private' },
      } }])
      : Response.json({ id: 'attempt', user_id: 'owner', request_id: 'request', expires_at: '2026-11-01T00:00:00Z' }));
    const result = await createQuizAttempt(clientWith(fetcher), {
      userId: 'owner', requestId: 'request', disciplines: ['Matemática'],
      questions: [{ ...question(3), recentlySeen: false }, ai],
    });
    expect(String(fetcher.mock.calls[0][0])).toContain('/rpc/issue_quiz_attempt');
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toEqual({
      p_user_id: 'owner', p_request_id: 'request', p_disciplines: ['Matemática'], p_items: [question(3).id, ai],
    });
    expect(result.questions[0].id).toBe(stored.id);
    expect(result.questions[0].source).toEqual({ type: 'authentic', year: 2024, credit: 'Teste' });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('não repete gravações em caso de falha ou questão inválida', async () => {
    const fetcher = vi.fn<typeof fetch>(async () =>
      Response.json({ code: '22023', message: 'duplicate_generated_question' }, { status: 400 }));
    await expect(createQuizAttempt(clientWith(fetcher), {
      userId: 'owner', requestId: 'request', disciplines: ['Matemática'], questions: [],
    })).rejects.toMatchObject({ kind: 'invalid' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('usa oito segundos para a preparação do catálogo, reservando quatro para recuperação', async () => {
    vi.useFakeTimers();
    try {
      let requestSignal: AbortSignal | undefined;
      const client = clientWith(async (_input, init) => new Promise<Response>((_resolve, reject) => {
        requestSignal = init?.signal ?? undefined;
        requestSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true });
      }));
      const result = getQuizCatalogQuestions(client, ['Matemática'], 'owner').catch((error: unknown) => error);

      await vi.advanceTimersByTimeAsync(DB_TIMEOUTS.fast);
      expect(requestSignal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(DB_TIMEOUTS.default - DB_TIMEOUTS.fast);
      expect(requestSignal?.aborted).toBe(true);
      await expect(result).resolves.toMatchObject({ name: 'DatabaseError' });
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
