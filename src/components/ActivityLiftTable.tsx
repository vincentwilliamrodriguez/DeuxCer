import { useMemo, useState } from "react";
import type { ActivityStatRecord } from "../../shared/types.js";
import { DropdownSelect, type DropdownOption } from "./DropdownSelect.js";
import { Icon } from "./Icon.js";

type SortColumn = "name" | "count" | "avgMoodWith" | "moodLift" | "avgMeaningfulnessWith";
type SortDir = "asc" | "desc";

const MIN_SAMPLE_OPTIONS: DropdownOption[] = [
  { value: "1", label: "Min n: 1" },
  { value: "3", label: "Min n: 3" },
  { value: "5", label: "Min n: 5" },
  { value: "10", label: "Min n: 10" },
];

export interface ActivityLiftTableProps {
  activities: ActivityStatRecord[];
  minSample: number;
  selectedActivityIds: number[];
  onMinSampleChange: (nextMin: number) => void;
  onToggleActivity: (id: number) => void;
}

function liftClass(val: number | null): string {
  if (val === null || Math.abs(val) < 0.005) return "is-flat";
  return val > 0 ? "is-pos" : "is-neg";
}

function formatLift(val: number | null): string {
  if (val === null) return "—";
  const sign = val > 0 ? "+" : "";
  return `${sign}${val.toFixed(2)}`;
}

export function ActivityLiftTable({
  activities,
  minSample,
  selectedActivityIds,
  onMinSampleChange,
  onToggleActivity,
}: ActivityLiftTableProps) {
  const [search, setSearch] = useState("");
  const [sortCol, setSortCol] = useState<SortColumn>("moodLift");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  function handleSort(col: SortColumn) {
    if (sortCol === col) {
      setSortDir((prev) => (prev === "asc" ? "desc" : "asc"));
    } else {
      setSortCol(col);
      setSortDir(col === "name" ? "asc" : "desc");
    }
  }

  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = activities.filter((act) => {
      if (act.count < minSample) return false;
      if (q && !act.name.toLowerCase().includes(q)) return false;
      return true;
    });

    filtered.sort((a, b) => {
      if (sortCol === "name") {
        const cmp = a.name.localeCompare(b.name);
        return sortDir === "asc" ? cmp : -cmp;
      }
      const va = a[sortCol] ?? Number.NEGATIVE_INFINITY;
      const vb = b[sortCol] ?? Number.NEGATIVE_INFINITY;
      if (va === vb) return a.name.localeCompare(b.name);
      return sortDir === "asc" ? va - vb : vb - va;
    });
    return filtered;
  }, [activities, minSample, search, sortCol, sortDir]);

  const sortIndicator = (col: SortColumn) => {
    if (sortCol !== col) return null;
    return (
      <Icon
        name={sortDir === "asc" ? "arrowUp" : "arrowDown"}
        size={11}
      />
    );
  };

  return (
    <section className="dc-card" data-testid="activity-lift-card">
      <div className="dc-card-header">
        <div className="dc-card-title-group">
          <h2 className="dc-card-title">Activity Analytics &amp; Mood Lift</h2>
          <p className="dc-card-subtitle">
            Lift = avg mood with activity minus without · Click row to filter
          </p>
        </div>

        <div className="dc-lift-toolbar">
          <DropdownSelect
            ariaLabel="Minimum activity sample size"
            value={String(minSample)}
            onChange={(next) => onMinSampleChange(Number(next))}
            options={MIN_SAMPLE_OPTIONS}
            compact
            testId="activity-min-sample"
          />
          <div className="dc-search-box" style={{ width: 170 }}>
            <Icon name="search" size={13} className="dc-search-icon" />
            <input
              type="text"
              className="dc-search-input"
              style={{ height: 28, fontSize: 12 }}
              placeholder="Search activity..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              aria-label="Search activities"
              data-testid="activity-search"
            />
            {search && (
              <button
                type="button"
                className="dc-search-clear"
                onClick={() => setSearch("")}
                aria-label="Clear activity search"
              >
                <Icon name="x" size={12} />
              </button>
            )}
          </div>
        </div>
      </div>

      {rows.length === 0 ? (
        <div className="dc-empty-compact">
          No activities meet the current search and minimum sample threshold.
        </div>
      ) : (
        <div className="dc-table-scroll dc-activity-table-scroll">
          <table className="dc-table" data-testid="activity-lift-table">
            <thead>
              <tr>
                <th
                  aria-sort={
                    sortCol === "name"
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`dc-sort-btn ${sortCol === "name" ? "is-active" : ""}`}
                    onClick={() => handleSort("name")}
                  >
                    Activity {sortIndicator("name")}
                  </button>
                </th>
                <th
                  className="is-num"
                  aria-sort={
                    sortCol === "count"
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`dc-sort-btn ${sortCol === "count" ? "is-active" : ""}`}
                    onClick={() => handleSort("count")}
                  >
                    Entries {sortIndicator("count")}
                  </button>
                </th>
                <th
                  className="is-num"
                  aria-sort={
                    sortCol === "avgMoodWith"
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`dc-sort-btn ${sortCol === "avgMoodWith" ? "is-active" : ""}`}
                    onClick={() => handleSort("avgMoodWith")}
                  >
                    Avg Mood {sortIndicator("avgMoodWith")}
                  </button>
                </th>
                <th
                  className="is-num"
                  aria-sort={
                    sortCol === "moodLift"
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`dc-sort-btn ${sortCol === "moodLift" ? "is-active" : ""}`}
                    onClick={() => handleSort("moodLift")}
                  >
                    Lift {sortIndicator("moodLift")}
                  </button>
                </th>
                <th
                  className="is-num"
                  aria-sort={
                    sortCol === "avgMeaningfulnessWith"
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className={`dc-sort-btn ${sortCol === "avgMeaningfulnessWith" ? "is-active" : ""}`}
                    onClick={() => handleSort("avgMeaningfulnessWith")}
                  >
                    Meaning % {sortIndicator("avgMeaningfulnessWith")}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((act) => {
                const isSelected = selectedActivityIds.includes(act.id);
                return (
                  <tr
                    key={act.id}
                    className={`is-clickable ${isSelected ? "is-active" : ""}`}
                    onClick={() => onToggleActivity(act.id)}
                    data-testid={`activity-row-${act.id}`}
                  >
                    <td>
                      <button
                        type="button"
                        aria-pressed={isSelected}
                        onClick={(e) => {
                          e.stopPropagation();
                          onToggleActivity(act.id);
                        }}
                        style={{
                          all: "unset",
                          cursor: "pointer",
                          display: "inline-flex",
                          alignItems: "center",
                          gap: 6,
                          width: "100%",
                        }}
                      >
                        <span className="dc-activity-name">
                          <span>{act.name}</span>
                          {act.moodOffset !== 0 && (
                            <span
                              className="dc-badge dc-mono"
                              style={{ fontSize: 11, padding: "0 5px" }}
                              title="Configured mood offset"
                            >
                              {act.moodOffset > 0 ? "+" : ""}
                              {act.moodOffset.toFixed(1)}
                            </span>
                          )}
                        </span>
                      </button>
                    </td>
                    <td className="is-num">{act.count}</td>
                    <td className="is-num">
                      {act.avgMoodWith !== null
                        ? act.avgMoodWith.toFixed(2)
                        : "—"}
                    </td>
                    <td className="is-num">
                      <span className={`dc-lift-pill ${liftClass(act.moodLift)}`}>
                        {formatLift(act.moodLift)}
                      </span>
                    </td>
                    <td className="is-num">
                      {act.avgMeaningfulnessWith !== null
                        ? `${act.avgMeaningfulnessWith.toFixed(1)}%`
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
