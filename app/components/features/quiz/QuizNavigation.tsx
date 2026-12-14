import { useRef } from 'react';
import type { PublicQuestion } from '@/lib/contracts/quiz';

type Props = {
  questions: PublicQuestion[];
  current: number;
  answers: Record<string, string>;
  disabled: boolean;
  onJump: (index: number) => void;
};

export default function QuizNavigation({ questions, current, answers, disabled, onJump }: Props) {
  const panel = useRef<HTMLDetailsElement>(null);
  const answered = questions.filter(({ id }) => answers[id]).length;
  const nextBlank = questions.findIndex(({ id }, i) => i > current && !answers[id]);
  const blank = nextBlank >= 0 ? nextBlank : questions.findIndex(({ id }, i) => i !== current && !answers[id]);

  function jump(index: number) {
    if (panel.current) panel.current.open = false;
    onJump(index);
  }

  return (
    <nav id="quiz-navigation" aria-label="Navegação do simulado" className="scroll-mt-20 text-sm text-[var(--text-2)]">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <p aria-live="polite">{answered} de {questions.length} questões respondidas</p>
        {blank >= 0 && (
          <button type="button" disabled={disabled} onClick={() => jump(blank)}
            className="min-h-11 font-medium text-(--brand-text) hover:underline">
            Próxima em branco
          </button>
        )}
      </div>
      <details ref={panel}>
        <summary className="w-fit cursor-pointer py-3 font-medium text-[var(--text)]">Ir para uma questão</summary>
        <div className="grid grid-cols-5 gap-2 sm:grid-cols-10">
          {questions.map(({ id, discipline }, index) => (
            <button
              type="button" key={id} disabled={disabled}
              aria-current={current === index ? 'step' : undefined}
              aria-label={`Questão ${index + 1}, ${discipline}, ${answers[id] ? 'respondida' : 'em branco'}`}
              onClick={() => jump(index)}
              className={`min-h-11 rounded-lg border text-sm font-medium hover:border-[var(--brand-hover)] ${
                current === index ? 'border-[var(--brand-hover)] text-(--brand-text)' : 'border-[var(--border-hover)]'
              } ${answers[id] ? 'bg-[var(--surface-2)] text-[var(--text)]' : ''}`}
            >
              {index + 1}{answers[id] ? ' ✓' : ''}
            </button>
          ))}
        </div>
      </details>
    </nav>
  );
}
