import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { PROJECT_EMOJI_CATEGORIES } from "../../../shared/constants.js";
import { Icon } from "../Icon.js";

export interface EmojiPickerPopoverProps {
  anchorEl: HTMLElement | null;
  value: string;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function EmojiPickerPopover({
  anchorEl,
  value,
  onSelect,
  onClose,
}: EmojiPickerPopoverProps) {
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [coords, setCoords] = useState<{ top: number; left: number }>({
    top: 0,
    left: 0,
  });

  useEffect(() => {
    if (!anchorEl) return;
    setQuery("");
    const raf = window.requestAnimationFrame(() => {
      searchRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [anchorEl]);

  useLayoutEffect(() => {
    if (!anchorEl) return;
    const updatePosition = () => {
      const rect = anchorEl.getBoundingClientRect();
      const popWidth = Math.min(288, window.innerWidth - 16);
      const popHeight = 328;
      const pad = 8;

      let left = rect.left;
      if (left + popWidth > window.innerWidth - pad) {
        left = window.innerWidth - popWidth - pad;
      }
      if (left < pad) left = pad;

      let top = rect.bottom + 6;
      if (top + popHeight > window.innerHeight - pad) {
        const above = rect.top - popHeight - 6;
        top =
          above >= pad
            ? above
            : Math.max(pad, window.innerHeight - popHeight - pad);
      }

      setCoords({ top, left });
    };

    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [anchorEl]);

  useEffect(() => {
    if (!anchorEl) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (anchorEl.contains(target)) return;
      onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [anchorEl, onClose]);

  const filteredCategories = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return PROJECT_EMOJI_CATEGORIES;
    return PROJECT_EMOJI_CATEGORIES.map((cat) => ({
      ...cat,
      items: cat.items.filter(
        (item) =>
          item.emoji.includes(q) ||
          item.label.toLowerCase().includes(q) ||
          item.keywords.toLowerCase().includes(q),
      ),
    })).filter((cat) => cat.items.length > 0);
  }, [query]);

  if (!anchorEl) return null;

  const trimmedQuery = query.trim();
  const handlePick = (em: string) => {
    onSelect(em.slice(0, 16));
    onClose();
  };

  return createPortal(
    <div
      ref={popoverRef}
      className="dc-emoji-popover"
      role="dialog"
      aria-label="Choose project emoji"
      style={{ top: coords.top, left: coords.left }}
      data-testid="emoji-picker-popover"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="dc-emoji-popover-head">
        <span className="dc-emoji-popover-title">Project emoji</span>
        {value && (
          <button
            type="button"
            className="dc-btn dc-btn-quiet dc-btn-xs"
            onClick={() => handlePick("")}
            data-testid="emoji-popover-clear"
          >
            Clear
          </button>
        )}
      </div>

      <div className="dc-emoji-popover-search-row">
        <input
          ref={searchRef}
          type="text"
          className="dc-input dc-emoji-popover-search"
          placeholder="Search or paste emoji…"
          aria-label="Search or paste emoji"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && trimmedQuery) {
              e.preventDefault();
              handlePick(trimmedQuery);
            }
          }}
          data-testid="emoji-popover-search"
        />
        {trimmedQuery && (
          <button
            type="button"
            className="dc-btn dc-btn-secondary dc-btn-xs"
            onClick={() => handlePick(trimmedQuery)}
            data-testid="emoji-popover-use-custom"
          >
            Use
          </button>
        )}
      </div>

      <div className="dc-emoji-popover-scroll">
        {filteredCategories.length > 0 ? (
          filteredCategories.map((cat) => (
            <div key={cat.id} className="dc-emoji-cat">
              <div className="dc-emoji-cat-label">{cat.label}</div>
              <div className="dc-emoji-grid">
                {cat.items.map((item) => (
                  <button
                    key={`${cat.id}-${item.emoji}`}
                    type="button"
                    className={`dc-emoji-grid-btn${value === item.emoji ? " is-active" : ""}`}
                    aria-label={`${item.label} ${item.emoji}`}
                    title={item.label}
                    aria-pressed={value === item.emoji}
                    onClick={() => handlePick(item.emoji)}
                  >
                    {item.emoji}
                  </button>
                ))}
              </div>
            </div>
          ))
        ) : (
          <div className="dc-emoji-empty">
            No preset matches &ldquo;{trimmedQuery}&rdquo;. Press{" "}
            <strong>Use</strong> to apply it directly.
          </div>
        )}
      </div>

      <div className="dc-emoji-popover-foot">
        <button
          type="button"
          className="dc-icon-btn"
          aria-label="Close emoji picker"
          onClick={onClose}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>,
    (document.querySelector(".dc-root") as HTMLElement | null) ?? document.body,
  );
}
