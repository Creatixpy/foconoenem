const attribution = 'CC BY 4.0 (creativecommons.org/licenses/by/4.0/)';
const regularBooklet = /^Inep · Enem (20\d{2}), ([12])º dia, caderno ([1-8])\b/;

export default function QuizCredit({ credit }: { credit: string }) {
  // Keep the snapshot printable. Only link to the exam, never to an answer
  // key or an address supplied by a catalog entry.
  if (!credit.endsWith(attribution)) return credit;

  const source = credit.slice(0, -attribution.length);
  const booklet = regularBooklet.exec(source);
  const exam = booklet && (booklet[2] === '1') === (Number(booklet[3]) <= 4)
    ? `https://download.inep.gov.br/enem/provas_e_gabaritos/${booklet[1]}_PV_impresso_D${booklet[2]}_CD${booklet[3]}.pdf`
    : null;

  return (
    <>
      {exam && booklet ? (
        <>
          <a
            href={exam}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2"
            aria-label={`${booklet[0]} — prova em PDF, abre em nova aba`}
          >
            {booklet[0]}
          </a>
          {source.slice(booklet[0].length)}
        </>
      ) : source}
      <a
        href="https://creativecommons.org/licenses/by/4.0/"
        target="_blank"
        rel="noopener noreferrer"
        className="underline underline-offset-2"
        aria-label={`${attribution} — abre em nova aba`}
      >
        {attribution}
      </a>
    </>
  );
}
