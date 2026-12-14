// Read pinned, operator-supplied exports only. No provider or media URL is fetched.
import { createHash } from 'node:crypto';
import { lstatSync, opendirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { QUIZ_ALTERNATIVE_IDS, normalizeText, requiresQuizMedia, supportedQuizText } from '../../lib/contracts/quiz.ts';

const letter = z.enum(QUIZ_ALTERNATIVE_IDS);
const number = z.int().min(1).max(180);
const alternatives = z.array(z.string().trim().min(1).max(1000)).length(5);
const text = z.string().trim().min(20).max(8000);
const plain = z.strictObject({ number, text, alternatives, answer: letter });
const enemDev = z.strictObject({
  title: z.string(), year: z.int(), index: number, language: z.null(),
  discipline: z.enum(['matematica', 'linguagens', 'ciencias-humanas', 'ciencias-natureza']),
  context: z.string().nullable(), alternativesIntroduction: z.string().nullable(),
  files: z.array(z.never()).max(0), correctAlternative: letter,
  alternatives: z.array(z.strictObject({
    letter, text: z.string(), isCorrect: z.boolean(), file: z.null(),
  })).length(5),
});
const maritaca = z.strictObject({
  id: z.string().regex(/^questao_\d{1,3}$/), exam: z.string(), ledor: z.boolean(),
  IU: z.literal(false), description: z.array(z.never()).max(0), figures: z.array(z.never()).max(0),
  question: text, alternatives, label: letter,
});

export function readLocal(path, maxBytes = 4_000_000) {
  const file = lstatSync(path);
  if (!file.isFile() || file.size > maxBytes) throw new Error('Invalid local file');
  return new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(path));
}

function readLines(input) {
  const lines = readLocal(input).split(/\r?\n/).filter((line) => line.trim());
  if (lines.length > 200) throw new Error('Too many rows');
  return lines.map((line) => () => JSON.parse(line));
}

function readBulk(input, year) {
  const directory = join(input, String(year), 'questions');
  for (const path of [input, join(input, String(year)), directory]) {
    if (!lstatSync(path).isDirectory()) throw new Error('Invalid folder');
  }
  const dir = opendirSync(directory);
  const rows = [];
  try {
    for (let entry; (entry = dir.readSync());) {
      if (rows.length >= 200 || !entry.isDirectory() || !/^\d{1,3}(-ingles|-espanhol)?$/.test(entry.name)) {
        throw new Error('Unexpected export structure');
      }
      rows.push(entry.name);
    }
  } finally {
    dir.closeSync();
  }
  return rows.sort().map((name) => () => {
    const raw = JSON.parse(readLocal(join(directory, name, 'details.json'), 64_000));
    if (String(raw.index) !== name.split('-')[0]) throw new Error('Wrong number');
    return raw;
  });
}

// The regular booklet comes from pdftotext -raw. Only extract candidates that
// have a complete, ordered set of line markers. Reviewers still check the PDF
// visually for missing passages, formatting and non-text material.
export function printedFields(block) {
  if (!block) return null;
  const markers = [...block.matchAll(/^([A-E])[ \t]+/gmu)].slice(-5);
  if (!QUIZ_ALTERNATIVE_IDS.every((id, i) => markers[i]?.[1] === id)) return null;
  return {
    text: block.slice(0, markers[0].index),
    alternatives: markers.map((marker, i) =>
      block.slice(marker.index + marker[0].length, markers[i + 1]?.index)),
  };
}

function readPrintedBooklet(input, year, { exam, keys }) {
  if (input) return readLines(input);
  if (!exam || !keys) throw new Error('Missing exam');
  return Array.from(keys, ([number, answer]) => () => {
    if (answer === 'Anulado') return { answer };
    const fields = printedFields(exam.blocks.get(number));
    if (!fields) throw new Error('No extracted text');
    return { year, number, answer, ...fields };
  });
}

export const adapters = {
  'enem-dev': {
    read: readBulk,
    parse(raw, year) {
      const row = enemDev.parse(raw);
      if (row.year !== year || row.alternatives.some((a, i) =>
        a.letter !== QUIZ_ALTERNATIVE_IDS[i] || a.isCorrect !== (a.letter === row.correctAlternative)
      )) throw new Error('Inconsistent export');
      return {
        number: row.index,
        text: [row.context, row.alternativesIntroduction].filter(Boolean).join('\n\n'),
        alternatives: row.alternatives.map((a) => a.text),
        answer: row.correctAlternative,
      };
    },
  },
  maritaca: {
    read: readLines,
    parse(raw, year) {
      const row = maritaca.parse(raw);
      if (row.exam !== String(year)) throw new Error('Wrong edition');
      return { number: Number(row.id.slice(8)), text: row.question, alternatives: row.alternatives, answer: row.label };
    },
  },
  inep: {
    read: readPrintedBooklet,
    parse(raw, year) {
      const { year: edition, ...question } = raw;
      if (year !== edition) throw new Error('Wrong edition');
      return question;
    },
  },
};

export function candidate(adapter, raw, year, provider) {
  if (raw?.label === 'Anulado' || raw?.answer === 'Anulado') return { reason: 'cancelled' };
  if (raw?.files?.length || raw?.IU || raw?.figures?.length || raw?.description?.length
      || (Array.isArray(raw?.alternatives) && raw.alternatives.some((a) => a?.file))) return { reason: 'media' };
  if (raw?.language || (provider === 'maritaca' && Number(raw?.id?.slice(8)) <= 5)) return { reason: 'language' };
  const item = plain.parse(adapter.parse(raw, year));
  if (new Set(item.alternatives.map(normalizeText)).size !== QUIZ_ALTERNATIVE_IDS.length) {
    return { reason: 'invalid' };
  }
  if (![item.text, ...item.alternatives].every(supportedQuizText)) return { reason: 'unsupported' };
  if ([item.text, ...item.alternatives].some(requiresQuizMedia)) return { reason: 'media' };
  const digest = createHash('sha256').update(JSON.stringify({ provider, year, ...item })).digest('hex');
  return { ...item, digest };
}
