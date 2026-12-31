import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon.js";

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  dotColor?: string;
  emoji?: string;
  stars?: string;
  starClass?: string;
  meta?: string;
}

export interface DropdownOptionGroup {
  label: string;
  options: DropdownOption[];
}

export interface DropdownSelectProps {
  id?: string;
  ariaLabel: string;
  value: string;
  onChange: (nextValue: string) => void;
  options?: DropdownOption[];
  groups?: DropdownOptionGroup[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
  fullWidth?: boolean;
  preferDirection?: "auto" | "down";
  searchable?: boolean;
  testId?: string;
}

interface FlatOption extends DropdownOption {
  groupLabel?: string;
}

function isTriggerClippedOutOfView(trigger: HTMLElement): boolean {
  const rect = trigger.getBoundingClientRect();
  if (
    rect.width === 0 ||
    rect.height === 0 ||
    rect.bottom <= 0 ||
    rect.top >= window.innerHeight ||
    rect.right <= 0 ||
    rect.left >= window.innerWidth
  ) {
    return true;
  }

  let ancestor = trigger.parentElement;
  while (
    ancestor &&
    ancestor !== document.body &&
    ancestor !== document.documentElement
  ) {
    const cs = window.getComputedStyle(ancestor);
    const clipsY =
      cs.overflowY === "auto" ||
      cs.overflowY === "scroll" ||
      cs.overflowY === "hidden" ||
      cs.overflowY === "clip";
    const clipsX =
      cs.overflowX === "auto" ||
      cs.overflowX === "scroll" ||
      cs.overflowX === "hidden" ||
      cs.overflowX === "clip";
    if (clipsY || clipsX) {
      const aRect = ancestor.getBoundingClientRect();
      if (
        (clipsY && (rect.bottom <= aRect.top + 1 || rect.top >= aRect.bottom - 1)) ||
        (clipsX && (rect.right <= aRect.left + 1 || rect.left >= aRect.right - 1))
      ) {
        return true;
      }
    }
    ancestor = ancestor.parentElement;
  }
  return false;
}

export function DropdownSelect({
  id,
  ariaLabel,
  value,
  onChange,
  options,
  groups,
  placeholder = "Select",
  disabled = false,
  className = "",
  compact = false,
  fullWidth = false,
  preferDirection = "auto",
  searchable = false,
  testId,
}: DropdownSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [searchQuery, setSearchQuery] = useState("");
  const [menuStyle, setMenuStyle] = useState<CSSProperties>({});

  const generatedId = useId();
  const listboxId = `dc-listbox-${generatedId}`;

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const typeAheadRef = useRef<{ buffer: string; timer: number | null }>({
    buffer: "",
    timer: null,
  });

  const sections = useMemo(() => {
    const out: Array<{ label?: string; options: DropdownOption[] }> = [];
    if (options && options.length > 0) {
      out.push({ options });
    }
    if (groups && groups.length > 0) {
      for (const grp of groups) {
        if (grp.options.length > 0) {
          out.push({ label: grp.label, options: grp.options });
        }
      }
    }
    return out;
  }, [options, groups]);

  const allFlatOptions = useMemo<FlatOption[]>(() => {
    const flat: FlatOption[] = [];
    for (const sec of sections) {
      for (const opt of sec.options) {
        flat.push({ ...opt, groupLabel: sec.label });
      }
    }
    return flat;
  }, [sections]);

  const showSearch = searchable && allFlatOptions.length > 8;

  const filteredSections = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!showSearch || !q) return sections;
    return sections
      .map((sec) => ({
        ...sec,
        options: sec.options.filter(
          (opt) =>
            opt.label.toLowerCase().includes(q) ||
            (opt.meta && opt.meta.toLowerCase().includes(q)),
        ),
      }))
      .filter((sec) => sec.options.length > 0);
  }, [sections, showSearch, searchQuery]);

  const flatOptions = useMemo<FlatOption[]>(() => {
    const flat: FlatOption[] = [];
    for (const sec of filteredSections) {
      for (const opt of sec.options) {
        flat.push({ ...opt, groupLabel: sec.label });
      }
    }
    return flat;
  }, [filteredSections]);

  const selectedOption = useMemo(
    () => allFlatOptions.find((opt) => opt.value === value) ?? null,
    [allFlatOptions, value],
  );
  const selectedIndex = useMemo(
    () => flatOptions.findIndex((opt) => opt.value === value),
    [flatOptions, value],
  );
  const selectedLabel = selectedOption ? selectedOption.label : placeholder;

  const computeMenuStyle = useCallback((): CSSProperties | null => {
    const trigger = triggerRef.current;
    if (!trigger) return null;
    if (isTriggerClippedOutOfView(trigger)) {
      return null;
    }
    const rect = trigger.getBoundingClientRect();
    const gap = 4;
    const margin = 8;
    const spaceBelow = window.innerHeight - rect.bottom - gap - margin;
    const spaceAbove = rect.top - gap - margin;
    const openAbove =
      preferDirection === "down"
        ? spaceBelow < 80 && spaceAbove > spaceBelow
        : spaceBelow < 180 && spaceAbove > spaceBelow;
    const availableHeight = Math.max(0, openAbove ? spaceAbove : spaceBelow);
    const maxHeight = Math.max(48, Math.min(280, Math.floor(availableHeight)));

    const maxMenuWidth = Math.min(
      fullWidth ? Math.max(320, rect.width) : 320,
      window.innerWidth - margin * 2,
    );
    const minMenuWidth = Math.min(
      fullWidth ? rect.width : Math.max(rect.width, 140),
      maxMenuWidth,
    );
    const measuredWidth = menuRef.current
      ? Math.min(
          maxMenuWidth,
          Math.max(minMenuWidth, menuRef.current.offsetWidth),
        )
      : minMenuWidth;
    const left = Math.max(
      margin,
      Math.min(rect.left, window.innerWidth - margin - measuredWidth),
    );

    if (openAbove) {
      return {
        position: "fixed",
        left,
        bottom: window.innerHeight - rect.top + gap,
        minWidth: minMenuWidth,
        maxWidth: maxMenuWidth,
        maxHeight,
      };
    }
    return {
      position: "fixed",
      left,
      top: rect.bottom + gap,
      minWidth: minMenuWidth,
      maxWidth: maxMenuWidth,
      maxHeight,
    };
  }, [fullWidth, preferDirection]);

  const updatePosition = useCallback(() => {
    const next = computeMenuStyle();
    if (!next) {
      setOpen(false);
      return;
    }
    setMenuStyle(next);
  }, [computeMenuStyle]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
  }, [open, updatePosition, flatOptions.length]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (triggerRef.current?.contains(target)) return;
      if (menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const handleResize = () => updatePosition();
    const handleScroll = (event: Event) => {
      const target = event.target as Node | null;
      if (target && menuRef.current?.contains(target)) return;
      updatePosition();
    };
    const handleEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("resize", handleResize);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [open, updatePosition]);

  useEffect(() => {
    if (!open || highlightedIndex < 0) return;
    const menu = menuRef.current;
    if (!menu) return;
    const item = menu.querySelector<HTMLElement>(
      `[data-option-index="${highlightedIndex}"]`,
    );
    if (!item) return;
    const menuRect = menu.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.top < menuRect.top) {
      menu.scrollTop -= menuRect.top - itemRect.top + 4;
    } else if (itemRect.bottom > menuRect.bottom) {
      menu.scrollTop += itemRect.bottom - menuRect.bottom + 4;
    }
  }, [open, highlightedIndex]);

  useEffect(() => {
    return () => {
      if (typeAheadRef.current.timer !== null) {
        window.clearTimeout(typeAheadRef.current.timer);
      }
    };
  }, []);

  function findNextEnabledIndex(start: number, delta: 1 | -1): number {
    if (flatOptions.length === 0) return -1;
    let idx = start;
    for (let i = 0; i < flatOptions.length; i++) {
      idx = (idx + delta + flatOptions.length) % flatOptions.length;
      if (!flatOptions[idx]?.disabled) return idx;
    }
    return -1;
  }

  function openMenu(initialIndex?: number) {
    if (disabled || allFlatOptions.length === 0) return;
    setSearchQuery("");
    const initialStyle = computeMenuStyle();
    if (!initialStyle) return;
    const fallback =
      selectedIndex >= 0 && !flatOptions[selectedIndex]?.disabled
        ? selectedIndex
        : findNextEnabledIndex(-1, 1);
    setMenuStyle(initialStyle);
    setHighlightedIndex(initialIndex ?? fallback);
    setOpen(true);
    if (showSearch) {
      window.requestAnimationFrame(() => {
        searchInputRef.current?.focus();
      });
    }
  }

  function commitSelection(index: number) {
    const opt = flatOptions[index];
    if (!opt || opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!open) openMenu();
      else setHighlightedIndex((prev) => findNextEnabledIndex(prev, 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) openMenu();
      else
        setHighlightedIndex((prev) =>
          findNextEnabledIndex(prev < 0 ? 0 : prev, -1),
        );
      return;
    }
    if (event.key === "Home" && open) {
      event.preventDefault();
      setHighlightedIndex(findNextEnabledIndex(-1, 1));
      return;
    }
    if (event.key === "End" && open) {
      event.preventDefault();
      setHighlightedIndex(findNextEnabledIndex(0, -1));
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!open) openMenu();
      else if (highlightedIndex >= 0) commitSelection(highlightedIndex);
      else setOpen(false);
      return;
    }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      return;
    }
    if (event.key === "Tab" && open) {
      setOpen(false);
      return;
    }
    if (
      event.key.length === 1 &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      const nextBuf = (typeAheadRef.current.buffer + event.key).toLowerCase();
      typeAheadRef.current.buffer = nextBuf;
      if (typeAheadRef.current.timer !== null) {
        window.clearTimeout(typeAheadRef.current.timer);
      }
      typeAheadRef.current.timer = window.setTimeout(() => {
        typeAheadRef.current.buffer = "";
        typeAheadRef.current.timer = null;
      }, 500);
      const matchIdx = flatOptions.findIndex(
        (opt) =>
          !opt.disabled && opt.label.toLowerCase().startsWith(nextBuf),
      );
      if (matchIdx >= 0) {
        if (open) setHighlightedIndex(matchIdx);
        else onChange(flatOptions[matchIdx]!.value);
      }
    }
  }

  let runningIndex = 0;

  return (
    <>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={
          open && highlightedIndex >= 0
            ? `${listboxId}-opt-${highlightedIndex}`
            : undefined
        }
        className={`dc-dropdown-trigger ${compact ? "is-compact" : ""} ${fullWidth ? "is-full" : ""} ${open ? "is-open" : ""} ${className}`.trim()}
        disabled={disabled}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={handleKeyDown}
        data-testid={testId}
        data-value={value}
      >
        <span
          className="dc-dropdown-value"
          style={
            selectedOption?.dotColor ||
            selectedOption?.emoji ||
            selectedOption?.stars
              ? { display: "inline-flex", alignItems: "center", gap: 6 }
              : undefined
          }
        >
          {selectedOption?.emoji && (
            <span className="dc-project-emoji" aria-hidden="true">
              {selectedOption.emoji}
            </span>
          )}
          {!selectedOption?.emoji && selectedOption?.dotColor && (
            <span
              className="dc-dropdown-option-dot"
              style={{ backgroundColor: selectedOption.dotColor }}
              aria-hidden="true"
            />
          )}
          {selectedOption?.stars && (
            <span
              className={`dc-prio-stars ${selectedOption.starClass ?? ""}`}
              aria-hidden="true"
            >
              {selectedOption.stars}
            </span>
          )}
          <span style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
            {selectedLabel}
          </span>
        </span>
        <Icon
          name="chevronDown"
          size={13}
          className={`dc-dropdown-chevron ${open ? "is-open" : ""}`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            className="dc-portal-menu dc-dropdown-menu"
            style={menuStyle}
            data-testid={testId ? `${testId}-menu` : undefined}
          >
            {showSearch && (
              <div className="dc-dropdown-search-wrap">
                <input
                  ref={searchInputRef}
                  type="text"
                  className="dc-dropdown-search"
                  placeholder="Filter…"
                  aria-label={`Filter ${ariaLabel}`}
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setHighlightedIndex(0);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setHighlightedIndex((prev) => findNextEnabledIndex(prev, 1));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setHighlightedIndex((prev) =>
                        findNextEnabledIndex(prev < 0 ? 0 : prev, -1),
                      );
                    } else if (e.key === "Enter" && highlightedIndex >= 0) {
                      e.preventDefault();
                      commitSelection(highlightedIndex);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      e.stopPropagation();
                      setOpen(false);
                      triggerRef.current?.focus();
                    }
                  }}
                  data-testid={testId ? `${testId}-search` : undefined}
                />
              </div>
            )}
            {filteredSections.length === 0 ? (
              <div className="dc-dropdown-empty">No matching options</div>
            ) : (
              filteredSections.map((section, secIdx) => (
                <div
                  key={section.label ?? `section-${secIdx}`}
                  className="dc-dropdown-section"
                  role={section.label ? "group" : undefined}
                  aria-label={section.label}
                >
                  {section.label && (
                    <div className="dc-dropdown-group-label" aria-hidden="true">
                      {section.label}
                    </div>
                  )}
                  {section.options.map((opt) => {
                    const idx = runningIndex++;
                    const isSelected = opt.value === value;
                    const isHighlighted = idx === highlightedIndex;
                    return (
                      <button
                        key={`${section.label ?? ""}-${opt.value}-${idx}`}
                        id={`${listboxId}-opt-${idx}`}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        disabled={opt.disabled}
                        className={`dc-dropdown-option ${isSelected ? "is-selected" : ""} ${isHighlighted ? "is-highlighted" : ""}`}
                        data-option-index={idx}
                        data-value={opt.value}
                        onMouseEnter={() => setHighlightedIndex(idx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => commitSelection(idx)}
                      >
                        <span
                          className="dc-dropdown-option-label"
                          style={
                            opt.dotColor || opt.emoji || opt.stars
                              ? {
                                  display: "inline-flex",
                                  alignItems: "center",
                                  gap: 7,
                                }
                              : undefined
                          }
                        >
                          {opt.emoji && (
                            <span
                              className="dc-project-emoji"
                              aria-hidden="true"
                            >
                              {opt.emoji}
                            </span>
                          )}
                          {!opt.emoji && opt.dotColor && (
                            <span
                              className="dc-dropdown-option-dot"
                              style={{ backgroundColor: opt.dotColor }}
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
                          <span
                            style={{
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                          >
                            {opt.label}
                          </span>
                        </span>
                        <span className="dc-dropdown-option-meta">
                          {opt.meta && (
                            <span
                              className="dc-mono"
                              style={{
                                fontSize: 11,
                                color: "var(--dc-text-muted)",
                              }}
                            >
                              {opt.meta}
                            </span>
                          )}
                          {isSelected && (
                            <Icon
                              name="check"
                              size={13}
                              className="dc-dropdown-check"
                            />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>,
          (document.querySelector(".dc-root") as HTMLElement | null) ??
            document.body,
        )}
    </>
  );
}
