import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  formatEffortMinutes as formatSharedEffort,
  TASK_EFFORT_PRESETS,
  TASK_PRIORITIES,
  TASK_PRIORITY_ASTERISKS,
  TASK_PRIORITY_LABELS,
  TASK_TYPES,
  TASK_TYPE_LABELS,
} from "../../../shared/constants.js";
import {
  parseQuickCapture,
  upsertQuickCaptureToken,
  type QuickCaptureParentTaskCandidate,
} from "../../../shared/taskQuickCapture.js";
import {
  addDaysIso,
  formatRecurrenceSummary,
} from "../../../shared/taskRecurrence.js";
import type {
  CreateTaskRequest,
  TaskPriority,
  TaskProjectSummaryRecord,
  TaskType,
} from "../../../shared/types.js";
import { useModalFocusTrap } from "../../hooks/useModalFocusTrap.js";
import {
  formatEffortMinutes,
  formatTaskDateLabel,
} from "../../utils/taskDates.js";
import { Icon } from "../Icon.js";
import { TaskDatePopover } from "./TaskDatePopover.js";

export interface QuickCaptureLaunchPreset {
  /** undefined = default today, null = unscheduled (do:none), string = ISO date */
  doDate?: string | null;
  projectId?: number | null;
  parentTask?: {
    id: number;
    title: string;
    priority?: TaskPriority;
    projectId?: number | null;
  } | null;
  priority?: TaskPriority;
  taskType?: TaskType;
}

export interface QuickCaptureFabProps {
  open: boolean;
  initialPreset?: QuickCaptureLaunchPreset | null;
  localToday: string;
  projects: TaskProjectSummaryRecord[];
  parentTaskCandidates: readonly QuickCaptureParentTaskCandidate[];
  readOnly: boolean;
  onOpen: () => void;
  onClose: () => void;
  onSubmit: (
    rawText: string,
    overrides: Partial<CreateTaskRequest>,
  ) => Promise<void>;
}

const EFFORT_PRESETS = TASK_EFFORT_PRESETS.map((minutes) => {
  const label = formatSharedEffort(minutes);
  return { minutes, token: `~${label}`, label };
});

type PickerKind =
  | "date"
  | "project"
  | "parent"
  | "priority"
  | "type"
  | "effort"
  | null;

interface ListboxOption {
  key: string;
  label: string;
  sublabel?: string;
  emoji?: string;
  colorDot?: string;
  stars?: string;
  starClass?: string;
  isSelected?: boolean;
  onSelect: () => void;
  testId?: string;
}

interface AutocompleteOption {
  key: string;
  label: string;
  sublabel?: string;
  emoji?: string;
  colorDot?: string;
  stars?: string;
  starClass?: string;
  token: string;
}

interface ActiveAutocomplete {
  kind: "project" | "priority" | "type" | "effort" | "parent";
  matchStart: number;
  matchEnd: number;
  options: AutocompleteOption[];
}

function compareByUpdatedDesc(
  a: { updatedAt?: string },
  b: { updatedAt?: string },
): number {
  const au = a.updatedAt ?? "";
  const bu = b.updatedAt ?? "";
  if (au === bu) return 0;
  return bu.localeCompare(au);
}

function formatProjectToken(proj: TaskProjectSummaryRecord): string {
  const token = (proj.code || proj.name).trim();
  return /\s/.test(token) ? `@"${token}"` : `@${token}`;
}

function formatParentToken(title: string): string {
  const clean = title.trim();
  return clean.includes(" ") ? `sub:"${clean}"` : `sub:${clean}`;
}

function resolveInheritedPriorityForParent(
  parent: { priority?: TaskPriority; projectId?: number | null },
  projects: readonly TaskProjectSummaryRecord[],
): TaskPriority | null {
  if (parent.priority && parent.priority !== "none") {
    return parent.priority;
  }
  if (parent.projectId) {
    const proj = projects.find((p) => p.id === parent.projectId);
    if (proj?.defaultPriority && proj.defaultPriority !== "none") {
      return proj.defaultPriority;
    }
  }
  return null;
}

function formatEffortToken(minutes: number): string {
  if (minutes >= 60 && minutes % 60 === 0) return `~${minutes / 60}h`;
  return `~${minutes}m`;
}

function detectAutocompleteAtCaret(
  rawText: string,
  caret: number,
  activeProjects: readonly TaskProjectSummaryRecord[],
  parentTaskCandidates: readonly QuickCaptureParentTaskCandidate[],
): ActiveAutocomplete | null {
  const safeCaret = Math.max(0, Math.min(caret, rawText.length));
  const before = rawText.slice(0, safeCaret);

  // 1. sub:<query> (check before single-char triggers)
  const subMatch = /(?:^|(\s))sub:([^\s"]*|"[^"]*)$/i.exec(before);
  if (subMatch) {
    const leadingSpace = subMatch[1] ?? "";
    const matchStart = subMatch.index + leadingSpace.length;
    const rawQuery = (subMatch[2] ?? "").replace(/^"/, "").toLowerCase();
    const candidates = parentTaskCandidates
      .filter((t) => !rawQuery || t.title.toLowerCase().includes(rawQuery))
      .slice(0, 5);
    if (candidates.length === 0) return null;
    return {
      kind: "parent",
      matchStart,
      matchEnd: safeCaret,
      options: candidates.map((t) => ({
        key: `parent-${t.id}`,
        label: t.title,
        token: formatParentToken(t.title),
      })),
    };
  }

  // 2. @<query> -> Projects
  const projMatch = /(?:^|(\s))@([^\s@"]*|"[^"]*)$/.exec(before);
  if (projMatch) {
    const leadingSpace = projMatch[1] ?? "";
    const matchStart = projMatch.index + leadingSpace.length;
    const q = (projMatch[2] ?? "").replace(/^"/, "").toLowerCase();
    const candidates = activeProjects
      .filter(
        (p) =>
          !q ||
          p.name.toLowerCase().includes(q) ||
          (p.code && p.code.toLowerCase().includes(q)),
      )
      .slice(0, 5);
    if (candidates.length === 0) return null;
    return {
      kind: "project",
      matchStart,
      matchEnd: safeCaret,
      options: candidates.map((p) => ({
        key: `proj-${p.id}`,
        label: p.name,
        sublabel: p.code || undefined,
        emoji: p.emoji || undefined,
        colorDot: !p.emoji ? p.colorHex || "#10b981" : undefined,
        token: formatProjectToken(p),
      })),
    };
  }

  // 3. !<query> -> Priorities
  const prioMatch = /(?:^|(\s))!([a-z0-9]*)$/i.exec(before);
  if (prioMatch) {
    const leadingSpace = prioMatch[1] ?? "";
    const matchStart = prioMatch.index + leadingSpace.length;
    const q = (prioMatch[2] ?? "").toLowerCase();
    const candidates = TASK_PRIORITIES.filter(
      (p) =>
        !q ||
        p.startsWith(q) ||
        TASK_PRIORITY_LABELS[p].toLowerCase().startsWith(q),
    );
    if (candidates.length === 0) return null;
    return {
      kind: "priority",
      matchStart,
      matchEnd: safeCaret,
      options: candidates.map((p) => ({
        key: `prio-${p}`,
        label: TASK_PRIORITY_LABELS[p],
        stars: TASK_PRIORITY_ASTERISKS[p] || undefined,
        starClass: `is-prio-${p}`,
        token: p === "none" ? "!none" : `!${p}`,
      })),
    };
  }

  // 4. #<query> -> Task Types
  const typeMatch = /(?:^|(\s))#([a-z]*)$/i.exec(before);
  if (typeMatch) {
    const leadingSpace = typeMatch[1] ?? "";
    const matchStart = typeMatch.index + leadingSpace.length;
    const q = (typeMatch[2] ?? "").toLowerCase();
    const candidates = TASK_TYPES.filter(
      (t) =>
        !q ||
        t.startsWith(q) ||
        TASK_TYPE_LABELS[t].toLowerCase().startsWith(q),
    );
    if (candidates.length === 0) return null;
    return {
      kind: "type",
      matchStart,
      matchEnd: safeCaret,
      options: candidates.map((t) => ({
        key: `type-${t}`,
        label: TASK_TYPE_LABELS[t],
        sublabel: `#${t}`,
        token: `#${t}`,
      })),
    };
  }

  // 5. ~<query> -> Effort presets
  const effMatch = /(?:^|(\s))~([0-9a-z.]*)$/i.exec(before);
  if (effMatch) {
    const leadingSpace = effMatch[1] ?? "";
    const matchStart = effMatch.index + leadingSpace.length;
    const q = (effMatch[2] ?? "").toLowerCase();
    const candidates = EFFORT_PRESETS.filter(
      (e) =>
        !q ||
        e.label.toLowerCase().startsWith(q) ||
        e.token.slice(1).toLowerCase().startsWith(q) ||
        String(e.minutes).startsWith(q),
    );
    if (candidates.length === 0) return null;
    return {
      kind: "effort",
      matchStart,
      matchEnd: safeCaret,
      options: candidates.map((e) => ({
        key: `eff-${e.minutes}`,
        label: e.label,
        sublabel: e.token,
        token: e.token,
      })),
    };
  }

  return null;
}

export function QuickCaptureFab({
  open,
  initialPreset,
  localToday,
  projects,
  parentTaskCandidates,
  readOnly,
  onOpen,
  onClose,
  onSubmit,
}: QuickCaptureFabProps) {
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const dateChipRef = useRef<HTMLButtonElement | null>(null);
  const pendingCaretZeroRef = useRef(false);
  const prevOpenRef = useRef(false);

  const [rawText, setRawText] = useState("");
  const [caretPos, setCaretPos] = useState(0);
  const [activePicker, setActivePicker] = useState<PickerKind>(null);
  const [calendarAnchorEl, setCalendarAnchorEl] = useState<HTMLElement | null>(
    null,
  );
  const [acDismissed, setAcDismissed] = useState(false);
  const [acIndex, setAcIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const localTomorrow = useMemo(() => addDaysIso(localToday, 1), [localToday]);

  const activeProjects = useMemo(
    () =>
      projects
        .filter((p) => p.status !== "archived")
        .sort(compareByUpdatedDesc),
    [projects],
  );
  const sortedParentCandidates = useMemo(
    () => [...parentTaskCandidates].sort(compareByUpdatedDesc),
    [parentTaskCandidates],
  );
  const activeProjectsRef = useRef(activeProjects);
  activeProjectsRef.current = activeProjects;

  const parseOptions = useMemo(
    () => ({
      localToday,
      projects: activeProjects,
      parentTasks: sortedParentCandidates,
      defaultToToday: true,
    }),
    [localToday, activeProjects, sortedParentCandidates],
  );

  // Initialize text synchronously on closed -> open transition so background project refreshes never wipe user input
  useLayoutEffect(() => {
    if (!open) {
      prevOpenRef.current = false;
      pendingCaretZeroRef.current = false;
      setActivePicker(null);
      setCalendarAnchorEl(null);
      setAcDismissed(false);
      return;
    }

    if (prevOpenRef.current) {
      return;
    }
    prevOpenRef.current = true;

    const tokens: string[] = [];
    if (initialPreset) {
      let presetProjDefaultPrio: TaskPriority | null = null;
      if (initialPreset.projectId) {
        const proj = activeProjectsRef.current.find(
          (p) => p.id === initialPreset.projectId,
        );
        if (proj) {
          tokens.push(formatProjectToken(proj));
          if (proj.defaultPriority && proj.defaultPriority !== "none") {
            presetProjDefaultPrio = proj.defaultPriority;
          }
        }
      }
      if (initialPreset.parentTask) {
        tokens.push(formatParentToken(initialPreset.parentTask.title));
        const inheritedFromParent = resolveInheritedPriorityForParent(
          initialPreset.parentTask,
          activeProjectsRef.current,
        );
        if (inheritedFromParent) {
          presetProjDefaultPrio = inheritedFromParent;
        }
      }
      if (initialPreset.priority && initialPreset.priority !== "none") {
        tokens.push(`!${initialPreset.priority}`);
      } else if (presetProjDefaultPrio) {
        tokens.push(`!${presetProjDefaultPrio}`);
      }
      if (initialPreset.taskType && initialPreset.taskType !== "general") {
        tokens.push(`#${initialPreset.taskType}`);
      }
      if (initialPreset.doDate === null) {
        tokens.push("do:none");
      } else if (initialPreset.doDate === localTomorrow) {
        tokens.push("do:tom");
      } else if (
        initialPreset.doDate &&
        initialPreset.doDate !== localToday
      ) {
        tokens.push(`do:${initialPreset.doDate}`);
      }
    }

    const nextText = tokens.length > 0 ? ` ${tokens.join(" ")}` : "";
    setRawText(nextText);
    setCaretPos(0);
    pendingCaretZeroRef.current = tokens.length > 0;
    setActivePicker(null);
    setCalendarAnchorEl(null);
    setAcDismissed(false);
    setAcIndex(0);
    setError(null);
  }, [open, initialPreset, localToday, localTomorrow]);

  // Synchronously place caret at index 0 right after React commits the preset value
  useLayoutEffect(() => {
    if (!open || !pendingCaretZeroRef.current) return;
    const el = inputRef.current;
    if (!el || el.value !== rawText) return;
    el.focus();
    el.setSelectionRange(0, 0);
    setCaretPos(0);
    const raf = window.requestAnimationFrame(() => {
      if (pendingCaretZeroRef.current && inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(0, 0);
        setCaretPos(0);
        pendingCaretZeroRef.current = false;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, rawText]);

  const autocomplete = useMemo(() => {
    if (!open || acDismissed || activePicker !== null) return null;
    return detectAutocompleteAtCaret(
      rawText,
      caretPos,
      activeProjects,
      sortedParentCandidates,
    );
  }, [
    open,
    acDismissed,
    activePicker,
    rawText,
    caretPos,
    activeProjects,
    sortedParentCandidates,
  ]);

  useEffect(() => {
    setAcIndex(0);
  }, [autocomplete?.kind, autocomplete?.options.length]);

  useModalFocusTrap(open, sheetRef, {
    onEscape: () => {
      if (calendarAnchorEl) {
        setCalendarAnchorEl(null);
        inputRef.current?.focus();
      } else if (autocomplete) {
        setAcDismissed(true);
        inputRef.current?.focus();
      } else if (activePicker) {
        setActivePicker(null);
        inputRef.current?.focus();
      } else {
        onClose();
      }
    },
    initialFocusRef: inputRef,
  });

  // Single source of truth: parsed live straight from rawText
  const parsed = useMemo(
    () => parseQuickCapture(rawText, parseOptions),
    [rawText, parseOptions],
  );

  const effectiveProject = useMemo(
    () =>
      parsed.projectId !== null
        ? activeProjects.find((p) => p.id === parsed.projectId) ?? null
        : null,
    [parsed.projectId, activeProjects],
  );

  const recurLabel = parsed.recurrence
    ? formatRecurrenceSummary(
        parsed.recurrence.interval,
        parsed.recurrence.unit,
        parsed.recurrence.days,
      )
    : null;

  const updateToken = (
    kind:
      | "doDate"
      | "project"
      | "parentTask"
      | "priority"
      | "taskType"
      | "effort",
    replacement: string | null,
    selectedDefaultPriority?: TaskPriority | null,
  ) => {
    let next = upsertQuickCaptureToken(
      rawText,
      kind,
      replacement,
      parseOptions,
    );
    if (
      (kind === "project" || kind === "parentTask") &&
      selectedDefaultPriority &&
      selectedDefaultPriority !== "none" &&
      parsed.priority === null
    ) {
      next = upsertQuickCaptureToken(
        next,
        "priority",
        `!${selectedDefaultPriority}`,
        parseOptions,
      );
    }
    setRawText(next);
    setActivePicker(null);
    setError(null);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const pos = next.startsWith(" ") ? 0 : next.length;
        el.setSelectionRange(pos, pos);
        setCaretPos(pos);
      }
    });
  };

  const applyAutocompleteOption = (opt: AutocompleteOption) => {
    if (!autocomplete) return;
    const before = rawText.slice(0, autocomplete.matchStart);
    const after = rawText.slice(autocomplete.matchEnd);
    const trailing = after.length > 0 && !after.startsWith(" ") ? ` ${after}` : after;
    const inserted = `${opt.token}${trailing.length === 0 ? " " : ""}`;
    let next = `${before}${inserted}${trailing}`;
    let nextCaret = before.length + opt.token.length + (trailing.length === 0 ? 1 : 0);

    if (autocomplete.kind === "project" && parsed.priority === null) {
      const projId = opt.key.startsWith("proj-") ? Number(opt.key.slice(5)) : NaN;
      const proj = Number.isFinite(projId)
        ? activeProjects.find((p) => p.id === projId)
        : undefined;
      if (proj?.defaultPriority && proj.defaultPriority !== "none") {
        next = upsertQuickCaptureToken(
          next,
          "priority",
          `!${proj.defaultPriority}`,
          parseOptions,
        );
      }
    } else if (autocomplete.kind === "parent" && parsed.priority === null) {
      const parentId = opt.key.startsWith("parent-")
        ? Number(opt.key.slice(7))
        : NaN;
      const parent = Number.isFinite(parentId)
        ? sortedParentCandidates.find((t) => t.id === parentId)
        : undefined;
      const inherited = parent
        ? resolveInheritedPriorityForParent(parent, activeProjects)
        : null;
      if (inherited) {
        next = upsertQuickCaptureToken(
          next,
          "priority",
          `!${inherited}`,
          parseOptions,
        );
      }
    }

    setRawText(next);
    setAcDismissed(false);
    setError(null);
    window.requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        const safeCaret = Math.min(nextCaret, next.length);
        el.setSelectionRange(safeCaret, safeCaret);
        setCaretPos(safeCaret);
      }
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const cleanTitle = parsed.title.trim();
    if (!cleanTitle) {
      setError("Add a task title.");
      inputRef.current?.focus();
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      await onSubmit(rawText, {});
      setRawText("");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save task.");
    } finally {
      setSubmitting(false);
    }
  };

  // Dynamic chip labels reflecting live parsed rawText
  const dateChipLabel = parsed.doDateCleared
    ? "Unscheduled"
    : parsed.doDate
      ? formatTaskDateLabel(parsed.doDate, localToday) ?? "Today"
      : "Today";
  const projectChipLabel = effectiveProject
    ? `${effectiveProject.emoji ? `${effectiveProject.emoji} ` : ""}${effectiveProject.code || effectiveProject.name}`
    : "Project";
  const parentChipLabel = parsed.parentTaskTitle
    ? parsed.parentTaskTitle.length > 14
      ? `${parsed.parentTaskTitle.slice(0, 14)}…`
      : parsed.parentTaskTitle
    : "Parent";
  const priorityChipLabel =
    parsed.priority && parsed.priority !== "none"
      ? TASK_PRIORITY_ASTERISKS[parsed.priority]
      : "Priority";
  const typeChipLabel = parsed.taskType
    ? TASK_TYPE_LABELS[parsed.taskType]
    : "General";
  const effortChipLabel = parsed.effortMinutes
    ? `~${formatEffortMinutes(parsed.effortMinutes)}`
    : "Effort";

  const showPreviewRow =
    Boolean(parsed.dueDate) || Boolean(recurLabel) || parsed.doDateCleared;

  const toggleChipPicker = (kind: Exclude<PickerKind, null>) => {
    setAcDismissed(true);
    setActivePicker((prev) => (prev === kind ? null : kind));
  };

  // Unified upward listbox model: either inline typing autocomplete OR active chip menu
  const unifiedListbox = useMemo<{
    testId: string;
    dataKind: string;
    ariaLabel: string;
    options: ListboxOption[];
  } | null>(() => {
    if (autocomplete && autocomplete.options.length > 0) {
      return {
        testId: "quick-capture-autocomplete",
        dataKind: autocomplete.kind,
        ariaLabel: "Token suggestions",
        options: autocomplete.options.map((opt) => ({
          key: opt.key,
          label: opt.label,
          sublabel: opt.sublabel,
          emoji: opt.emoji,
          colorDot: opt.colorDot,
          stars: opt.stars,
          starClass: opt.starClass,
          onSelect: () => applyAutocompleteOption(opt),
        })),
      };
    }

    if (!activePicker) return null;

    if (activePicker === "date") {
      return {
        testId: "qc-picker-date",
        dataKind: "date",
        ariaLabel: "Select date",
        options: [
          {
            key: "date-today",
            label: "Today",
            isSelected: !parsed.doDateCleared && parsed.doDate === localToday,
            onSelect: () => updateToken("doDate", "do:today"),
            testId: "qc-date-today",
          },
          {
            key: "date-tom",
            label: "Tomorrow",
            isSelected: parsed.doDate === localTomorrow,
            onSelect: () => updateToken("doDate", "do:tom"),
            testId: "qc-date-tomorrow",
          },
          {
            key: "date-clear",
            label: "Unscheduled",
            isSelected: parsed.doDateCleared,
            onSelect: () => updateToken("doDate", "do:none"),
            testId: "qc-date-clear",
          },
          {
            key: "date-calendar",
            label: "Pick date…",
            onSelect: () => {
              setActivePicker(null);
              setCalendarAnchorEl(dateChipRef.current);
            },
            testId: "qc-date-calendar-open",
          },
        ],
      };
    }

    if (activePicker === "project") {
      return {
        testId: "qc-picker-project",
        dataKind: "project",
        ariaLabel: "Select project",
        options: [
          {
            key: "proj-none",
            label: "No Project",
            isSelected: parsed.projectId === null,
            onSelect: () => updateToken("project", null),
          },
          ...activeProjects.slice(0, 5).map((p) => ({
            key: `proj-${p.id}`,
            label: p.name,
            sublabel: p.code || undefined,
            emoji: p.emoji || undefined,
            colorDot: !p.emoji ? p.colorHex || "#10b981" : undefined,
            isSelected: parsed.projectId === p.id,
            onSelect: () =>
              updateToken(
                "project",
                formatProjectToken(p),
                p.defaultPriority,
              ),
          })),
        ],
      };
    }

    if (activePicker === "parent") {
      return {
        testId: "qc-picker-parent",
        dataKind: "parent",
        ariaLabel: "Select parent task",
        options: [
          {
            key: "parent-none",
            label: "None (top-level)",
            isSelected: parsed.parentTaskId === null,
            onSelect: () => updateToken("parentTask", null),
          },
          ...sortedParentCandidates.slice(0, 5).map((t) => ({
            key: `parent-${t.id}`,
            label: t.title,
            isSelected: parsed.parentTaskId === t.id,
            onSelect: () =>
              updateToken(
                "parentTask",
                formatParentToken(t.title),
                resolveInheritedPriorityForParent(t, activeProjects),
              ),
          })),
        ],
      };
    }

    if (activePicker === "priority") {
      return {
        testId: "qc-picker-priority",
        dataKind: "priority",
        ariaLabel: "Select priority",
        options: TASK_PRIORITIES.map((p) => ({
          key: `prio-${p}`,
          label: TASK_PRIORITY_LABELS[p],
          stars: TASK_PRIORITY_ASTERISKS[p] || undefined,
          starClass: `is-prio-${p}`,
          isSelected: (parsed.priority ?? "none") === p,
          onSelect: () => {
            const hasProjDefault = Boolean(
              effectiveProject?.defaultPriority &&
                effectiveProject.defaultPriority !== "none",
            );
            const selectedParent =
              parsed.parentTaskId !== null
                ? sortedParentCandidates.find((t) => t.id === parsed.parentTaskId)
                : undefined;
            const hasParentDefault = Boolean(
              selectedParent &&
                resolveInheritedPriorityForParent(selectedParent, activeProjects),
            );
            updateToken(
              "priority",
              p === "none"
                ? hasProjDefault || hasParentDefault
                  ? "!none"
                  : null
                : `!${p}`,
            );
          },
        })),
      };
    }

    if (activePicker === "type") {
      return {
        testId: "qc-picker-type",
        dataKind: "type",
        ariaLabel: "Select task type",
        options: TASK_TYPES.map((t) => ({
          key: `type-${t}`,
          label: TASK_TYPE_LABELS[t],
          sublabel: `#${t}`,
          isSelected: (parsed.taskType ?? "general") === t,
          onSelect: () =>
            updateToken("taskType", t === "general" ? null : `#${t}`),
        })),
      };
    }

    return {
      testId: "qc-picker-effort",
      dataKind: "effort",
      ariaLabel: "Select effort estimate",
      options: [
        {
          key: "eff-none",
          label: "None",
          isSelected: !parsed.effortMinutes,
          onSelect: () => updateToken("effort", null),
        },
        ...EFFORT_PRESETS.map((e) => ({
          key: `eff-${e.minutes}`,
          label: e.label,
          sublabel: e.token,
          isSelected: parsed.effortMinutes === e.minutes,
          onSelect: () => updateToken("effort", formatEffortToken(e.minutes)),
        })),
      ],
    };
  }, [
    autocomplete,
    activePicker,
    parsed,
    localToday,
    localTomorrow,
    activeProjects,
    sortedParentCandidates,
  ]);

  return (
    <>
      {open && (
        <div
          className="dc-qc-backdrop"
          role="presentation"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) {
              if (calendarAnchorEl) {
                setCalendarAnchorEl(null);
                return;
              }
              onClose();
            }
          }}
        >
          <div
            ref={sheetRef}
            className="dc-qc-popover"
            role="dialog"
            aria-modal="true"
            aria-label="Quick capture task"
            data-testid="quick-capture-popover"
            onMouseDown={(e) => {
              const target = e.target as HTMLElement | null;
              if (!target) return;
              if (
                activePicker &&
                !target.closest(".dc-qc-autocomplete") &&
                !target.closest(".dc-qc-chips-row")
              ) {
                setActivePicker(null);
              }
            }}
          >
            {unifiedListbox && (
              <div
                className="dc-qc-autocomplete"
                role="listbox"
                aria-label={unifiedListbox.ariaLabel}
                data-testid={unifiedListbox.testId}
                data-kind={unifiedListbox.dataKind}
              >
                {unifiedListbox.options.map((opt, idx) => {
                  const isHighlighted =
                    Boolean(autocomplete) && idx === acIndex;
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      role="option"
                      aria-selected={Boolean(opt.isSelected || isHighlighted)}
                      className={`dc-qc-autocomplete-item${isHighlighted ? " is-highlighted" : ""}${opt.isSelected ? " is-selected" : ""}`}
                      data-testid={opt.testId}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        opt.onSelect();
                      }}
                    >
                      {opt.emoji && (
                        <span className="dc-project-emoji" aria-hidden="true">
                          {opt.emoji}
                        </span>
                      )}
                      {opt.colorDot && (
                        <span
                          className="dc-task-color-dot"
                          style={{ background: opt.colorDot }}
                          aria-hidden="true"
                        />
                      )}
                      {opt.stars && (
                        <span
                          className={`dc-prio-stars ${opt.starClass ?? ""}`}
                          aria-hidden="true"
                        >
                          {opt.stars}
                        </span>
                      )}
                      {opt.sublabel && (
                        <span className="dc-mono dc-qc-ac-code">
                          {opt.sublabel}
                        </span>
                      )}
                      <span className="dc-qc-ac-label">{opt.label}</span>
                      {opt.isSelected && (
                        <Icon
                          name="check"
                          size={12}
                          className="dc-qc-ac-check"
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <form onSubmit={(e) => void handleSubmit(e)}>
              <div className="dc-qc-input-row">
                <input
                  ref={inputRef}
                  type="text"
                  className="dc-input dc-qc-input"
                  placeholder="Task title  @Project !high #study ~30m do:tom due:1/8 sub:"
                  aria-label="Quick capture task input"
                  value={rawText}
                  disabled={submitting}
                  onFocus={(e) => {
                    if (pendingCaretZeroRef.current) {
                      e.currentTarget.setSelectionRange(0, 0);
                      setCaretPos(0);
                    }
                  }}
                  onChange={(e) => {
                    pendingCaretZeroRef.current = false;
                    setRawText(e.target.value);
                    setCaretPos(e.target.selectionStart ?? e.target.value.length);
                    setActivePicker(null);
                    setAcDismissed(false);
                    if (error) setError(null);
                  }}
                  onClick={(e) => {
                    setCaretPos(e.currentTarget.selectionStart ?? rawText.length);
                    setAcDismissed(false);
                  }}
                  onKeyUp={(e) => {
                    if (
                      e.key === "ArrowLeft" ||
                      e.key === "ArrowRight" ||
                      e.key === "Home" ||
                      e.key === "End"
                    ) {
                      setCaretPos(
                        e.currentTarget.selectionStart ?? rawText.length,
                      );
                      setAcDismissed(false);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (autocomplete && autocomplete.options.length > 0) {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setAcIndex(
                          (i) => (i + 1) % autocomplete.options.length,
                        );
                        return;
                      }
                      if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setAcIndex(
                          (i) =>
                            (i - 1 + autocomplete.options.length) %
                            autocomplete.options.length,
                        );
                        return;
                      }
                      if (e.key === "Tab" || e.key === "Enter") {
                        e.preventDefault();
                        applyAutocompleteOption(
                          autocomplete.options[acIndex] ??
                            autocomplete.options[0]!,
                        );
                        return;
                      }
                    }
                  }}
                  data-testid="quick-capture-input"
                />
                <button
                  type="submit"
                  className="dc-btn dc-btn-primary dc-btn-sm"
                  disabled={readOnly || submitting || !parsed.title.trim()}
                  data-testid="quick-capture-submit"
                >
                  {submitting ? "Adding…" : "Add"}
                </button>
              </div>

              {showPreviewRow && (
                <div
                  className="dc-qc-preview-pills"
                  aria-label="Parsed task preview"
                  data-testid="quick-capture-preview-pills"
                >
                  {parsed.doDateCleared && (
                    <span
                      className="dc-task-meta-item dc-mono"
                      data-testid="qc-pill-unscheduled"
                    >
                      Unscheduled
                    </span>
                  )}
                  {parsed.dueDate && (
                    <span
                      className="dc-task-meta-item dc-mono is-due"
                      data-testid="qc-pill-due-date"
                    >
                      Due {formatTaskDateLabel(parsed.dueDate, localToday)}
                    </span>
                  )}
                  {recurLabel && (
                    <span
                      className="dc-task-meta-item"
                      data-testid="qc-pill-recurrence"
                    >
                      <Icon name="repeat" size={11} />
                      <span>{recurLabel}</span>
                    </span>
                  )}
                </div>
              )}

              <div
                className="dc-qc-chips-row"
                data-testid="quick-capture-chips"
              >
                <button
                  ref={dateChipRef}
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "date" || parsed.doDateCleared || (parsed.doDate && parsed.doDate !== localToday) ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("date")}
                  data-testid="qc-chip-date"
                >
                  <span className="dc-qc-chip-label">{dateChipLabel}</span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
                <button
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "project" || effectiveProject ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("project")}
                  title={effectiveProject ? (effectiveProject.code || effectiveProject.name) : "Project"}
                  data-testid="qc-chip-project"
                >
                  <span className="dc-qc-chip-label">{projectChipLabel}</span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
                <button
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "parent" || parsed.parentTaskId ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("parent")}
                  data-testid="qc-chip-parent"
                >
                  <span className="dc-qc-chip-label">{parentChipLabel}</span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
                <button
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "priority" || (parsed.priority && parsed.priority !== "none") ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("priority")}
                  data-testid="qc-chip-priority"
                >
                  <span
                    className={`dc-qc-chip-label${
                      parsed.priority && parsed.priority !== "none"
                        ? ` dc-prio-stars is-prio-${parsed.priority}`
                        : ""
                    }`}
                  >
                    {priorityChipLabel}
                  </span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
                <button
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "type" || (parsed.taskType && parsed.taskType !== "general") ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("type")}
                  data-testid="qc-chip-type"
                >
                  <span className="dc-qc-chip-label">{typeChipLabel}</span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
                <button
                  type="button"
                  className={`dc-chip dc-qc-chip${activePicker === "effort" || parsed.effortMinutes ? " is-active" : ""}`}
                  onClick={() => toggleChipPicker("effort")}
                  data-testid="qc-chip-effort"
                >
                  <span className="dc-qc-chip-label">{effortChipLabel}</span>
                  <span className="dc-qc-chip-caret" aria-hidden="true">▾</span>
                </button>
              </div>

              {readOnly && (
                <div className="dc-qc-readonly-note">
                  Demo mode is read-only — switch to Live to save tasks.
                </div>
              )}

              {error && (
                <div className="dc-qc-error" role="alert">
                  {error}
                </div>
              )}
            </form>
          </div>
        </div>
      )}

      <TaskDatePopover
        anchorEl={calendarAnchorEl}
        value={parsed.doDateCleared ? null : parsed.doDate}
        localToday={localToday}
        label="Do date"
        onSelect={(iso) => {
          if (iso === null) {
            updateToken("doDate", "do:none");
          } else if (iso === localToday) {
            updateToken("doDate", "do:today");
          } else if (iso === localTomorrow) {
            updateToken("doDate", "do:tom");
          } else {
            updateToken("doDate", `do:${iso}`);
          }
          setCalendarAnchorEl(null);
        }}
        onClose={() => setCalendarAnchorEl(null)}
      />

      <button
        type="button"
        className={`dc-tasks-fab${open ? " is-open" : ""}`}
        aria-label={open ? "Close quick capture" : "Quick capture task"}
        aria-expanded={open}
        onClick={() => (open ? onClose() : onOpen())}
        data-testid="tasks-quick-capture-fab"
      >
        <Icon name={open ? "x" : "plus"} size={22} />
      </button>
    </>
  );
}
