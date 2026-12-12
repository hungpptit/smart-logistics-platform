import React, { useEffect, useRef, useState } from 'react';
import { compact, int, niceMax } from './format';
import { VIZ } from './palette';

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

// ---------------------------------------------------------------------------
// Card
// ---------------------------------------------------------------------------

export const Card: React.FC<{
  title: string;
  subtitle?: string;
  icon?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}> = ({ title, subtitle, icon, action, className = '', children }) => (
  <section className={`bg-white rounded-xl border border-slate-200/80 shadow-[0_1px_2px_rgba(22,29,37,0.04)] flex flex-col ${className}`}>
    <header className="flex items-start justify-between gap-3 px-5 pt-4 pb-3 border-b border-slate-100">
      <div className="min-w-0">
        <h3 className="text-[13px] font-bold text-slate-900 flex items-center gap-2">
          {icon && <span className="text-slate-400 shrink-0">{icon}</span>}
          <span className="truncate">{title}</span>
        </h3>
        {subtitle && <p className="text-[11px] text-slate-500 mt-0.5">{subtitle}</p>}
      </div>
      {action}
    </header>
    <div className="p-5 flex-1 min-h-0">{children}</div>
  </section>
);

export const EmptyState: React.FC<{ text: string; className?: string }> = ({ text, className = '' }) => (
  <div className={`flex items-center justify-center text-center text-xs text-slate-400 py-8 ${className}`}>{text}</div>
);

export const Legend: React.FC<{ items: Array<{ label: string; color: string; dashed?: boolean }> }> = ({ items }) => (
  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-slate-600">
    {items.map(i => (
      <span key={i.label} className="inline-flex items-center gap-1.5">
        <svg width="14" height="8" aria-hidden>
          <line x1="1" y1="4" x2="13" y2="4" stroke={i.color} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={i.dashed ? '3 3' : undefined} />
        </svg>
        {i.label}
      </span>
    ))}
  </div>
);

// ---------------------------------------------------------------------------
// Sparkline (KPI tiles)
// ---------------------------------------------------------------------------

export const Sparkline: React.FC<{ values: number[]; color?: string; height?: number }> = ({
  values,
  color = VIZ.created,
  height = 28,
}) => {
  const [ref, width] = useWidth<HTMLDivElement>();
  const max = Math.max(...values, 1);
  const n = values.length;
  const pts = values.map((v, i) => [n > 1 ? (i / (n - 1)) * (width - 4) + 2 : width / 2, height - 3 - (v / max) * (height - 6)]);
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
  return (
    <div ref={ref} className="w-full" style={{ height }}>
      {width > 0 && n > 0 && (
        <svg width={width} height={height} aria-hidden>
          <path d={`${d}L${pts[n - 1][0]},${height}L${pts[0][0]},${height}Z`} fill={color} opacity={0.1} />
          <path d={d} fill="none" stroke={VIZ.muted} strokeWidth={1.5} strokeLinejoin="round" strokeLinecap="round" />
          {/* current period in the accent colour */}
          {n > 1 && (
            <path
              d={`M${pts[n - 2][0]},${pts[n - 2][1]}L${pts[n - 1][0]},${pts[n - 1][1]}`}
              stroke={color}
              strokeWidth={2}
              strokeLinecap="round"
            />
          )}
          <circle cx={pts[n - 1][0]} cy={pts[n - 1][1]} r={3} fill={color} stroke="#fff" strokeWidth={1.5} />
        </svg>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Multi-series line chart with crosshair tooltip
// ---------------------------------------------------------------------------

export interface LineSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

export const LineChart: React.FC<{
  labels: string[];
  series: LineSeries[];
  height?: number;
  formatValue?: (n: number) => string;
  extraTooltip?: (index: number) => React.ReactNode;
}> = ({ labels, series, height = 260, formatValue = int, extraTooltip }) => {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { top: 12, right: 16, bottom: 26, left: 44 };
  const innerW = Math.max(width - pad.left - pad.right, 10);
  const innerH = height - pad.top - pad.bottom;
  const n = labels.length;
  const max = niceMax(Math.max(0, ...series.flatMap(s => s.values)));
  const x = (i: number) => pad.left + (n > 1 ? (i / (n - 1)) * innerW : innerW / 2);
  const y = (v: number) => pad.top + innerH - (v / max) * innerH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => f * max);
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(innerW / 56))));

  const onMove = (e: React.MouseEvent<SVGRectElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const rel = (e.clientX - rect.left) / rect.width;
    setHover(Math.min(n - 1, Math.max(0, Math.round(rel * (n - 1)))));
  };

  return (
    <div ref={ref} className="relative w-full" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label="Biểu đồ xu hướng">
          {ticks.map(t => (
            <g key={t}>
              <line x1={pad.left} x2={width - pad.right} y1={y(t)} y2={y(t)} stroke={VIZ.grid} strokeWidth={1} />
              <text x={pad.left - 8} y={y(t)} dy="0.32em" textAnchor="end" fontSize={10} fill={VIZ.axis}>
                {compact(t)}
              </text>
            </g>
          ))}
          {labels.map((l, i) =>
            i % labelEvery === 0 || i === n - 1 ? (
              <text key={i} x={x(i)} y={height - 8} textAnchor="middle" fontSize={10} fill={VIZ.axis}>
                {l}
              </text>
            ) : null
          )}
          {series.map(s => {
            const d = s.values.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
            return (
              <g key={s.key}>
                {s.key === series[0].key && (
                  <path d={`${d}L${x(n - 1)},${y(0)}L${x(0)},${y(0)}Z`} fill={s.color} opacity={0.08} />
                )}
                <path d={d} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {n === 1 && <circle cx={x(0)} cy={y(s.values[0])} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />}
              </g>
            );
          })}
          {hover !== null && (
            <g pointerEvents="none">
              <line x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + innerH} stroke={VIZ.axis} strokeWidth={1} opacity={0.4} />
              {series.map(s => (
                <circle key={s.key} cx={x(hover)} cy={y(s.values[hover])} r={4.5} fill={s.color} stroke="#fff" strokeWidth={2} />
              ))}
            </g>
          )}
          <rect
            x={pad.left}
            y={pad.top}
            width={innerW}
            height={innerH}
            fill="transparent"
            onMouseMove={onMove}
            onMouseLeave={() => setHover(null)}
          />
        </svg>
      )}
      {hover !== null && width > 0 && (
        <div
          className="absolute z-10 pointer-events-none bg-slate-900 text-white rounded-lg shadow-xl px-3 py-2 text-[11px] min-w-[150px]"
          style={{
            left: Math.min(Math.max(x(hover) + 12, 0), width - 170),
            top: pad.top,
          }}
        >
          <div className="font-semibold text-slate-300 mb-1">{labels[hover]}</div>
          {series.map(s => (
            <div key={s.key} className="flex items-center justify-between gap-4">
              <span className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full" style={{ background: s.color }} />
                {s.label}
              </span>
              <span className="font-semibold tabular-nums">{formatValue(s.values[hover])}</span>
            </div>
          ))}
          {extraTooltip?.(hover)}
        </div>
      )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Horizontal bars (ranked lists)
// ---------------------------------------------------------------------------

export const BarList: React.FC<{
  rows: Array<{ label: string; value: number; hint?: string; color?: string }>;
  formatValue?: (n: number) => string;
  color?: string;
}> = ({ rows, formatValue = int, color = VIZ.created }) => {
  const max = Math.max(...rows.map(r => r.value), 1);
  return (
    <ul className="space-y-3">
      {rows.map(r => (
        <li key={r.label} className="group" title={r.hint ? `${r.label} — ${r.hint}` : r.label}>
          <div className="flex items-baseline justify-between gap-3 text-xs mb-1">
            <span className="text-slate-700 truncate">{r.label}</span>
            <span className="font-semibold text-slate-900 tabular-nums shrink-0">{formatValue(r.value)}</span>
          </div>
          <div className="h-2 w-full rounded-sm bg-slate-100 overflow-hidden">
            <div
              className="h-full rounded-r transition-[width] duration-500 group-hover:brightness-110"
              style={{ width: `${(r.value / max) * 100}%`, background: r.color || color }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
};

// ---------------------------------------------------------------------------
// Segmented bar (composition of a whole)
// ---------------------------------------------------------------------------

export const SegmentBar: React.FC<{
  segments: Array<{ label: string; value: number; color: string }>;
  height?: number;
}> = ({ segments, height = 10 }) => {
  const total = segments.reduce((a, s) => a + s.value, 0);
  if (total === 0) return <div className="w-full rounded bg-slate-100" style={{ height }} />;
  return (
    <div className="flex w-full gap-[2px]" style={{ height }}>
      {segments
        .filter(s => s.value > 0)
        .map((s, i, arr) => (
          <div
            key={s.label}
            title={`${s.label}: ${int(s.value)} (${Math.round((s.value / total) * 100)}%)`}
            className={`h-full ${i === 0 ? 'rounded-l' : ''} ${i === arr.length - 1 ? 'rounded-r' : ''}`}
            style={{ width: `${(s.value / total) * 100}%`, background: s.color }}
          />
        ))}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Heatmap (weekday × hour)
// ---------------------------------------------------------------------------

const WEEKDAYS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

export const Heatmap: React.FC<{ matrix: number[][] }> = ({ matrix }) => {
  const max = Math.max(...matrix.flat(), 0);
  const [hover, setHover] = useState<{ d: number; h: number } | null>(null);
  const colorFor = (v: number) => {
    if (v === 0 || max === 0) return '#f4f6f9';
    const idx = Math.min(VIZ.seq.length - 1, 1 + Math.floor((v / max) * (VIZ.seq.length - 2)));
    return VIZ.seq[idx];
  };
  return (
    <div className="relative">
      <div className="grid gap-[2px]" style={{ gridTemplateColumns: '24px repeat(24, minmax(0, 1fr))' }}>
        <div />
        {Array.from({ length: 24 }, (_, h) => (
          <div key={h} className="text-[9px] text-slate-400 text-center tabular-nums">
            {h % 3 === 0 ? h : ''}
          </div>
        ))}
        {matrix.map((row, d) => (
          <React.Fragment key={d}>
            <div className="text-[10px] text-slate-500 font-medium flex items-center">{WEEKDAYS[d]}</div>
            {row.map((v, h) => (
              <div
                key={h}
                onMouseEnter={() => setHover({ d, h })}
                onMouseLeave={() => setHover(null)}
                className="aspect-square rounded-[3px] cursor-default ring-offset-1 hover:ring-2 hover:ring-slate-800"
                style={{ background: colorFor(v) }}
              />
            ))}
          </React.Fragment>
        ))}
      </div>
      <div className="flex items-center justify-between mt-3 text-[10px] text-slate-500">
        <span className="h-4">
          {hover
            ? `${WEEKDAYS[hover.d]}, ${hover.h}:00–${hover.h + 1}:00 · ${int(matrix[hover.d][hover.h])} đơn`
            : 'Rê chuột vào ô để xem số đơn'}
        </span>
        <span className="flex items-center gap-1">
          Ít
          {VIZ.seq.slice(1).map(c => (
            <span key={c} className="w-3 h-3 rounded-[2px]" style={{ background: c }} />
          ))}
          Nhiều
        </span>
      </div>
    </div>
  );
};
