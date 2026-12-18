import { useMemo } from 'react';

// Security-print line-work: interleaved phase-shifted sine waves, like the background of a cheque.
export function GuillocheBand({ height = 120, lines = 14, className = '' }: { height?: number; lines?: number; className?: string }) {
  const paths = useMemo(() => {
    const W = 1200;
    const out: string[] = [];
    for (let i = 0; i < lines; i++) {
      const phase = (i / lines) * Math.PI * 2;
      const amp = height * 0.32;
      let d = '';
      for (let x = 0; x <= W; x += 8) {
        const t = (x / W) * Math.PI * 6;
        const y = height / 2 + amp * Math.sin(t + phase) * Math.cos(t * 0.5 - phase * 0.5);
        d += `${x === 0 ? 'M' : 'L'}${x},${y.toFixed(1)}`;
      }
      out.push(d);
    }
    return out;
  }, [height, lines]);
  return (
    <svg aria-hidden="true" className={className} viewBox={`0 0 1200 ${height}`} preserveAspectRatio="none" width="100%" height={height}>
      {paths.map((d, i) => (
        <path key={i} d={d} fill="none" stroke="var(--guilloche)" strokeWidth={0.7} vectorEffect="non-scaling-stroke" opacity={0.75} />
      ))}
    </svg>
  );
}

// A small rosette for the brand mark.
export function Rosette({ size = 36 }: { size?: number }) {
  const d = useMemo(() => {
    // hypotrochoid R=8, r=5, d=5: closes after 10π, eight lobes
    const R = 8, r = 5, dd = 5, k = 17 / (R - r + dd);
    let s = '';
    for (let a = 0; a <= Math.PI * 10 + 0.001; a += 0.03) {
      const x = 18 + k * ((R - r) * Math.cos(a) + dd * Math.cos(((R - r) / r) * a));
      const y = 18 + k * ((R - r) * Math.sin(a) - dd * Math.sin(((R - r) / r) * a));
      s += `${s ? 'L' : 'M'}${x.toFixed(2)},${y.toFixed(2)}`;
    }
    return s + 'Z';
  }, []);
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 36 36">
      <path d={d} fill="none" stroke="currentColor" strokeWidth={0.45} />
    </svg>
  );
}
