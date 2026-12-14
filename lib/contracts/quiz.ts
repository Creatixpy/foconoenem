import { z } from 'zod';

export const DISCIPLINES = [
  'Matemática',
  'Português',
  'Química',
  'Física',
  'Geografia',
] as const;

export const disciplineSchema = z.enum(DISCIPLINES);
export type Discipline = z.infer<typeof disciplineSchema>;

export const QUIZ_ALTERNATIVE_IDS = ['A', 'B', 'C', 'D', 'E'] as const;

export const QUIZ_QUESTIONS_PER_DISCIPLINE = 10;
export const QUIZ_AUTHENTIC_PER_DISCIPLINE = 7;
export const QUIZ_MAX_QUESTIONS = QUIZ_QUESTIONS_PER_DISCIPLINE * DISCIPLINES.length;

export const quizAlternativeSchema = z.strictObject({
  id: z.string().trim().min(1).max(16),
  text: z.string().trim().min(1).max(1_000),
  isCorrect: z.boolean(),
});

function createQuestionSchema(allowLegacy: boolean) {
  return z
    .strictObject({
      discipline: disciplineSchema.optional(),
      topic: z.string().trim().min(1).max(200).optional(),
      difficulty: z.string().trim().min(1).max(50).optional(),
      text: z.string().trim().min(20).max(8_000),
      alternatives: allowLegacy
        ? z.array(quizAlternativeSchema).min(4).max(QUIZ_ALTERNATIVE_IDS.length)
        : z.array(quizAlternativeSchema).length(QUIZ_ALTERNATIVE_IDS.length),
      explanation: z.string().trim().min(20).max(6_000),
    })
    .superRefine((question, context) => {
      const ids = new Set(question.alternatives.map((alternative) => alternative.id));
      const texts = new Set(
        question.alternatives.map((alternative) => normalizeText(alternative.text))
      );
      const correctCount = question.alternatives.filter(
        (alternative) => alternative.isCorrect
      ).length;

      if (ids.size !== question.alternatives.length) {
        context.addIssue({ code: 'custom', message: 'Os IDs das alternativas devem ser únicos.' });
      }
      if (texts.size !== question.alternatives.length) {
        context.addIssue({ code: 'custom', message: 'Os textos das alternativas devem ser únicos.' });
      }
      if (correctCount !== 1) {
        context.addIssue({ code: 'custom', message: 'A questão deve ter exatamente uma alternativa correta.' });
      }
      if (question.alternatives.length === QUIZ_ALTERNATIVE_IDS.length &&
          !QUIZ_ALTERNATIVE_IDS.every((id, i) => allowLegacy ? ids.has(id) : question.alternatives[i].id === id)) {
        context.addIssue({ code: 'custom', message: 'As alternativas devem usar os IDs A, B, C, D e E.' });
      }
    });
}

// New items are self-contained plain text. Preserve legacy data on reads.
export function supportedQuizText(value: string): boolean {
  return !/[\p{Cc}\p{Cf}]/u.test(value.replace(/[\r\n]/gu, ''))
    && !/(?:https?:|javascript:|data:|www\.|<\/?[a-z!]|!\[|\]\(|\\[a-z]+|\$\$|\|.*\||^#{1,6}\s|\*\*|\uFFFD)/imu.test(value);
}

// Keep self-contained subjects like figures of speech and the periodic table.
export function requiresQuizMedia(value: string): boolean {
  const text = value.replace(/\s+/gu, ' ');
  return /\b(?:gráficos?|tabelas?|figuras?|imagem|imagens|diagramas?|mapas?|esquemas?|ilustraç(?:ão|ões)|tirinhas?|charges?) (?:a seguir|abaixo|acima|mostra|ilustra|apresenta|indica|representa|[12]\b)/iu.test(text)
    || /\b(?:observe|analise|segundo|conforme|mostrad[oa]s? n[ao]|apresentad[oa]s? n[ao]) (?:[oa]s? )?(?:gráfico|tabela(?! periódica)|figura(?! de linguagem)|imagem|mapa|diagrama|esquema|ilustração|tirinha|charge)/iu.test(text);
}

function containsAnswer(value: string) {
  const text = value.replace(/\s+/gu, ' ');
  return /\b(?:gabarito|isCorrect|explicação|resposta certa|resposta *:)|\( *correta *\)|[✓✔✅]/iu.test(text)
    || /\b(?:alternativa|resposta|opção) correta *(?:é|:)|\b(?:alternativa|letra|opção) [A-E] é (?:a )?correta/iu.test(text);
}

export const generatedQuestionSchema = createQuestionSchema(false).superRefine((question, context) => {
  const visible = [question.text, ...question.alternatives.map(({ text }) => text)];
  if (![...visible, question.explanation].every(supportedQuizText)
      || visible.some((text) => containsAnswer(text) || requiresQuizMedia(text))) {
    context.addIssue({ code: 'custom', message: 'A questão exige conteúdo não suportado.' });
  }
  const correct = question.alternatives.find(({ isCorrect }) => isCorrect);
  // Lowercase articles and conjunctions in Portuguese are not answer letters.
  const explanation = question.explanation.replace(/\s+/gu, ' ');
  const labels = [
    ...explanation.matchAll(/(?:gabarito|(?:resposta|alternativa|opção) correta) *(?:é|:)? *(?:a )?(?:letra |alternativa )?\(?([A-E])\b/giu),
    ...explanation.matchAll(/(?:alternativa|letra|opção) ([A-E]) é (?:a )?correta/giu),
  ];
  if (labels.some(([, id]) => id === id.toUpperCase() && id !== correct?.id)) {
    context.addIssue({ code: 'custom', message: 'Explicação incompatível com o gabarito.' });
  }
});
// Previously issued attempts and result snapshots retain their original choices.
export const storedQuestionSchema = createQuestionSchema(true);

export const generatedQuestionsResponseSchema = z.strictObject({
  questions: z.array(generatedQuestionSchema).min(1).max(QUIZ_QUESTIONS_PER_DISCIPLINE),
});

export const createQuizSchema = z.strictObject({
  requestId: z.uuid().toLowerCase(),
  disciplines: z.array(disciplineSchema).min(1).max(DISCIPLINES.length),
});

export const submitQuizSchema = z.strictObject({
  attemptId: z.uuid(),
  selectedAnswers: z.record(z.uuid(), z.string().trim().min(1).max(16)),
});

export type QuizAlternative = z.infer<typeof quizAlternativeSchema>;
export const quizCreditSchema = z.string().trim().min(3).max(300)
  .refine((value) => supportedQuizText(value) && !containsAnswer(value)
    && !/correta|resposta|[\r\n]/iu.test(value));

// Each original carries its own immutable data. Only these plain labels and
// values reach the renderer, never markup, addresses or plotting instructions.
export function supportedOriginalText(value: string): boolean {
  return supportedQuizText(value)
    && !/(?:\/\/|(?:file|ftp|mailto|blob|vbscript):|\.(?:png|jpe?g|gif|webp|avif|svg)\b|<\?)/iu.test(value);
}

const visualLabel = z.string().min(1).max(60).refine((value) =>
  value === value.trim() && !/[<>\r\n]|\b(?:correta|resposta|answer|correct)\b/iu.test(value)
  && supportedOriginalText(value) && !containsAnswer(value));

export const quizVisualSchema = z.strictObject({
  kind: z.enum(['table', 'bars']),
  caption: visualLabel,
  columns: z.array(visualLabel).min(2).max(4),
  rows: z.array(z.array(visualLabel).min(2).max(4)).min(2).max(10),
}).refine(({ kind, columns, rows }) =>
  columns.length >= 2 && rows.every((row) => row.length === columns.length)
  && new Set(columns.map(normalizeText)).size === columns.length
  && new Set(rows.map(([name]) => normalizeText(name))).size === rows.length
  && (kind !== 'bars' || (columns.length === 2
    && rows.every(([, value]) => /^(0|[1-9]\d{0,6})$/u.test(value))
    && rows.some(([, value]) => Number(value) > 0)))
);
export type QuizVisual = z.infer<typeof quizVisualSchema>;

// Drafts issued before the hybrid catalog have no attribution and were AI-only.
export const quizSourceSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('ai') }),
  z.strictObject({ type: z.literal('original'), visual: quizVisualSchema.optional() }),
  z.strictObject({
    type: z.literal('authentic'),
    year: z.number().int().min(2000).max(2099),
    credit: quizCreditSchema,
  }),
]);
export type QuizSource = z.infer<typeof quizSourceSchema>;

export function quizSourceLabel(source?: QuizSource): string {
  if (source?.type === 'original') return 'AprovIA · Original gerada por IA';
  return source?.type === 'authentic' ? `ENEM ${source.year}` : 'Gerada por IA';
}

export type CanonicalQuestion = Omit<z.infer<typeof generatedQuestionSchema>, 'discipline'> & {
  id: string;
  discipline: Discipline;
  source?: QuizSource;
};

export const publicQuestionSchema = z.strictObject({
  id: z.uuid(),
  discipline: disciplineSchema,
  source: quizSourceSchema.optional(),
  text: z.string().trim().min(20).max(8_000),
  alternatives: z.array(quizAlternativeSchema.omit({ isCorrect: true })).min(4).max(QUIZ_ALTERNATIVE_IDS.length),
});

export const quizQuestionReviewSchema = z.strictObject({
  id: z.uuid(),
  discipline: disciplineSchema,
  source: quizSourceSchema.optional(),
  text: z.string().trim().min(20).max(8_000),
  alternatives: z.array(quizAlternativeSchema).min(4).max(QUIZ_ALTERNATIVE_IDS.length),
  explanation: z.string().trim().min(20).max(6_000),
  topic: z.string().trim().min(1).max(200).optional(),
  difficulty: z.string().trim().min(1).max(50).optional(),
  selectedAlternativeId: z.string().trim().min(1).max(16).nullable(),
  correctAlternativeId: z.string().trim().min(1).max(16),
  isCorrect: z.boolean(),
});

export const quizResultSchema = z.strictObject({
  id: z.uuid(),
  totalQuestions: z.number().int().positive(),
  correctAnswers: z.number().int().nonnegative(),
  wrongAnswers: z.number().int().nonnegative(),
  unansweredQuestions: z.number().int().nonnegative(),
  score: z.number().int().min(0).max(100),
  questions: z.array(quizQuestionReviewSchema).min(1).max(QUIZ_MAX_QUESTIONS),
}).refine((result) =>
  result.totalQuestions === result.questions.length
    && new Set(result.questions.map(({ id }) => id)).size === result.totalQuestions
    && result.correctAnswers + result.wrongAnswers + result.unansweredQuestions === result.totalQuestions
);

export const quizAttemptResponseSchema = z.strictObject({
  attemptId: z.uuid(),
  expiresAt: z.iso.datetime({ offset: true }),
  questions: z.array(publicQuestionSchema).min(1).max(QUIZ_MAX_QUESTIONS)
    .refine((questions) => new Set(questions.map(({ id }) => id)).size === questions.length),
});

export type PublicQuestion = z.infer<typeof publicQuestionSchema>;
export type QuizQuestionReview = z.infer<typeof quizQuestionReviewSchema>;
export type QuizResult = z.infer<typeof quizResultSchema>;

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function toPublicQuestion(question: CanonicalQuestion): PublicQuestion {
  return {
    id: question.id,
    discipline: question.discipline,
    source: quizSourceSchema.parse(question.source ?? { type: 'ai' }),
    text: question.text,
    alternatives: question.alternatives.map(({ id, text }) => ({ id, text })),
  };
}
