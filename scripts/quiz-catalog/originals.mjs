import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  QUIZ_ALTERNATIVE_IDS, generatedQuestionSchema, normalizeText, quizVisualSchema, supportedOriginalText,
} from '../../lib/contracts/quiz.ts';
import { readLocal } from './sources.mjs';

const classification = {
  Matemática: ['M', 'MT'], Português: ['P', 'LC'], Química: ['Q', 'CN'],
  Física: ['F', 'CN'], Geografia: ['G', 'CH'],
};

// The checksum covers the full version, including the explanation and visual.
// It ties a private review to its input. It does not certify authorship.
const original = z.strictObject({
  id: z.string().regex(/^[MPQFG][0-9]{3,8}$/),
  revision: z.int().positive().max(2_147_483_647),
  skill: z.string().regex(/^(MT|LC|CN|CH)-H([1-9]|[12][0-9]|30)$/),
  question: generatedQuestionSchema,
  visual: quizVisualSchema.optional(),
  review: z.strictObject({
    author: z.literal('openai-codex'),
    method: z.literal('ai'),
    answer: z.enum(QUIZ_ALTERNATIVE_IDS),
    digest: z.string().regex(/^[a-f0-9]{64}$/),
    approved: z.literal(true),
  }),
});

export function originalDigest({ id, revision, skill, question, visual }) {
  return createHash('sha256').update(JSON.stringify({ id, revision, skill, question, visual })).digest('hex');
}

export function readOriginals(path) {
  const rows = z.array(original).min(1).max(1000).parse(JSON.parse(readLocal(path)));
  const ids = new Set();
  const stems = new Set();
  return rows.map((row) => {
    const { id, revision, skill, question, visual, review } = row;
    const { discipline, topic, difficulty, text, alternatives } = question;
    const stem = normalizeText(text);
    if (!discipline || !topic || !['fácil', 'média', 'difícil'].includes(difficulty)
        || ![topic, text, question.explanation, ...alternatives.map((a) => a.text)].every(supportedOriginalText)
        || id[0] !== classification[discipline][0] || !skill.startsWith(classification[discipline][1])
        || alternatives.find((a) => a.isCorrect)?.id !== review.answer || originalDigest(row) !== review.digest
        || ids.has(id) || stems.has(stem)) {
      throw new Error('Invalid original');
    }
    ids.add(id);
    stems.add(stem);
    return {
      ...question, revision,
      provenance: {
        provider: 'aprovia', author: review.author, review: review.method, reviewed: true,
        originalId: id, skill, digest: review.digest, answer: review.answer, ...(visual && { visual }),
      },
    };
  });
}
