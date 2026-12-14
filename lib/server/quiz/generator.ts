import 'server-only';

import { randomUUID } from 'node:crypto';
import {
  generatedQuestionsResponseSchema,
  normalizeText,
  type Discipline,
} from '@/lib/contracts/quiz';
import type { AiDraft } from '@/lib/db/repositories/quizzes';
import type { UserAiRuntime } from '@/lib/server/ai/provider';
import { requestStructuredCompletion } from '@/lib/server/ai/structured';

// Keep a batch within both configured models' output budgets and 30 s transport timeout.
export const QUIZ_GENERATION_BATCH = 4;

const SYSTEM_PROMPT = `Crie exercícios autorais no estilo ENEM. Não reproduza nem parafraseie
questões de provas, textos de terceiros ou conteúdos já publicados. Use apenas texto simples
autossuficiente, sem imagens, tabelas, URLs ou Markdown. Responda apenas com JSON válido.
Escreva cinco alternativas distintas de A a E em ordem, exatamente uma correta. Não indique
a resposta no enunciado ou nas alternativas. Confira os fatos, os cálculos e o gabarito.
Na explicação, justifique o resultado e os distratores de forma objetiva.`;

// Reject explicit contradictions in simple integer equalities. This is a
// consistency check, not a general expression evaluator.
function validEqualities(text: string) {
  const equations = /(?<![\d.,+*/×÷−-])(\d{1,6})\s*([+×*÷/−-])\s*(\d{1,6})\s*=\s*(-?\d{1,12})(?!\d|[.,]\d|\s*[+×*÷/−%-])/gu;
  for (const match of text.matchAll(equations)) {
    if (/[+×*÷/−-]\s*$/u.test(text.slice(0, match.index))) continue;
    const [, a, operator, b, value] = match;
    const x = Number(a);
    const y = Number(b);
    const expected = operator === '+' ? x + y : '×*'.includes(operator) ? x * y
      : '÷/'.includes(operator) ? x / y : x - y;
    if (expected !== Number(value)) return false;
  }
  return true;
}

export async function generateQuestionsForDiscipline(
  runtime: UserAiRuntime,
  input: { discipline: Discipline; count: number; excluded: ReadonlySet<string>; stop: AbortSignal },
): Promise<AiDraft[]> {
  if (!Number.isInteger(input.count) || input.count < 1 || input.count > QUIZ_GENERATION_BATCH) {
    throw new RangeError('Quantidade inválida de questões.');
  }
  // Exclusions stay local. Only a fixed discipline, count and random seed leave the service.
  const response = await requestStructuredCompletion({
    runtime: {
      ...runtime,
      signal: runtime.signal ? AbortSignal.any([runtime.signal, input.stop]) : input.stop,
    },
    schema: generatedQuestionsResponseSchema.refine(({ questions }) => {
      const unique = new Set(input.excluded);
      return questions.length === input.count && questions.every((question) => {
        const stem = normalizeText(question.text);
        if (unique.has(stem) || (question.discipline && question.discipline !== input.discipline)) return false;
        unique.add(stem);
        return validEqualities(question.explanation);
      });
    }, { message: 'A IA deve retornar questões distintas e consistentes.' }),
    label: `generate-questions:${input.discipline}`,
    system: SYSTEM_PROMPT,
    user: `Crie exatamente ${input.count} questões contextualizadas de ${input.discipline}, de assuntos variados.
Varie os cenários com a semente ${randomUUID()}. Não inclua a semente na resposta.
Formato: {"questions":[{"discipline":"${input.discipline}","topic":"assunto","difficulty":"média","text":"enunciado","alternatives":[{"id":"A","text":"...","isCorrect":false},{"id":"B","text":"...","isCorrect":false},{"id":"C","text":"...","isCorrect":true},{"id":"D","text":"...","isCorrect":false},{"id":"E","text":"...","isCorrect":false}],"explanation":"explicação"}]}`,
    temperature: 0.7,
    maxTokens: 1_500 + input.count * 1_700,
  });

  return response.data.questions.map((question) => ({
    ...question,
    discipline: input.discipline,
    provider: response.provider,
    model: response.model,
  }));
}
