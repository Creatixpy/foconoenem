'use client';

import { useEffect, useRef } from 'react';
import { quizSourceLabel, type PublicQuestion } from '@/lib/contracts/quiz';
import QuizCredit from './QuizCredit';
import QuizVisual from './QuizVisual';

type QuestionCardProps = {
  question: PublicQuestion;
  questionIndex: number;
  totalQuestions: number;
  selectedAnswer: string | null;
  locked: boolean;
  submitting: boolean;
  finishDisabled: boolean;
  retrying: boolean;
  onSelectAnswer: (alternativeId: string) => void;
  onPrevious: () => void;
  onNext: () => void;
};

export default function QuestionCard({ question, questionIndex, totalQuestions, selectedAnswer, locked, submitting, finishDisabled, retrying, onSelectAnswer, onPrevious, onNext }: QuestionCardProps) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
    document.getElementById('quiz-navigation')?.scrollIntoView({ block: 'start' });
  }, []);
  const progress = ((questionIndex + 1) / totalQuestions) * 100;
  const isLast = questionIndex === totalQuestions - 1;
  const visual = question.source?.type === 'original' ? question.source.visual : undefined;
  const promptId = `question-${question.id}`;
  const captionId = `visual-${question.id}`;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="mb-6">
        <h1 id="quiz-position" ref={titleRef} tabIndex={-1} className="mb-2 text-base font-semibold text-[var(--text)]">Questão {questionIndex + 1} de {totalQuestions}</h1>
        <div role="progressbar" aria-label="Posição no simulado" aria-valuemin={1} aria-valuemax={totalQuestions} aria-valuenow={questionIndex + 1} className="h-1.5 overflow-hidden rounded-full bg-[var(--surface)]">
          <div className="h-full rounded-full bg-[var(--brand)]" style={{ width: `${progress}%` }} />
        </div>
      </div>
      <div className="mb-4 flex flex-wrap gap-2">
        <span className="inline-flex rounded-full border border-[var(--border-hover)] bg-[var(--surface-2)] px-3 py-1.5 text-xs font-medium text-[var(--text)]">{question.discipline}</span>
        <span className="inline-flex rounded-full border border-[var(--border-hover)] bg-[var(--surface-2)] px-3 py-1.5 text-xs text-[var(--text-2)]">{quizSourceLabel(question.source)}</span>
      </div>
      <div className="mb-5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 sm:p-6">
        <p id={promptId} className="whitespace-pre-wrap wrap-anywhere text-base leading-relaxed text-[var(--text)] sm:text-lg">{question.text}</p>
        {visual && <QuizVisual visual={visual} captionId={captionId} />}
        {question.source?.type === 'authentic' && (
          <p className="mt-3 text-xs wrap-anywhere text-[var(--text-3)]"><QuizCredit credit={question.source.credit} /></p>
        )}
      </div>
      <fieldset disabled={locked} className="mb-6 min-w-0 space-y-3" aria-describedby={visual ? `${promptId} ${captionId}` : promptId}>
        <legend className="sr-only">Escolha uma alternativa</legend>
        {question.alternatives.map((alternative) => {
          const selected = alternative.id === selectedAnswer;
          return <label key={alternative.id} className={`flex w-full cursor-pointer items-start gap-3 rounded-xl border p-4 text-left transition-colors focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[var(--brand-hover)] ${selected ? 'border-[var(--brand-hover)] bg-[var(--brand)]/10' : 'border-[var(--border)] hover:border-[var(--border-hover)]'} ${locked ? 'cursor-default' : ''}`}>
            <input type="radio" name={`answer-${question.id}`} value={alternative.id} checked={selected} onChange={() => onSelectAnswer(alternative.id)} className="sr-only" />
            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold ${selected ? 'bg-[var(--brand)] text-white' : 'bg-[var(--surface-2)] text-[var(--text-2)]'}`}>{alternative.id}</span>
            <span className="min-w-0 whitespace-pre-wrap wrap-anywhere pt-0.5 text-sm leading-relaxed text-[var(--text)]">{alternative.text}{selected && <span className="ml-2 text-(--brand-text)" aria-hidden="true">✓</span>}</span>
          </label>;
        })}
      </fieldset>
      <div className="flex flex-wrap gap-3">
        <button type="button" onClick={onPrevious} disabled={questionIndex === 0 || submitting} className="rounded-lg border border-[var(--border-hover)] px-6 py-3 font-medium text-[var(--text)] disabled:opacity-50">Anterior</button>
        <button type="button" onClick={onNext} disabled={submitting || (isLast && finishDisabled)} className="rounded-lg bg-[var(--brand)] px-6 py-3 font-medium text-white hover:bg-[var(--brand-hover)] disabled:opacity-50">
          {submitting ? 'Finalizando…' : isLast ? (retrying ? 'Tentar finalizar novamente' : 'Finalizar simulado') : 'Próxima questão'}
        </button>
      </div>
      {!selectedAnswer && !isLast && <p className="mt-3 text-xs text-[var(--text-3)]">Você pode voltar depois para responder esta questão.</p>}
    </div>
  );
}
