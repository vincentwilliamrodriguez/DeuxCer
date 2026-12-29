import { LOW_CORRELATION_SAMPLE_THRESHOLD } from "../../shared/constants.js";
import type {
  CorrelationCell,
  CorrelationMatrix,
  ScaleStatRecord,
} from "../../shared/types.js";

export interface ScaleCorrelationsProps {
  scaleStats: ScaleStatRecord[];
  correlationMatrix: CorrelationMatrix | null;
}

function shortHeader(label: string): string {
  const known: Record<string, string> = {
    Meaningfulness: "Meaning %",
    "External Treatment": "Ext. Treat.",
    "Internal Initiative": "Int. Init.",
    Productivity: "Productiv.",
    Butterflies: "Butterflies",
  };
  if (known[label]) return known[label];
  if (label.length <= 12) return label;
  return `${label.slice(0, 10)}…`;
}

function cellBg(r: number | null, isDiag: boolean): string {
  if (isDiag || r === null) return "var(--dc-bg-raised)";
  const mag = Math.min(1, Math.abs(r));
  const alpha = (0.08 + mag * 0.34).toFixed(2);
  if (r >= 0) return `rgba(16, 185, 129, ${alpha})`;
  return `rgba(224, 82, 82, ${alpha})`;
}

function renderSparkline(scale: ScaleStatRecord) {
  const pts = scale.sparkline;
  if (pts.length < 2) {
    return (
      <div
        style={{
          height: 24,
          display: "flex",
          alignItems: "center",
          fontSize: 10,
          color: "var(--dc-text-muted)",
        }}
      >
        {pts.length === 1 ? "Single reading" : "No readings"}
      </div>
    );
  }
  const w = 104;
  const h = 24;
  const d = pts
    .map((p, i) => {
      const x = (i / (pts.length - 1)) * w;
      const pct = Math.max(0, Math.min(100, p.normalizedPct));
      const y = h - 2 - (pct / 100) * (h - 4);
      return `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width="100%"
      height={h}
      aria-hidden="true"
      style={{ display: "block" }}
    >
      <path
        d={d}
        fill="none"
        stroke="var(--dc-accent)"
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ScaleCorrelations({
  scaleStats,
  correlationMatrix,
}: ScaleCorrelationsProps) {
  const vars = correlationMatrix?.variables ?? [];
  const cellLookup = new Map<string, CorrelationCell>();
  for (const c of correlationMatrix?.cells ?? []) {
    cellLookup.set(`${c.rowKey}::${c.colKey}`, c);
  }

  return (
    <section className="dc-card" data-testid="scale-correlations-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Scale Sparklines &amp; Correlations</h2>
          <p className="dc-card-subtitle">
            <span title="Pearson correlation (-1 = opposite, 0 = none, +1 = move together)">
              Pearson r
            </span>{" "}
            across daily pairs · Dashed amber marks fewer than {LOW_CORRELATION_SAMPLE_THRESHOLD} shared days
          </p>
        </div>
      </div>

      {scaleStats.length > 0 && (
        <div className="dc-spark-strip">
          {scaleStats.map((s) => (
            <div key={s.id} className="dc-spark-card">
              <div className="dc-spark-head">
                <span className="dc-spark-name" title={s.name}>
                  {s.name}
                </span>
                <span className="dc-spark-val">
                  {s.avgValue !== null
                    ? `${s.avgValue.toFixed(1)}/${s.defaultMax}`
                    : "—"}
                </span>
              </div>
              {renderSparkline(s)}
              <div className="dc-spark-meta">
                n={s.count}
                {s.unit ? ` · ${s.unit}` : ""}
              </div>
            </div>
          ))}
        </div>
      )}

      {vars.length < 2 ? (
        <div className="dc-empty-compact">
          Not enough numeric series to compute a correlation matrix.
        </div>
      ) : (
        <div className="dc-corr-scroll">
          <table className="dc-corr-table" data-testid="correlation-matrix">
            <thead>
              <tr>
                <th aria-label="Variable" />
                {vars.map((v) => (
                  <th key={v.key} title={v.label}>
                    {shortHeader(v.label)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {vars.map((rowVar) => (
                <tr key={rowVar.key}>
                  <th className="is-row-head" title={rowVar.label}>
                    {shortHeader(rowVar.label)}
                  </th>
                  {vars.map((colVar) => {
                    const isDiag = rowVar.key === colVar.key;
                    const cell = cellLookup.get(`${rowVar.key}::${colVar.key}`);
                    const r = isDiag ? 1 : (cell?.r ?? null);
                    const n = cell?.n ?? 0;
                    const lowN =
                      !isDiag &&
                      (cell?.lowConfidence ??
                        n < LOW_CORRELATION_SAMPLE_THRESHOLD);
                    const title = isDiag
                      ? `${rowVar.label} (diagonal)`
                      : `${rowVar.label} × ${colVar.label}: r=${r !== null ? r.toFixed(3) : "n/a"}, n=${n}${lowN ? " (low confidence)" : ""}`;

                    return (
                      <td
                        key={colVar.key}
                        className={`dc-corr-cell ${isDiag ? "is-diag" : ""} ${lowN ? "is-low-n" : ""}`}
                        style={{
                          backgroundColor: cellBg(r, isDiag),
                          color: isDiag
                            ? "var(--dc-text-muted)"
                            : "var(--dc-text-primary)",
                        }}
                        title={title}
                      >
                        {isDiag ? (
                          <span className="dc-corr-r">1.00</span>
                        ) : r !== null ? (
                          <>
                            <span className="dc-corr-r">
                              {r >= 0 ? "+" : ""}
                              {r.toFixed(2)}
                              {lowN ? "*" : ""}
                            </span>
                            <span className="dc-corr-n">n={n}</span>
                          </>
                        ) : (
                          <>
                            <span className="dc-corr-r">—</span>
                            <span className="dc-corr-n">n={n}</span>
                          </>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
