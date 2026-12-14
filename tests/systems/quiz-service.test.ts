import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DISCIPLINES, toPublicQuestion, type CanonicalQuestion, type Discipline } from '../../lib/contracts/quiz';
import type { UserAiRuntime } from '../../lib/server/ai/provider';
import type { Database } from '../../types/supabase';

const repository = vi.hoisted(() => ({
  find: vi.fn(), catalog: vi.fn(), create: vi.fn(),
}));
const generate = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('@/lib/db/repositories/quizzes', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/db/repositories/quizzes')>(),
  getAttemptByRequestId: repository.find,
  getQuizCatalogQuestions: repository.catalog,
  createQuizAttempt: repository.create,
}));
vi.mock('@/lib/server/quiz/generator', () => ({ generateQuestionsForDiscipline: generate, QUIZ_GENERATION_BATCH: 4 }));

import { prepareQuiz } from '../../lib/server/quiz/service';
import { mapWithConcurrency } from '../../lib/server/quiz/concurrency';
import { QuizRepositoryError } from '../../lib/db/repositories/quizzes';
import { requestQuizAttempt, requestQuizResult } from '../../app/questoes/quiz-api';

const client = {} as SupabaseClient<Database>;
const input = { userId: randomUUID(), requestId: randomUUID(), disciplines: ['Matemática'] as Discipline[] };
const attempt = { id: randomUUID(), expires_at: '2026-10-10T12:00:00.000Z' };
const runtime = (hasMaxAccess = false) => ({
  subscription: { hasMaxAccess } as UserAiRuntime['subscription'],
  complete: vi.fn(),
});

function question(index: number, discipline: Discipline = 'Matemática', sourceType: 'authentic' | 'ai' = 'ai'): CanonicalQuestion {
  return {
    id: randomUUID(), discipline,
    text: `Questão contextualizada número ${index} da disciplina ${discipline}.`,
    alternatives: ['A', 'B', 'C', 'D', 'E'].map((id) => ({
      id, text: `Alternativa ${id} do enunciado ${index}`, isCorrect: id === 'B',
    })),
    explanation: 'A alternativa B resolve integralmente as condições propostas no enunciado.',
    source: sourceType === 'ai' ? { type: 'ai' } : { type: 'authentic', year: 2024, credit: 'Teste' },
  };
}

function healthyCatalog(discipline: Discipline = 'Matemática') {
  return [
    ...Array.from({ length: 7 }, (_, index) => question(index + 1, discipline, 'authentic')),
    ...Array.from({ length: 3 }, (_, index) => question(index + 8, discipline, 'ai')),
  ];
}

function withOriginals() {
  return DISCIPLINES.flatMap((discipline) => [
    ...healthyCatalog(discipline).filter((q) => q.source?.type === 'ai' ||
      (discipline !== 'Português' && discipline !== 'Geografia')),
    ...Array.from({ length: 12 }, (_, i) => ({
      ...question(i + 20, discipline), source: { type: 'original' as const },
    })),
  ]);
}

beforeEach(() => {
  repository.find.mockResolvedValue(null);
  repository.catalog.mockResolvedValue([]);
  repository.create.mockImplementation(async (_client, { questions }) => ({
    id: attempt.id, expiresAt: attempt.expires_at, questions,
  }));
});
afterEach(() => { vi.resetAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('preparação canônica de simulados', () => {
  it('prioriza originais permanentes no gratuito, inclusive em áreas sem acervo oficial', async () => {
    repository.catalog.mockResolvedValue(withOriginals());
    const access = vi.fn(async () => runtime());
    const { questions } = await prepareQuiz(client, access, { ...input, disciplines: [...DISCIPLINES] });
    expect(access).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    expect(questions.filter((q) => q.source?.type === 'authentic')).toHaveLength(21);
    expect(questions.filter((q) => q.source?.type === 'original')).toHaveLength(29);
    expect(new Set(questions.map((q) => q.id)).size).toBe(50);
  });

  it('reserva três vagas de geração por disciplina no Max e completa lacunas com originais', async () => {
    repository.catalog.mockResolvedValue(withOriginals());
    generate.mockImplementation(async (_runtime, { discipline, count }) =>
      Array.from({ length: count }, (_, i) => question(i + 100, discipline)));
    const { questions } = await prepareQuiz(client, async () => runtime(true), { ...input, disciplines: [...DISCIPLINES] });
    expect(generate).toHaveBeenCalledTimes(5);
    for (const subject of DISCIPLINES) {
      const group = questions.filter((q) => q.discipline === subject);
      expect(group.filter((q) => q.source?.type === 'ai')).toHaveLength(3);
      expect(group.filter((q) => q.source?.type === 'original'))
        .toHaveLength(['Geografia', 'Português'].includes(subject) ? 7 : 0);
    }
  });

  it('interrompe novas gerações e usa o acervo permanente nas cinco áreas durante uma indisponibilidade', async () => {
    repository.catalog.mockResolvedValue(withOriginals());
    generate.mockRejectedValue(new Error('offline'));
    const { questions } = await prepareQuiz(client, async () => runtime(true), { ...input, disciplines: [...DISCIPLINES] });
    expect(generate).toHaveBeenCalledTimes(2);
    expect(questions.filter((q) => q.source?.type === 'original')).toHaveLength(29);
    expect(questions.filter((q) => q.source?.type === 'authentic')).toHaveLength(21);
  });

  it('descarta todo o lote inválido antes de recorrer aos originais', async () => {
    repository.catalog.mockResolvedValue(withOriginals());
    generate.mockResolvedValue([question(103), question(103), question(104)]);
    const { questions } = await prepareQuiz(client, async () => runtime(true), input);
    expect(questions.filter((q) => q.source?.type === 'original')).toHaveLength(3);
    expect(questions.filter((q) => q.source?.type === 'ai')).toHaveLength(0);
  });

  it('recupera requestId sem carregar assinatura, catálogo ou IA e sem vazar gabarito', async () => {
    const questions = [question(1), question(2), question(3)];
    repository.find.mockResolvedValue({ id: attempt.id, expiresAt: attempt.expires_at, questions });
    const loadRuntime = vi.fn(async () => runtime());
    const result = await prepareQuiz(client, loadRuntime, input);

    expect(result.attemptId).toBe(attempt.id);
    expect(result.questions.map((item) => item.id)).toEqual(questions.map((item) => item.id));
    expect(result.questions.every((item) => !('explanation' in item))).toBe(true);
    expect(result.questions.flatMap((item) => item.alternatives).every((item) => !('isCorrect' in item))).toBe(true);
    expect(loadRuntime).not.toHaveBeenCalled();
    expect(repository.find).toHaveBeenCalledWith(client, input.userId, input.requestId, undefined);
    expect(repository.catalog).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

  it('reutiliza sete questões autênticas e três de IA do catálogo no plano Free', async () => {
    const questions = healthyCatalog();
    repository.catalog.mockResolvedValue([...questions, { ...questions[0] }]);
    const result = await prepareQuiz(client, async () => runtime(), input);

    expect(result.questions).toHaveLength(10);
    expect(result.questions.filter((item) => item.source?.type === 'authentic')).toHaveLength(7);
    expect(result.questions.filter((item) => item.source?.type === 'ai')).toHaveLength(3);
    expect(generate).not.toHaveBeenCalled();
    expect(repository.create).toHaveBeenCalledWith(client, expect.objectContaining({
      userId: input.userId, requestId: input.requestId, questions: expect.any(Array),
    }), undefined);
  });

  it.each<Discipline[]>([['Português'], ['Matemática', 'Português']])(
    'recusa requestId reutilizado com disciplinas diferentes: %j',
    async (...disciplines) => {
      repository.find.mockResolvedValue({
        id: attempt.id,
        expiresAt: attempt.expires_at,
        questions: [question(1), question(2), question(3)],
      });
      const loadRuntime = vi.fn(async () => runtime());

      await expect(prepareQuiz(client, loadRuntime, { ...input, disciplines }))
        .rejects.toMatchObject({ kind: 'conflict' });
      expect(loadRuntime).not.toHaveBeenCalled();
      expect(repository.catalog).not.toHaveBeenCalled();
      expect(repository.create).not.toHaveBeenCalled();
      expect(generate).not.toHaveBeenCalled();
    },
  );

  it('aceita replay com as mesmas disciplinas em outra ordem e sem depender de repetições', async () => {
    const questions = [question(1), question(2, 'Português')];
    repository.find.mockResolvedValue({ id: attempt.id, expiresAt: attempt.expires_at, questions });
    const loadRuntime = vi.fn(async () => runtime());

    const result = await prepareQuiz(client, loadRuntime, {
      ...input,
      disciplines: ['Português', 'Matemática', 'Português'],
    });

    expect(result.attemptId).toBe(attempt.id);
    expect(result.questions.map((item) => item.id)).toEqual(questions.map((item) => item.id));
    expect(loadRuntime).not.toHaveBeenCalled();
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('gera somente a quantidade faltante e usa IDs canônicos após deduplicação do banco', async () => {
    const stored = healthyCatalog().slice(0, 7);
    const generated = [question(20), question(21), question(22)];
    const canonical = generated.map((item) => ({ ...item, id: randomUUID() }));
    repository.catalog.mockResolvedValue(stored);
    generate.mockResolvedValue(generated);
    repository.create.mockResolvedValue({ id: attempt.id, expiresAt: attempt.expires_at, questions: [...stored, ...canonical] });
    const result = await prepareQuiz(client, async () => runtime(), input);

    expect(generate).toHaveBeenCalledWith(expect.anything(), {
      discipline: 'Matemática', count: 3, excluded: expect.any(Set), stop: expect.any(AbortSignal),
    });
    expect(result.questions).toHaveLength(10);
    expect(new Set(result.questions.map((item) => item.id))).toEqual(new Set([...stored, ...canonical].map((item) => item.id)));
  });

  it('gera a parte de IA do Max mesmo se houver exercícios em cache', async () => {
    const generated = [question(24), question(25), question(26)];
    repository.catalog.mockResolvedValue(healthyCatalog());
    generate.mockResolvedValue(generated);
    const result = await prepareQuiz(client, async () => runtime(true), input);

    expect(generate).toHaveBeenCalledWith(expect.anything(), {
      discipline: 'Matemática', count: 3, excluded: expect.any(Set), stop: expect.any(AbortSignal),
    });
    expect(result.questions).toHaveLength(10);
    expect(result.questions.filter((item) => item.source?.type === 'authentic')).toHaveLength(7);
    expect(result.questions.filter((item) => item.source?.type === 'ai')).toHaveLength(3);
  });

  it('não persiste tentativa incompleta quando o catálogo deduplica a geração', async () => {
    const repeated = question(1);
    generate.mockResolvedValue(Array.from({ length: 4 }, () => ({ ...repeated })));
    await expect(prepareQuiz(client, async () => runtime(), input)).rejects.toThrow('Questão inválida');
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('limita geração concorrente a duas disciplinas e mantém dez questões por disciplina', async () => {
    let active = 0;
    let peak = 0;
    const offsets = new Map<string, number>();
    generate.mockImplementation(async (_runtime, { discipline, count }) => {
      active += 1;
      peak = Math.max(peak, active);
      await Promise.resolve();
      active -= 1;
      const start = offsets.get(discipline) ?? 0;
      offsets.set(discipline, start + count);
      return Array.from({ length: count }, (_, index) => question(index + start, discipline));
    });
    const result = await prepareQuiz(client, async () => runtime(), { ...input, disciplines: [...DISCIPLINES] });

    expect(peak).toBe(2);
    expect(generate).toHaveBeenCalledTimes(15);
    expect(generate.mock.calls.every(([, batch]) => batch.count <= 4)).toBe(true);
    expect(result.questions).toHaveLength(50);
    for (const discipline of DISCIPLINES) {
      expect(result.questions.filter((item) => item.discipline === discipline)).toHaveLength(10);
    }
  });

  it('combina as cinco disciplinas com sete questões do ENEM e três de IA em cada uma', async () => {
    repository.catalog.mockResolvedValue(DISCIPLINES.flatMap(healthyCatalog));
    const result = await prepareQuiz(client, async () => runtime(), { ...input, disciplines: [...DISCIPLINES] });
    expect(new Set(result.questions.map(({ id }) => id)).size).toBe(50);
    for (const discipline of DISCIPLINES) {
      const items = result.questions.filter((q) => q.discipline === discipline);
      expect(items.filter((q) => q.source?.type === 'authentic')).toHaveLength(7);
      expect(items.filter((q) => q.source?.type === 'ai')).toHaveLength(3);
    }
    expect(generate).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/explanation|isCorrect|answer|provenance|provider/);
  });

  it('prefere inéditas e varia tópicos, relaxando o histórico para completar o simulado', async () => {
    const catalog = healthyCatalog().map((q, i) => ({ ...q, recentlySeen: i < 2, topic: 'Álgebra' }));
    const extra = { ...question(66, 'Matemática', 'authentic'), recentlySeen: false, topic: 'Geometria' };
    repository.catalog.mockResolvedValue([...catalog, extra]);
    const result = await prepareQuiz(client, async () => runtime(), input);
    const ids = result.questions.map((q) => q.id);
    expect(ids).toContain(extra.id);
    expect(catalog.slice(0, 2).filter(({ id }) => ids.includes(id))).toHaveLength(1);
    repository.catalog.mockResolvedValue([...catalog.map((q) => ({ ...q, recentlySeen: false })), extra]);
    const varied = await prepareQuiz(client, async () => runtime(), input);
    expect(varied.questions.map((q) => q.id)).toContain(extra.id);
  });

  it('não usa o cache de IA para Max durante falhas e completa a partir do acervo revisado', async () => {
    repository.catalog.mockResolvedValue([...healthyCatalog(),
      ...[20, 21, 22].map((i) => question(i, 'Matemática', 'authentic'))]);
    generate.mockRejectedValue(new Error('offline'));
    const result = await prepareQuiz(client, async () => runtime(true), input);
    expect(result.questions).toHaveLength(10);
    expect(result.questions.every((q) => q.source?.type === 'authentic')).toBe(true);
  });

  it('mantém a tentativa sem gravações se a IA falha e a cobertura é insuficiente', async () => {
    repository.catalog.mockResolvedValue(healthyCatalog());
    generate.mockRejectedValue(new Error('offline'));
    await expect(prepareQuiz(client, async () => runtime(true), input)).rejects.toThrow('offline');
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('usa lotes para compensar uma leitura indisponível sem consultar provedores de questões', async () => {
    repository.catalog.mockRejectedValue(new Error('unavailable'));
    let index = 0;
    generate.mockImplementation(async (_runtime, { count }) => Array.from({ length: count }, () => question(++index)));
    const result = await prepareQuiz(client, async () => runtime(), input);
    expect(generate.mock.calls.map(([, batch]) => batch.count)).toEqual([4, 4, 2]);
    expect(result.questions.every((q) => q.source?.type === 'ai')).toBe(true);
  });

  it('interrompe a preparação ao cancelar, mesmo com questões autênticas de reserva', async () => {
    const controller = new AbortController();
    repository.catalog.mockResolvedValue(Array.from({ length: 10 }, (_, i) => question(i, 'Matemática', 'authentic')));
    generate.mockImplementation(async () => { controller.abort(); throw new Error('cancelled'); });
    await expect(prepareQuiz(client, async () => runtime(), { ...input, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('não inicia o próximo lote de outra disciplina após a falha definitiva', async () => {
    generate.mockImplementation(async (_runtime, { discipline }) => {
      if (discipline === 'Matemática') throw new Error('falha definitiva');
      await new Promise((resolve) => setTimeout(resolve, 5));
      return Array.from({ length: 4 }, (_, i) => question(i, discipline));
    });
    await expect(prepareQuiz(client, async () => runtime(), { ...input, disciplines: [...DISCIPLINES] }))
      .rejects.toThrow('falha definitiva');
    expect(generate).toHaveBeenCalledTimes(2);
    expect(repository.create).not.toHaveBeenCalled();
  });

  it('pausa apenas novas emissões, sem bloquear replays', async () => {
    vi.stubEnv('QUIZ_CREATION_PAUSED', 'true');
    const loadRuntime = vi.fn(async () => runtime());
    await expect(prepareQuiz(client, loadRuntime, input)).rejects.toThrow('pausados');
    repository.find.mockResolvedValue({ id: attempt.id, expiresAt: attempt.expires_at, questions: [question(1)] });
    await expect(prepareQuiz(client, loadRuntime, input)).resolves.toMatchObject({ attemptId: attempt.id });
    expect(loadRuntime).not.toHaveBeenCalled();
  });

  it('propaga a colisão transacional em vez de retornar perguntas locais', async () => {
    repository.catalog.mockResolvedValue(healthyCatalog());
    const conflict = new QuizRepositoryError('conflict', 'quiz_request_conflict');
    repository.create.mockRejectedValue(conflict);
    await expect(prepareQuiz(client, async () => runtime(), input)).rejects.toBe(conflict);
  });

  it('recupera a gravação concorrente se a geração local falhar', async () => {
    const questions = healthyCatalog();
    repository.find.mockResolvedValueOnce(null).mockResolvedValueOnce({
      id: attempt.id, expiresAt: attempt.expires_at, questions,
    });
    generate.mockRejectedValue(new Error('offline'));
    const replay = await prepareQuiz(client, async () => runtime(true), input);
    expect(replay.questions).toEqual(questions.map(toPublicQuestion));
    expect(repository.create).not.toHaveBeenCalled();
  });
});

describe('concorrência limitada no runtime', () => {
  it('preserva a ordem de entrada mesmo quando os jobs terminam em outra ordem', async () => {
    const releases: Array<() => void> = [];
    const result = mapWithConcurrency([0, 1], 2, (index) => new Promise<string>((resolve) => {
      releases[index] = () => resolve(`result-${index}`);
    }));
    releases[1]();
    releases[0]();
    await expect(result).resolves.toEqual(['result-0', 'result-1']);
  });

  it('para novos jobs na primeira falha e aguarda os que já começaram', async () => {
    const failure = new Error('provider failed');
    let release: () => void = () => {};
    const started: number[] = [];
    let settled = false;
    const result = mapWithConcurrency([0, 1, 2, 3], 2, (index) => {
      started.push(index);
      if (index === 0) return Promise.reject(failure);
      return new Promise<void>((resolve) => { release = resolve; });
    }).then(() => null, (error: unknown) => { settled = true; return error; });

    await Promise.resolve();
    expect(started).toEqual([0, 1]);
    expect(settled).toBe(false);
    release();
    expect(await result).toBe(failure);
    expect(started).toEqual([0, 1]);
  });
});

describe('respostas do endpoint no cliente', () => {
  it('confere a seleção, a origem e a quantidade, inclusive em replays antigos', async () => {
    const catalog = healthyCatalog().map(toPublicQuestion);
    const request = (questions: unknown[]) => {
      vi.stubGlobal('fetch', vi.fn(async () => Response.json({
        attemptId: attempt.id, expiresAt: attempt.expires_at, questions,
      })));
      return requestQuizAttempt(input.requestId, input.disciplines, new AbortController().signal);
    };
    await expect(request(catalog)).resolves.toMatchObject({ questions: catalog });
    await expect(request(catalog.slice(-3))).resolves.toHaveProperty('attemptId', attempt.id);
    for (const items of [
      catalog.slice(0, 9), catalog.slice(0, 3), healthyCatalog('Física').map(toPublicQuestion),
      [{ ...catalog[0], source: undefined }, ...catalog.slice(1)],
      [{ ...catalog[0], alternatives: catalog[0].alternatives.slice(1) }, ...catalog.slice(1)],
    ]) await expect(request(items)).rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('valida POST para impedir que payload com gabarito entre no draft', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      attemptId: attempt.id, expiresAt: attempt.expires_at, questions: [question(1)],
    })));
    await expect(requestQuizAttempt(input.requestId, input.disciplines, new AbortController().signal))
      .rejects.toMatchObject({ kind: 'unavailable' });
  });

  it('rejeita uma revisão incompleta ou duplicada sem modificar o envio original', async () => {
    const submission = { attemptId: attempt.id, selectedAnswers: {} };
    const questions = healthyCatalog().map((q) => ({
      ...q, selectedAlternativeId: null, correctAlternativeId: 'B', isCorrect: false,
    }));
    const result = {
      id: randomUUID(), totalQuestions: 10, correctAnswers: 0, wrongAnswers: 0,
      unansweredQuestions: 10, score: 0, questions,
    };
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ result: { ...result, questions: questions.slice(1) } }))
      .mockResolvedValueOnce(Response.json({ result: { ...result, questions: [...questions.slice(1), questions[1]] } }))
      .mockResolvedValueOnce(Response.json({ result }));
    vi.stubGlobal('fetch', fetcher);
    const retry = () => requestQuizResult(submission, new AbortController().signal);
    await expect(retry()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(retry()).rejects.toMatchObject({ kind: 'unavailable' });
    await expect(retry()).resolves.toEqual(result);
    expect(new Set(fetcher.mock.calls.map(([, init]) => init?.body))).toEqual(new Set([JSON.stringify(submission)]));
  });

  it.each([404, 410])('classifica PATCH %s para permitir recuperação com um novo simulado', async (status) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'quiz_not_found' }, { status })));
    await expect(requestQuizResult({ attemptId: attempt.id, selectedAnswers: {} }, new AbortController().signal))
      .rejects.toMatchObject({ kind: 'expired' });
  });
});

describe('limite de consulta na finalização canônica', () => {
  it('aborta um RPC sem resposta preservando proprietário e snapshot do envio', async () => {
    const actualRepository = await vi.importActual<typeof import('../../lib/db/repositories/quizzes')>(
      '../../lib/db/repositories/quizzes'
    );
    vi.useFakeTimers();
    let querySignal: AbortSignal | undefined;
    const rpc = vi.fn(() => ({
      abortSignal: (signal: AbortSignal) => {
        querySignal = signal;
        return new Promise<{ data: null; error: { message: string } }>((resolve) => {
          signal.addEventListener('abort', () => resolve({ data: null, error: { message: 'aborted' } }), { once: true });
        });
      },
    }));
    const selectedAnswers = { [randomUUID()]: 'B' };
    const result = actualRepository.submitQuizAttempt({ rpc } as unknown as SupabaseClient<Database>, {
      attemptId: attempt.id, userId: input.userId, selectedAnswers,
    }).catch((error: unknown) => error);

    expect(rpc).toHaveBeenCalledWith('submit_quiz_attempt', {
      p_attempt_id: attempt.id, p_user_id: input.userId, p_selected_answers: selectedAnswers,
    });
    expect(querySignal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(querySignal?.aborted).toBe(true);
    expect(await result).toMatchObject({ kind: 'database', message: 'aborted' });
  });
});
