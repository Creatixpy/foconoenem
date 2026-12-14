import type { QuizVisual as Visual } from '@/lib/contracts/quiz';

// Numeric labels remain available in the same table for speech, high
// contrast and print. Bars share a zero baseline and one linear scale.
export default function QuizVisual({ visual, captionId }: { visual: Visual, captionId?: string }) {
  const { kind, columns, rows, caption } = visual;
  const maximum = kind === 'bars' ? Math.max(...rows.map((row) => Number(row[1]))) : 0;
  const padding = 'px-1 py-1.5 sm:p-2';
  return (
    <div className="mt-4 overflow-x-auto max-[360px]:-mx-2">
      <table className="w-full wrap-break-word text-sm tabular-nums text-[var(--text)]">
        <caption id={captionId} className="mb-2 text-left font-semibold">{caption}</caption>
        <thead className="bg-[var(--surface-2)] text-left">
          <tr>
            {columns.map((title, i) => (
              <th key={title} scope="col" className={`${padding} font-semibold ${maximum && !i ? 'w-2/5' : ''}`}>{title}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, ...values]) => (
            <tr key={name} className="border-b border-[var(--border-hover)]">
              <th scope="row" className={`${padding} text-left font-medium`}>{name}</th>
              {values.map((value, i) => (
                <td key={columns[i + 1]} className={padding}>
                  {value}
                  {maximum > 0 && (
                    <span aria-hidden="true" className="mt-1 block h-2 rounded-sm bg-[var(--surface-2)]">
                      <span className="block h-full rounded-sm bg-(--brand-text)" style={{ width: `${100 * Number(value) / maximum}%` }} />
                    </span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
