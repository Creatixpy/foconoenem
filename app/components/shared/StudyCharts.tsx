'use client';

import { useState } from 'react';
import {
  Bar, BarChart, CartesianGrid, PolarAngleAxis, PolarGrid, PolarRadiusAxis,
  Radar, RadarChart, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';

const tooltipStyle = {
  backgroundColor: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: '8px',
  fontSize: '13px',
  color: 'var(--text)',
};
const tick = { fill: 'var(--text-3)', fontSize: 11 };

export function CompetencyRadar({ data, average = false }: {
  data: { subject: string; value: number }[];
  average?: boolean;
}) {
  const [compact, setCompact] = useState(true);
  return (
    <>
      <ol className="sr-only">
        {data.map(({ subject, value }) => <li key={subject}>{subject}: {value} de 200</li>)}
      </ol>
      <ResponsiveContainer onResize={(width) => setCompact(width < 480)}>
        <RadarChart
          data={data} outerRadius={average ? '70%' : '75%'}
          title={average ? 'Média por competência' : 'Nota por competência'}
        >
          <PolarGrid stroke="var(--border)" />
          <PolarAngleAxis
            dataKey="subject"
            tick={tick}
            tickFormatter={compact ? (_, index) => `C${index + 1}` : undefined}
          />
          <PolarRadiusAxis
            angle={90} domain={[0, 200]} tickCount={5} axisLine={!average}
            tick={average ? false : { ...tick, fontSize: 10 }}
          />
          <Radar
            name={average ? 'Média' : 'Nota'} dataKey="value"
            stroke="var(--brand)" fill="var(--brand)" fillOpacity={average ? 0.15 : 0.2} strokeWidth={2}
          />
          <Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${value}/200`, average ? 'Média' : 'Nota']} />
        </RadarChart>
      </ResponsiveContainer>
    </>
  );
}

export function DisciplineBars({ data }: { data: { name: string; taxa: number }[] }) {
  return (
    <BarChart responsive width="100%" height="100%" data={data} barCategoryGap="30%" title="Taxa de acerto por disciplina">
      <CartesianGrid strokeDasharray="3 3" stroke="var(--border)" vertical={false} />
      <XAxis dataKey="name" tick={tick} axisLine={{ stroke: 'var(--border)' }} tickLine={false} />
      <YAxis domain={[0, 100]} tick={tick} axisLine={false} tickLine={false} width={35} />
      <Tooltip contentStyle={tooltipStyle} formatter={(value) => [`${value}%`, 'Acerto']} />
      <Bar dataKey="taxa" fill="var(--brand)" radius={[6, 6, 0, 0]} />
    </BarChart>
  );
}
