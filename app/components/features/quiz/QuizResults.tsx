'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { quizSourceLabel, type QuizResult } from '@/lib/contracts/quiz';
import QuizCredit from './QuizCredit';
import QuizVisual from './QuizVisual';

type QuizResultsProps = { result: QuizResult; onNewQuiz: () => void };

function scoreLabel(score: number) {
  if (score < 40) return 'Precisa melhorar';
  if (score < 60) return 'Em desenvolvimento';
  if (score < 80) return 'Bom desempenho';
  return 'Excelente!';
}

export default function QuizResults({ result, onNewQuiz }: QuizResultsProps) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState('all');
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { headingRef.current?.focus(); }, []);
  const performance = useMemo(() => {
    const grouped = new Map<string, { total: number; correct: number }>();
    for (const question of result.questions) {
      const current = grouped.get(question.discipline) ?? { total: 0, correct: 0 };
      current.total += 1;
      if (question.isCorrect) current.correct += 1;
      grouped.set(question.discipline, current);
    }
    return [...grouped.entries()];
  }, [result.questions]);

  return (
    <div className="mx-auto max-w-3xl space-y-10">
      <section className="text-center">
        <h1 ref={headingRef} tabIndex={-1} className="text-lg font-semibold text-[var(--text)]">Seu resultado foi salvo</h1>
        <p className="mt-3 text-5xl font-bold text-(--brand-text)">{result.score}%</p>
        <p className="mt-2 text-lg font-semibold text-[var(--text)]">
          {result.correctAnswers} de {result.totalQuestions} questões corretas
        </p>
        <p className="mt-1 text-sm text-[var(--text-3)]">
          {scoreLabel(result.score)} · Erros: {result.wrongAnswers} · Em branco: {result.unansweredQuestions}
        </p>
      </section>

      {performance.length > 1 && (
        <section className="grid gap-3 sm:grid-cols-2">
          {performance.map(([discipline, values]) => (
            <div key={discipline} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <p className="text-sm font-semibold text-[var(--text)]">{discipline}</p>
              <p className="mt-1 text-xs text-[var(--text-3)]">{values.correct}/{values.total} acertos</p>
            </div>
          ))}
        </section>
      )}

      <section>
        <h2 className="mb-4 text-sm font-bold text-[var(--text)]">Revisão das questões</h2>
        <label className="mb-4 flex flex-wrap items-center gap-3 text-sm text-[var(--text-2)]">
          Mostrar
          <select value={filter} onChange={(event) => setFilter(event.target.value)}
            className="min-h-11 rounded-lg border border-[var(--border-hover)] bg-[var(--surface)] px-3 text-[var(--text)]">
            <option value="all">Todas ({result.totalQuestions})</option>
            <option value="wrong" disabled={!result.wrongAnswers}>Incorretas ({result.wrongAnswers})</option>
            <option value="blank" disabled={!result.unansweredQuestions}>Em branco ({result.unansweredQuestions})</option>
          </select>
        </label>
        <div className="space-y-3">
          {result.questions.map((question, index) => {
            if (filter === 'blank' && question.selectedAlternativeId !== null) return null;
            if (filter === 'wrong' && (question.isCorrect || question.selectedAlternativeId === null)) return null;
            const isExpanded = expanded[question.id] ?? false;
            const selected = question.alternatives.find(
              (alternative) => alternative.id === question.selectedAlternativeId
            );
            const correct = question.alternatives.find(
              (alternative) => alternative.id === question.correctAlternativeId
            );

            return (
              <div key={question.id} className={`overflow-hidden rounded-xl border ${question.isCorrect ? 'border-[var(--ai)]/30 bg-[var(--ai)]/5' : 'border-[var(--danger)]/30 bg-[var(--danger)]/5'}`}>
                <button
                  type="button"
                  onClick={() => setExpanded((current) => ({ ...current, [question.id]: !isExpanded }))}
                  className="flex w-full items-center gap-3 p-4 text-left"
                  aria-expanded={isExpanded}
                >
                  <span role="img" aria-label={question.selectedAlternativeId === null ? 'Não respondida' : question.isCorrect ? 'Correta' : 'Incorreta'} className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold text-[var(--bg)] ${question.isCorrect ? 'bg-[var(--ai)]' : 'bg-[var(--danger)]'}`}>
                    {question.selectedAlternativeId === null ? '–' : question.isCorrect ? '✓' : '✗'}
                  </span>
                  <span className="min-w-0 flex-1 text-sm wrap-anywhere font-medium text-[var(--text)]">Questão {index + 1} · {question.discipline} · {quizSourceLabel(question.source)}</span>
                  <span className="text-xs text-[var(--text-3)]">{isExpanded ? 'Fechar' : 'Revisar'}</span>
                </button>

                {isExpanded && (
                  <div className="space-y-3 wrap-anywhere border-t border-[var(--border)]/30 px-4 pb-4 pt-3 text-sm">
                    <p className="whitespace-pre-wrap leading-relaxed text-[var(--text-2)]">{question.text}</p>
                    {question.source?.type === 'original' && question.source.visual && (
                      <QuizVisual visual={question.source.visual} />
                    )}
                    {question.source?.type === 'authentic' && (
                      <p className="text-xs text-[var(--text-3)]"><QuizCredit credit={question.source.credit} /></p>
                    )}
                    <p className="rounded-lg bg-[var(--surface)] p-3 text-[var(--text-2)]">
                      <span className="block text-xs text-[var(--text-3)]">Sua resposta</span>
                      {selected ? `${selected.id}) ${selected.text}` : 'Não respondida'}
                    </p>
                    {!question.isCorrect && correct && (
                      <p className="rounded-lg bg-[var(--ai)]/10 p-3 text-[var(--ai)]">
                        <span className="block text-xs">Resposta correta</span>
                        {correct.id}) {correct.text}
                      </p>
                    )}
                    <p className="rounded-lg bg-[var(--surface)] p-3 leading-relaxed text-[var(--text-2)]">
                      <span className="mb-1 block text-xs font-semibold text-[var(--text)]">Explicação da AprovIA</span>
                      <span className="whitespace-pre-wrap">{question.explanation}</span>
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>

      <section className="flex flex-col justify-center gap-3 sm:flex-row">
        <button type="button" onClick={onNewQuiz} className="rounded-lg bg-[var(--brand)] px-6 py-3 font-medium text-white hover:bg-[var(--brand-hover)]">
          Novo simulado
        </button>
        <Link href="/conta" className="rounded-lg border border-[var(--border)] px-6 py-3 text-center font-medium text-[var(--text-2)] hover:bg-[var(--surface)]">
          Ver meu perfil
        </Link>
      </section>
    </div>
  );
}
