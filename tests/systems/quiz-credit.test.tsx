import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import QuizCredit from '@/app/components/features/quiz/QuizCredit';

const license = 'CC BY 4.0 (creativecommons.org/licenses/by/4.0/)';

describe('atribuição no simulado e na revisão', () => {
  it('preserva o crédito e oferece somente a prova e a licença', () => {
    const credit = `Inep · Enem 2030, 2º dia, caderno 5 amarelo, questão fictícia. · ${license}`;
    const markup = renderToStaticMarkup(<QuizCredit credit={credit} />);
    expect(markup.replace(/<[^>]+>/g, '')).toBe(credit);
    expect(markup.match(/href="[^"]+"/g)).toEqual([
      'href="https://download.inep.gov.br/enem/provas_e_gabaritos/2030_PV_impresso_D2_CD5.pdf"',
      'href="https://creativecommons.org/licenses/by/4.0/"',
    ]);
    expect(markup.match(/rel="noopener noreferrer"/g)).toHaveLength(2);
    expect(markup.match(/abre em nova aba/g)).toHaveLength(2);
  });

  it('mantém créditos anteriores como texto e não interpreta URLs ou marcações', () => {
    const credit = 'Crédito anterior · exemplo.test';
    expect(renderToStaticMarkup(<QuizCredit credit={credit} />)).toBe(credit);
    const markup = renderToStaticMarkup(
      <QuizCredit credit={`Inep · Enem 2030, 1º dia, caderno 7 <a href="https://example.test"> · ${license}`} />
    );
    expect(markup).toContain('&lt;a');
    expect(markup.match(/<a href="[^"]+"/g)).toEqual(['<a href="https://creativecommons.org/licenses/by/4.0/"']);
  });
});
