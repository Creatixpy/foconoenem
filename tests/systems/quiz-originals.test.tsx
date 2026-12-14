import { randomUUID } from 'node:crypto';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { quizSourceLabel, quizSourceSchema, quizVisualSchema, toPublicQuestion, type QuizVisual } from '@/lib/contracts/quiz';
import { parseQuizResult } from '@/lib/contracts/quiz-result';
import QuizVisualGrid from '@/app/components/features/quiz/QuizVisual';
import QuestionCard from '@/app/components/features/quiz/QuestionCard';

const visual: QuizVisual = {
  kind: 'bars', caption: 'Valores de teste', columns: ['Grupo', 'Quantidade'],
  rows: [['Primeiro', '3'], ['Segundo', '6'], ['Terceiro', '0']],
};

describe('originais da AprovIA', () => {
  it('preserva as medidas para leitores de tela e usa a mesma escala linear desde zero', () => {
    const html = renderToStaticMarkup(<QuizVisualGrid visual={visual} />);
    expect(html).toContain('<caption');
    expect(html).toContain(visual.caption);
    expect(html.match(/scope="row"/g)).toHaveLength(3);
    expect(html.match(/scope="col"/g)).toHaveLength(2);
    expect(html.match(/width:\d+%/g)).toEqual(['width:50%', 'width:100%', 'width:0%']);
    for (const cell of visual.rows.flat()) expect(html).toContain('>' + cell + '<');
    const plain = renderToStaticMarkup(<QuizVisualGrid visual={{ ...visual, kind: 'table' }} />);
    expect(plain).not.toMatch(/width:|aria-hidden|src=|href=/);
  });

  it('restringe os dados públicos à representação validada e distingue as três origens', () => {
    const id = randomUUID();
    const source = { type: 'original' as const, visual };
    const stored = {
      id, discipline: 'Geografia' as const, text: 'Quais são as medidas no grupo fictício?',
      alternatives: ['A', 'B', 'C', 'D', 'E'].map((id, i) => ({ id, text: String(i), isCorrect: i === 1 })),
      explanation: 'Apenas o segundo dado satisfaz o critério.',
    };
    const visible = toPublicQuestion({ ...stored, source });
    expect(visible.source).toEqual(source);
    const html = renderToStaticMarkup(<QuestionCard
      question={visible} questionIndex={0} totalQuestions={10} selectedAnswer={null}
      locked={false} submitting={false} finishDisabled={false} retrying={false}
      onNext={() => {}} onPrevious={() => {}} onSelectAnswer={() => {}}
    />);
    expect(html).toContain('aria-describedby="question-' + id + ' visual-' + id + '"');
    expect(html).toContain('<caption id="visual-' + id + '"');
    expect(html).not.toContain(stored.explanation);
    expect(JSON.stringify(visible)).not.toMatch(/explanation|isCorrect|provenance|answer|digest|provider/);
    expect(quizSourceLabel(source)).toMatch(/AprovIA.*IA/);
    expect(quizSourceLabel(source)).not.toContain('ENEM');
    expect(quizSourceLabel({ type: 'ai' })).toBe('Gerada por IA');
    expect(quizSourceSchema.safeParse({ type: 'authentic', year: 2024, credit: 'Teste', visual }).success).toBe(false);
    expect(quizSourceSchema.safeParse({ type: 'ai', visual }).success).toBe(false);
    expect(quizSourceSchema.safeParse({ ...source, answer: 'B' }).success).toBe(false);
    const result = parseQuizResult({
      id: randomUUID(), total_questions: 1, correct_answers: 1, wrong_answers: 0, unanswered_questions: 0, score: 100,
      questions_data: [{ ...stored, sourceType: source.type, sourceVisual: visual }],
      answers_data: [{ question_id: id, selected_alternative_id: 'B', is_correct: true }],
    });
    expect(result.questions[0]).toMatchObject({ source, correctAlternativeId: 'B', isCorrect: true });
  });

  it.each([
    { kind: 'image' }, { caption: 'https://example.test' }, { caption: 'Gabarito' }, { url: 'file' },
    { caption: '//example.test/x' }, { caption: 'file:/x' }, { caption: 'dados.svg' },
    { caption: 'Correta B' }, { caption: 'Resposta B' }, { caption: ' Exemplo' }, { caption: 'E\u202exemplo' },
    { rows: [['x', '<b>'], ['y', '6']] }, { rows: [['x', '0'], ['y', '0']] },
    { rows: [['x', '-10'], ['y', '50']] }, { rows: [['x', '1'], ['y', '2', '3']] },
    { rows: [['x', '3'], ['X', '4']] }, { columns: ['Valor', 'Valor'] },
    { kind: 'table', rows: [[], []], columns: [] },
    { rows: [['x', '1'], ['y', '10%']] }, { kind: 'table', columns: ['Região', 'Região', 'Total'] },
  ])('recusa visual malformado ou inseguro (%j)', (patch) => {
    expect(quizVisualSchema.safeParse({ ...visual, ...patch }).success).toBe(false);
  });
});
