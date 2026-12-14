import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { adapters, candidate, readLocal } from '../../scripts/quiz-catalog/sources.mjs';
import { evaluate, loadBooklet, loadMetadata, loadReview, parseKey } from '../../scripts/quiz-catalog/review.mjs';

const year = 2026;
const booklet = 'D2_CD5';
const answers = ['Um', 'Dois', 'Três', 'Quatro', 'Cinco'];
const printed = 'Uma turma recebeu três exemplares. Quantos exemplares recebeu?';
const raw = { year, number: 150, text: printed, alternatives: answers, answer: 'C' };
const item = candidate(adapters.inep, raw, year, 'inep');
const review = {
  number: raw.number, booklet, digest: item.digest, revision: 1, discipline: 'Matemática',
  topic: 'Contagem', difficulty: 'fácil', explanation: 'A alternativa correta é C, pois a turma recebeu três exemplares.',
  explanationAnswer: 'C', rights: 'Material fictício de teste local.', credit: 'Exemplo local',
  reviewed: true, snapshotsAllowed: true, textOnly: true, reuseAllowed: true, explanationReviewed: true,
};
const provider = {
  id: 'questao_150', exam: '2026', IU: false, ledor: false, description: [], figures: [],
  question: printed, alternatives: answers, label: 'C',
};
const key = 'CADERNO 5\nGabarito 2026\n' + Array.from({ length: 90 }, (_, i) => `${i + 91} C`).join('\n');
const exam = 'CADERNO 5\nQUESTÃO 150\n' + printed + '\nA Um\nB Dois\nC Três\nD Quatro\nE Cinco\n';
const header = 'CO_POSICAO;SG_AREA;CO_ITEM;TX_GABARITO;CO_HABILIDADE;IN_ITEM_ABAN;CO_PROVA\n';
let dir;
const save = (name, body) => {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
};
function context(changes = {}) {
  return {
    provider: 'inep', year, booklet, keys: parseKey(key, year, booklet),
    exam: loadBooklet(save('exam', exam), booklet),
    reviews: loadReview(save('review', JSON.stringify([{ ...review, ...changes }]))),
  };
}

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'quiz-source-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('revisão de material do ENEM', () => {
  it('conserva a ordem e a atribuição do enunciado composto e valida as marcações do ENEM.dev', () => {
    const row = {
      title: 'Exemplo', index: 150, year, discipline: 'matematica', language: null, files: [],
      context: 'Primeiro vem o texto de apoio.', alternativesIntroduction: 'Qual é a resposta?',
      correctAlternative: 'C', alternatives: answers.map((text, i) => ({
        letter: 'ABCDE'[i], text, file: null, isCorrect: i === 2,
      })),
    };
    expect(candidate(adapters['enem-dev'], row, year, 'enem-dev')).toMatchObject({
      text: row.context + '\n\n' + row.alternativesIntroduction, answer: 'C', alternatives: answers,
    });
    expect(() => candidate(adapters['enem-dev'], { ...row, correctAlternative: 'A' }, year, 'enem-dev')).toThrow();
    row.alternatives[0].file = 'https://invalid.test/file';
    expect(candidate(adapters['enem-dev'], row, year, 'enem-dev')).toEqual({ reason: 'media' });
  });

  it.each([
    [{ IU: true }, 'media'], [{ figures: ['https://invalid.test/media'] }, 'media'],
    [{ label: 'Anulado' }, 'cancelled'], [{ id: 'questao_01' }, 'language'],
    [{ question: printed + '<script>invalid</script>' }, 'unsupported'],
    [{ question: printed + ' ![figura](data:image/png,...)' }, 'unsupported'],
    [{ question: printed + ' \\frac{1}{2}' }, 'unsupported'],
    [{ question: printed + ' A figura a seguir representa a divisão.' }, 'media'],
    [{ alternatives: [...answers.slice(0, 4), '  um '] }, 'invalid'],
  ])('exclui itens Maritaca não suportados (%j)', (patch, reason) => {
    expect(candidate(adapters.maritaca, { ...provider, ...patch }, year, 'maritaca')).toEqual({ reason });
  });

  it('confere digest, prova, gabarito, disciplina e explicação independentemente', () => {
    const ctx = context();
    const { question } = evaluate(item, ctx);
    expect(question.provenance).toMatchObject({
      answer: 'C', exam: 'ENEM', year, number: 150, provider: 'inep', booklet,
      sourceUrl: 'https://download.inep.gov.br/enem/provas_e_gabaritos/2026_PV_impresso_D2_CD5.pdf',
      keyUrl: 'https://download.inep.gov.br/enem/provas_e_gabaritos/2026_GB_impresso_D2_CD5.pdf',
    });
    expect(question.alternatives.map((a) => a.text)).toEqual(answers);
    expect(question.alternatives.filter((a) => a.isCorrect).map((a) => a.id)).toEqual(['C']);
    expect(evaluate(item, { ...ctx, keys: new Map([[150, 'Anulado']]) }).reason).toBe('cancelled');
    expect(evaluate(item, { ...ctx, keys: new Map([[150, 'D']]) }).reason).toBe('wrongKey');
    expect(evaluate(item, context({ digest: '0'.repeat(64) })).reason).toBe('pending');
    expect(evaluate(item, context({ discipline: 'Física' })).reason).toBe('classification');
    expect(evaluate(item, context({ booklet: 'D2_CD6' })).reason).toBe('unverified');
    expect(evaluate(item, context({ explanationAnswer: 'A' })).reason).toBe('unverified');
    expect(evaluate(item, context({ explanation: 'A resposta correta é D, em qualquer caso.' })).reason).toBe('invalid');
    expect(evaluate({ ...item, alternatives: answers.toReversed() }, ctx).reason).toBe('printMismatch');
    expect(evaluate({ ...item, text: 'Outro contexto, com o mesmo gabarito.' }, ctx).reason).toBe('printMismatch');
  });

  it('distingue o artigo A do início das alternativas e exige a última opção completa', () => {
    const ctx = context();
    const stem = printed.replace('Uma', 'A');
    const body = exam.replace(printed, stem).replace('QUESTÃO', '\fQ U ES T Ã O');
    const compare = (content) => evaluate({ ...item, text: stem }, {
      ...ctx, exam: loadBooklet(save('exam', content), booklet),
    });
    expect(compare(body + '*P020525AMRE8*\n')).toHaveProperty('question');
    expect(compare(body + 'com uma segunda condição.').reason).toBe('printMismatch');
    expect(compare(body.replace('A Um\nB Dois', 'A Um B\nDois')).reason).toBe('printMismatch');
    expect(() => loadBooklet(save('other-year', 'ENEM2025ENEM2025\n' + body), booklet, year)).toThrow();
    expect(() => compare(body + body)).toThrow('Ambiguous number');
  });

  it('extrai o texto da prova regular sem depender de uma transcrição externa', () => {
    const ctx = context();
    const rows = adapters.inep.read(undefined, year, ctx);
    expect(rows).toHaveLength(90);
    const extracted = candidate(adapters.inep, rows[150 - 91](), year, 'inep');
    expect(extracted).toEqual(item);
    expect(evaluate(extracted, ctx).question.provenance).toMatchObject({ answer: 'C', number: 150 });
    expect(() => rows[0]()).toThrow('No extracted text');
  });

  it('exclui anulações na célula ou em nota numerada e recusa lacunas e conflitos', () => {
    const layout = key.replace('150 C', '150 *').replace('151 C', '151 anulada');
    const footnote = '\n* Questão 150 Anulada';
    expect(() => parseKey(layout, year, booklet)).toThrow('Incomplete answer key');
    expect(() => parseKey(key + footnote, year, booklet)).toThrow('Unexpected key');
    const keys = parseKey(layout + footnote, year, booklet);
    expect(keys.get(150)).toBe('Anulado');
    expect(keys.get(151)).toBe('Anulado');
    expect(keys.get(152)).toBe('C');
    expect(evaluate(item, { ...context(), keys }).reason).toBe('cancelled');
  });

  it('ignora as seções duplicadas de língua estrangeira sem deslocar os números seguintes', () => {
    const title = 'CADERNO 1\nGabarito 2026\n';
    const layout = title + Array.from({ length: 90 }, (_, i) =>
      i < 5 ? (i + 1) + ' C D' : (i + 1) + ' C').join('\n');
    const firstDay = 'D1_CD1';
    const keys = parseKey(layout, 2026, firstDay);
    const parts = 'QUESTÃO 1\nLíngua estrangeira\n'.repeat(2) + exam.slice(10).replace('150', '6');
    const book = loadBooklet(save('exam1', title + parts), firstDay);
    expect(keys.size).toBe(85);
    expect([...book.blocks.keys()]).toEqual([6]);
    expect(adapters.inep.read(undefined, year, { exam: book, keys })[0]().number).toBe(6);
  });

  it.each(['reviewed', 'reuseAllowed', 'snapshotsAllowed', 'textOnly', 'explanationReviewed'])(
    'impede aprovação sem %s', (field) => expect(() => context({ [field]: false })).toThrow(),
  );

  it('recusa crédito com gabarito, aprovação duplicada e extração incompleta', () => {
    expect(() => context({ credit: 'Resposta correta C' })).toThrow();
    expect(() => loadReview(save('review', JSON.stringify([review, review])))).toThrow();
    expect(() => parseKey(key.replace('100 C', ''), year, booklet)).toThrow();
    expect(() => parseKey(key, year, 'D2_CD8')).toThrow();
    expect(() => parseKey(key, year - 1, booklet)).toThrow();
    expect(() => parseKey(key + '\n100 D', year, booklet)).toThrow();
  });

  it('exclui abandonos dos microdados mesmo com letra na prova', () => {
    const ctx = context();
    const load = (values) => loadMetadata(save('items', header + values), '1500', ctx.keys);
    const metadata = load('150;MT;100;C;1;1;1500');
    expect(evaluate(item, { ...ctx, metadata }).reason).toBe('cancelled');
    expect(() => load('150;MT;100;B;1;0;1500')).toThrow();
    expect(() => load('150;CN;100;C;1;0;1500')).toThrow();
    expect(evaluate(item, { ...ctx, metadata: load('150;MT;100;C;1;0;1500') }).question.provenance)
      .toMatchObject({ itemId: '100', skill: '1', code: '1500' });
  });

  it('limita o tamanho e não segue links simbólicos de arquivos de entrada', () => {
    const file = save('file', '12345');
    const link = join(dir, 'link');
    symlinkSync(file, link);
    expect(() => readLocal(file, 4)).toThrow();
    expect(() => readLocal(link)).toThrow();
  });

  it('a simulação dispensa rede e a escrita exige destino explícito e revisão válida', () => {
    const args = [
      'scripts/import-quiz-catalog.mjs', '--year', '2026', '--source', 'inep',
      '--input', save('input', JSON.stringify(raw)), '--booklet', booklet,
      '--key', save('answer-key', key), '--exam', save('exam', exam),
      '--reviews', save('reviews', JSON.stringify([review])),
    ];
    const testValue = crypto.randomUUID();
    const run = (...flags) => spawnSync(process.execPath, [...args, ...flags], {
      encoding: 'utf8', env: { SUPABASE_URL: 'https://invalid.test', SUPABASE_SERVICE_ROLE_KEY: testValue },
    });
    const clean = run();
    expect(clean.status).toBe(0);
    expect(JSON.parse(clean.stdout)).toMatchObject({ dryRun: true, eligible: 1, inserted: 0 });
    expect(run('--apply').status).toBe(1);
    const refused = run('--apply', '--target', 'invalid.test');
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain('persistence');
    expect(refused.stderr).not.toContain(testValue);
    expect(refused.stderr).not.toContain('exemplares');
    save('input', JSON.stringify({ ...raw, text: printed + ' Mudança!' }));
    expect(run('--dry-run').stderr).toContain('reviewMatch');
  });
});

describe('importação de originais', () => {
  it('vincula a revisão a todos os dados e recusa duplicata ou atribuição errada', async () => {
    const { originalDigest, readOriginals } = await import('../../scripts/quiz-catalog/originals.mjs');
    const q = {
      id: 'M801', revision: 1, skill: 'MT-H25',
      question: {
        discipline: review.discipline, topic: review.topic, difficulty: review.difficulty, text: printed,
        alternatives: answers.map((text, index) => ({ id: 'ABCDE'[index], text, isCorrect: index === 2 })),
        explanation: review.explanation,
      },
      visual: { kind: 'table', caption: 'Exemplares', columns: ['Turma', 'Total'], rows: [['I', '3'], ['II', '0']] },
    };
    const record = { ...q, review: {
      author: 'openai-codex', method: 'ai', answer: 'C', digest: originalDigest(q), approved: true,
    } };
    const read = (...rows) => readOriginals(save('originals', JSON.stringify(rows)));
    expect(read(record)[0].provenance).toMatchObject({
      provider: 'aprovia', originalId: q.id, reviewed: true, visual: q.visual, answer: 'C',
    });
    expect(() => read(record, record)).toThrow();
    expect(() => read({ ...record, review: { ...record.review, answer: 'B' } })).toThrow();
    expect(() => read({ ...record, review: { ...record.review, approved: false } })).toThrow();
    expect(() => read({ ...record, visual: undefined })).toThrow();
    expect(() => read({ ...record, question: { ...q.question, explanation: 'Explicação diferente do texto original.' } })).toThrow();
    expect(() => read({ ...record, provider: 'inep' })).toThrow();
    const other = { ...q, id: 'P801' };
    expect(() => read({ ...other, review: { ...record.review, digest: originalDigest(other) } })).toThrow();
    for (const patch of [
      { topic: 'file:/x' }, { text: printed + ' //example.test/x' },
      { explanation: review.explanation + ' example.test/photo.jpg' },
      { alternatives: [{ ...q.question.alternatives[0], text: 'blob:imagem' }, ...q.question.alternatives.slice(1)] },
    ]) {
      const updated = { ...q, question: { ...q.question, ...patch } };
      expect(() => read({ ...updated, review: { ...record.review, digest: originalDigest(updated) } })).toThrow();
    }
  });
});
