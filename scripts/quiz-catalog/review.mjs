import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  QUIZ_ALTERNATIVE_IDS, disciplineSchema, generatedQuestionSchema, quizCreditSchema, supportedQuizText,
} from '../../lib/contracts/quiz.ts';
import { printedFields, readLocal } from './sources.mjs';

const label = z.enum(QUIZ_ALTERNATIVE_IDS);
const approval = z.strictObject({
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  number: z.int().min(6).max(180),
  booklet: z.string().regex(/^D[12]_CD[1-8]$/),
  revision: z.int().positive(),
  discipline: disciplineSchema,
  topic: z.string().trim().min(1).max(200).refine(supportedQuizText),
  difficulty: z.enum(['fácil', 'média', 'difícil']).optional(),
  explanation: z.string().trim().min(20).max(6000),
  explanationAnswer: label,
  rights: z.string().trim().min(10).max(500),
  credit: quizCreditSchema,
  reviewed: z.literal(true), snapshotsAllowed: z.literal(true), textOnly: z.literal(true),
  reuseAllowed: z.literal(true), explanationReviewed: z.literal(true),
});

export function loadReview(path) {
  if (!path) return new Map();
  const rows = z.array(approval).min(1).max(180).parse(JSON.parse(readLocal(path)));
  const reviews = new Map(rows.map((row) => [row.digest, row]));
  if (reviews.size !== rows.length || new Set(rows.map((row) => row.number)).size !== rows.length) {
    throw new Error('Conflicting approvals');
  }
  return reviews;
}

// Accept one complete regular printed booklet, converted locally with pdftotext -layout.
// Positions 1–5 contain two language-specific keys and are never eligible.
export function parseKey(layout, year, booklet) {
  const match = /^D([12])_CD([1-8])$/.exec(booklet);
  if (year < 2020 || !match || (match[1] === '1') !== (Number(match[2]) <= 4)
      || !new RegExp('CADERNO\\s+' + match[2] + '\\b', 'i').test(layout)
      || !new RegExp('Gabarito\\s+' + year + '\\b', 'i').test(layout)) {
    throw new Error('Unexpected booklet');
  }
  const keys = new Map();
  const first = match[1] === '1' ? 6 : 91;
  const last = match[1] === '1' ? 90 : 180;
  // Older keys mark cancellations inline or in a numbered "Questão N Anulada"
  // footnote. Never infer a cancellation from a blank cell or an asterisk alone.
  for (const [, n, answer] of layout.matchAll(/\b(\d{1,3})[ \t]+([A-E]|[Aa]nulad[oa])\b/gu)) {
    const position = Number(n);
    if (position <= 5 && first === 6) continue;
    if (position < first || position > last || keys.has(position)) throw new Error('Unexpected key');
    keys.set(position, answer.length === 1 ? answer : 'Anulado');
  }
  if (keys.size !== last - first + 1) throw new Error('Incomplete answer key');
  return keys;
}

// Match the raw printed booklet without rewriting provider content. Some PDFs
// repeat a standalone choice marker before the same marker and its option.
function pdfText(value) {
  return value.normalize('NFC').replace(/\u00ad\s*/gu, '').replace(/\s+/gu, ' ').trim();
}

export function loadBooklet(path, booklet, year) {
  if (!path) return null;
  const raw = readLocal(path);
  const printedYear = /ENEM(20\d{2})ENEM\1/u.exec(raw)?.[1];
  if (printedYear && Number(printedYear) !== year) throw new Error('Wrong exam year');
  const code = booklet?.split('_CD')[1];
  if (!code || !new RegExp('CADERNO\\s+' + code + '\\b', 'i').test(raw)) throw new Error('Wrong booklet');
  const blocks = new Map();
  // Some editions split the heading across glyphs. Ignore duplicate foreign
  // language sections, but never pick one of two copies of an eligible number.
  const heading = /^\f?Q *U *E *S *T *Ã *O[ \t]+(\d{1,3})[ \t]*\r?\n/gimu;
  const parts = raw.split(heading);
  for (let i = 1; i < parts.length; i += 2) {
    const n = Number(parts[i]);
    if (n <= 5) continue;
    if (blocks.has(n)) throw new Error('Ambiguous number');
    const body = parts[i + 1].split(/^\*P?\d{6}[A-Z]+\d+\*[ \t]*\r?$/mu, 1)[0];
    blocks.set(n, body.replace(/^([A-E])\r?\n(?=\1[ \t])/gmu, ''));
  }
  return { digest: createHash('sha256').update(raw).digest('hex'), blocks };
}

function matchesPrint(exam, number, item) {
  // Compare each field separately. Whitespace changes must never allow text
  // to move between the passage and an option or between adjacent options.
  const fields = printedFields(exam.blocks.get(number));
  return fields && pdfText(fields.text) === pdfText(item.text)
    && fields.alternatives.every((text, i) => pdfText(text) === pdfText(item.alternatives[i]));
}

function subjectArea(n) {
  if (n <= 45) return 'LC';
  if (n <= 90) return 'CH';
  return n <= 135 ? 'CN' : 'MT';
}

// Use only the item file (UTF-8, semicolon-separated), never participant data.
export function loadMetadata(path, codes, keys) {
  if (!path) return null;
  if (!keys || !/^\d{1,6}(,\d{1,6})?$/.test(codes)) throw new Error('Missing booklet code');
  const [header, ...lines] = readLocal(path).trim().split(/\r?\n/);
  const columns = header.split(';');
  const names = ['CO_POSICAO', 'SG_AREA', 'CO_ITEM', 'TX_GABARITO', 'CO_HABILIDADE', 'IN_ITEM_ABAN', 'CO_PROVA'];
  if (!names.every((field) => columns.includes(field))) throw new Error('Missing item metadata');
  const metadata = new Map();
  for (const line of lines) {
    const cells = line.split(';');
    const [n, area, itemId, answer, skill, abandoned, code] = names.map((field) => cells[columns.indexOf(field)]);
    const position = Number(n);
    if (!codes.split(',').includes(code) || position <= 5) continue;
    if (cells.length !== columns.length || !keys.has(position) || metadata.has(position)
        || !/^\d{0,3}$/.test(skill)
        || subjectArea(position) !== area || !/^\d+$/.test(itemId) || !/^[01]$/.test(abandoned)
        || (abandoned === '0' && answer !== keys.get(position))) throw new Error('Conflicting item metadata');
    metadata.set(position, { itemId, code, skill, abandoned: abandoned === '1' });
  }
  if (!metadata.size) throw new Error('No matching metadata');
  return metadata;
}

const disciplines = { LC: ['Português'], CH: ['Geografia'], CN: ['Física', 'Química'], MT: ['Matemática'] };

export function evaluate(item, { reviews, keys, metadata, year, booklet, provider, exam }) {
  const review = reviews.get(item.digest);
  const number = review?.number ?? item.number;
  const answer = keys?.get(number);
  const official = metadata?.get(number);
  if (keys && !answer) return { reason: 'outsideBooklet' };
  if (answer === 'Anulado' || official?.abandoned) return { reason: 'cancelled' };
  if (answer && answer !== item.answer) return { reason: 'wrongKey' };
  if (exam && !matchesPrint(exam, number, item)) return { reason: 'printMismatch' };
  if (!review) return { reason: 'pending' };
  if (!keys || !exam || review.booklet !== booklet || ((metadata || year <= 2025) && !official)
      || (provider === 'enem-dev' && year > 2023)
      || (provider === 'maritaca' && (year < 2022 || year > 2024))
      || answer !== review.explanationAnswer) return { reason: 'unverified' };
  const area = subjectArea(number);
  if (!disciplines[area].includes(review.discipline)) return { reason: 'classification' };
  const { discipline, topic, difficulty, explanation, revision, ...evidence } = review;
  const parsed = generatedQuestionSchema.safeParse({
    text: item.text, discipline, topic, ...(difficulty ? { difficulty } : {}), explanation,
    alternatives: item.alternatives.map((text, index) => ({
      id: QUIZ_ALTERNATIVE_IDS[index], text, isCorrect: QUIZ_ALTERNATIVE_IDS[index] === answer,
    })),
  });
  if (!parsed.success) return { reason: 'invalid' };
  const sourceUrl = `https://download.inep.gov.br/enem/provas_e_gabaritos/${year}_PV_impresso_${booklet}.pdf`;
  return { question: {
    ...parsed.data,
    revision,
    provenance: {
      ...evidence, provider, exam: 'ENEM', year, edition: 'impresso', booklet, area,
      providerNumber: item.number, printDigest: exam.digest, answer, sourceUrl, keyUrl: sourceUrl.replace('_PV_', '_GB_'),
      ...(official ? { itemId: official.itemId, code: official.code, skill: official.skill } : {}),
    },
  } };
}
