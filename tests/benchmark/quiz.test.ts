import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { expect, it, vi } from 'vitest';
import { DISCIPLINES, QUIZ_ALTERNATIVE_IDS, quizAttemptResponseSchema } from '../../lib/contracts/quiz';
import { submitQuizAttempt } from '../../lib/db/repositories/quizzes';
import { prepareQuiz } from '../../lib/server/quiz/service';
import { supabaseFetch } from '../../lib/supabase/transport';
import type { UserAiRuntime } from '../../lib/server/ai/provider';
import type { Database } from '../../types/supabase';

vi.mock('server-only', () => ({}));

// Only scripts/local-database.mjs --benchmark supplies this disposable target.
const url = 'http://127.0.0.1:54331';
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const choices = ['Dois', 'Três', 'Quatro', 'Cinco', 'Seis'];

function seedOriginals(dir: string) {
  // Deliberately synthetic. Exercise the same CLI, grid, checksum and
  // service-role reads with no review files or actual exam material.
  const records = DISCIPLINES.flatMap((discipline, d) =>
    Array.from({ length: 10 }, (_, i) => {
      const id = discipline[0] + (900 + i);
      const item = {
        id, revision: 1, skill: ['MT', 'LC', 'CN', 'CN', 'CH'][d] + '-H1',
        question: {
          discipline, topic: 'Amostra ' + i, difficulty: ['fácil', 'média', 'difícil'][i % 3],
          text: `Experimento de teste ${digest(id)}. Quantos pontos obteve o grupo I?`,
          alternatives: choices.map((text, j) => ({ id: QUIZ_ALTERNATIVE_IDS[j], text, isCorrect: j === 0 })),
          explanation: 'O grupo I obteve dois pontos na contagem.',
        },
        visual: { kind: 'bars', caption: 'Ensaio', columns: ['Grupo', 'Pontos'], rows: [['I', '2'], ['II', '5']] },
      };
      return {
        ...item,
        review: { author: 'openai-codex', method: 'ai', answer: 'A', digest: digest(JSON.stringify(item)), approved: true },
      };
    }));
  const input = join(dir, 'samples.json');
  writeFileSync(input, JSON.stringify(records));
  const run = (...args: string[]) => {
    const output = execFileSync(process.execPath, [
      'scripts/import-quiz-catalog.mjs', '--source', 'aprovia', '--input', input, ...args,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(output.trim().split('\n').at(-1)!);
  };
  const apply = ['--apply', '--target', new URL(url).host];
  expect(run('--dry-run')).toMatchObject({ eligible: 50, inserted: 0 });
  expect(run(...apply)).toMatchObject({ after: 50, inserted: 50, duplicates: 0 });
  expect(run(...apply, '--after', '10')).toMatchObject({ after: 50, inserted: 0, duplicates: 40 });
  expect(run(...apply)).toMatchObject({ after: 50, inserted: 0, duplicates: 50 });
}

function seedBooklet(dir: string, day: number) {
  const booklet = day === 1 ? 'D1_CD1' : 'D2_CD5';
  const subjects = day === 1 ? [1, 4] : [2, 3, 0];
  const questions = subjects.flatMap((i) => Array.from({ length: 7 }, (_, index) => {
    const number = [136, 6, 91, 110, 46][i] + index;
    return {
      year: 2026, number, text: `Ficha fictícia ${digest(String(number))}. Qual é a soma de duas unidades?`,
      alternatives: choices, answer: 'A', discipline: DISCIPLINES[i],
    };
  }));
  const input = join(dir, 'questions.jsonl');
  const exam = join(dir, 'exam.txt');
  const key = join(dir, 'key.txt');
  const reviews = join(dir, 'reviews.json');
  const header = `CADERNO ${day === 1 ? 1 : 5}\nGabarito 2026\n`;
  writeFileSync(input, questions.map(({ discipline: _discipline, ...q }) => JSON.stringify(q)).join('\n'));
  writeFileSync(exam, header + questions.map((q) => [
    `QUESTÃO ${q.number}`, q.text, ...choices.map((choice, i) => `${QUIZ_ALTERNATIVE_IDS[i]} ${choice}`),
  ].join('\n')).join('\n'));
  writeFileSync(key, header + Array.from({ length: 90 }, (_, i) => `${(day - 1) * 90 + i + 1} A`).join('\n'));
  writeFileSync(reviews, JSON.stringify(questions.map(({ discipline, ...item }) => ({
    digest: digest(JSON.stringify({ provider: 'inep', ...item })),
    number: item.number, revision: 1, booklet, discipline, topic: 'Teste ' + item.number,
    explanation: 'A soma de duas unidades é igual a dois.', explanationAnswer: 'A',
    rights: 'Fictional local fixture only.', credit: 'Teste local',
    reviewed: true, snapshotsAllowed: true, textOnly: true, reuseAllowed: true, explanationReviewed: true,
  }))));
  const run = (extra: string[]) => {
    const raw = execFileSync(process.execPath, [
      'scripts/import-quiz-catalog.mjs', '--input', input, '--exam', exam, '--reviews', reviews,
      '--source', 'inep', '--year', '2026', '--key', key, '--booklet', booklet, ...extra,
    ], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(raw.trim().split('\n').at(-1)!);
  };
  const apply = ['--apply', '--target', new URL(url).host];
  expect(run(['--dry-run'])).toMatchObject({ eligible: questions.length, inserted: 0 });
  expect(run(apply)).toMatchObject({ inserted: questions.length, duplicates: 0 });
  expect(run(apply)).toMatchObject({ inserted: 0, duplicates: questions.length });
  expect(run([...apply, '--after', String(questions[1].number)])).toMatchObject({ inserted: 0, duplicates: questions.length - 2 });
}

it.skipIf(process.env.SUPABASE_URL !== url)('measures full preparation with local PostgreSQL and simulated Groq', async () => {
  const options = { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: supabaseFetch } };
  const client = createClient<Database>(url, process.env.SUPABASE_SERVICE_ROLE_KEY!, options);
  const anon = createClient<Database>(url, process.env.SUPABASE_ANON_KEY!, options);
  const initial = await client.from('generated_questions').select('id').limit(1);
  expect(initial.error).toBeNull();
  expect(initial.data).toEqual([]);
  const email = `sample-${randomUUID()}@example.test`;
  const password = randomUUID();
  const { data: { user } } = await client.auth.admin.createUser({ email, password, email_confirm: true });
  const userId = user!.id;
  const input = () => ({ userId, requestId: randomUUID(), disciplines: [...DISCIPLINES] });
  let serial = 0;
  let calls = 0;
  const latency = 25;
  const runtime = async (max: boolean): Promise<UserAiRuntime> => ({
    subscription: { hasMaxAccess: max } as UserAiRuntime['subscription'],
    async complete(request) {
      calls++;
      await delay(latency);
      const count = Number(/exatamente (\d+) questões/.exec(request.messages[1].content)?.[1]);
      const questions = Array.from({ length: count }, () => ({
        text: `Um estudante recebeu a ficha ${digest(String(++serial))}. Qual o resultado de 1 + 1?`,
        alternatives: choices.map((text, i) => ({ id: QUIZ_ALTERNATIVE_IDS[i], text, isCorrect: i === 0 })),
        explanation: 'O cálculo é 1 + 1 = 2. A soma resulta em duas unidades.',
      }));
      return { content: JSON.stringify({ questions }), provider: 'primary', model: 'mock', tier: max ? 'max' : 'standard' };
    },
  });

  // Exercise a cold start without any external question provider. Reuse the
  // failed request ID and verify no partial attempts or AI rows survived.
  const cold = input();
  const unavailable = { ...await runtime(false), complete: async () => { throw new Error('offline'); } };
  await expect(prepareQuiz(client, async () => unavailable, cold)).rejects.toThrow('offline');
  expect((await client.from('quiz_attempts').select('id')).data).toEqual([]);
  expect((await client.from('generated_questions').select('id')).data).toEqual([]);
  const generated = await prepareQuiz(client, () => runtime(false), cold);
  expect(calls).toBe(15);
  expect(generated.questions).toHaveLength(50);
  expect(new Set(generated.questions.map((q) => q.id)).size).toBe(50);
  expect(generated.questions.every((q) => q.source?.type === 'ai')).toBe(true);
  expect(await prepareQuiz(client, async () => unavailable, cold)).toEqual(generated);

  const dir = mkdtempSync(join(tmpdir(), 'aprovia-bench-'));
  try {
    seedBooklet(dir, 1);
    seedBooklet(dir, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const denied = async () => {
    expect((await anon.from('generated_questions').select('alternatives').limit(1)).error).toBeTruthy();
    expect((await anon.rpc('get_quiz_catalog_questions', { p_user_id: userId, p_disciplines: [...DISCIPLINES] })).error).toBeTruthy();
    expect((await anon.rpc('import_quiz_originals', { p_items: [] })).error?.code).toBe('42501');
  };
  await denied();
  expect((await anon.auth.signInWithPassword({ email, password })).error).toBeNull();
  await denied();

  const request = input();
  const [first, second] = await Promise.all([request, { ...request, disciplines: [...DISCIPLINES].reverse() }]
    .map((body) => prepareQuiz(client, () => runtime(true), body)));
  expect(first).toEqual(second);
  expect((await client.from('generated_questions').select('id').eq('source_type', 'ai')).data).toHaveLength(65);
  expect(first.questions.filter((q) => q.source?.type === 'ai')).toHaveLength(15);
  expect(first.questions.every((q) => !generated.questions.some(({ id }) => id === q.id))).toBe(true);
  const submissions = await Promise.all(['A', 'B'].map((answer) => submitQuizAttempt(client, {
    userId, attemptId: first.attemptId, selectedAnswers: { [first.questions[0].id]: answer },
  })));
  expect(submissions[0]).toEqual(submissions[1]);
  expect((await client.from('user_statistics').select('total_simulados').eq('user_id', userId).single()).data?.total_simulados).toBe(1);

  const logs = vi.spyOn(console, 'info').mockImplementation(() => {});
  for (const mode of ['catalog', 'hybrid', 'originals', 'outage']) {
    const max = mode === 'hybrid' || mode === 'outage';
    const permanent = mode === 'originals' || mode === 'outage';
    if (mode === 'originals') {
      const samples = mkdtempSync(join(tmpdir(), 'aprovia-originals-'));
      try {
        seedOriginals(samples);
      } finally {
        rmSync(samples, { recursive: true, force: true });
      }
    }
    const load = async () => mode === 'outage'
      ? { ...await runtime(true), complete: async () => { calls++; throw new Error('offline'); } }
      : runtime(max);
    const times: number[] = [];
    let bytes = 0;
    for (let i = 0; i <= 20; i++) {
      calls = 0;
      const body = input();
      const started = performance.now();
      const result = await prepareQuiz(client, load, body);
      if (i) times.push(performance.now() - started);
      bytes = Math.max(bytes, Buffer.byteLength(JSON.stringify(result)));
      expect(calls).toBe(mode === 'outage' ? 2 : max ? 5 : 0);
      expect(quizAttemptResponseSchema.safeParse(result).success).toBe(true);
      for (const subject of DISCIPLINES) {
        const items = result.questions.filter((q) => q.discipline === subject);
        expect(items).toHaveLength(10);
        expect(items.filter((q) => q.source?.type === 'authentic')).toHaveLength(7);
        expect(items.filter((q) => q.source?.type === 'original' && q.source.visual?.kind === 'bars'))
          .toHaveLength(permanent ? 3 : 0);
      }
    }
    times.sort((a, b) => a - b);
    console.log(JSON.stringify({
      mode, simulatedCallMs: mode === 'hybrid' ? latency : 0, samples: times.length,
      p50Ms: Math.round(times[9]), p95Ms: Math.round(times[18]), largestResponseBytes: bytes,
    }));
  }
  logs.mockRestore();
}, 60_000);
