import { useCallback, useEffect, useRef, useState } from "react";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { DataMode, WikiLinkSuggestion } from "../../shared/types.js";
import {
  ENTITY_TYPE_COLORS,
  ENTITY_TYPE_LABELS,
  LIFE_EVENT_CATEGORY_COLORS,
  LIFE_EVENT_CATEGORY_LABELS,
} from "../../shared/constants.js";
import { fetchWikiLinkSuggestions } from "../api/client.js";
import { Icon } from "./Icon.js";
import { markdownToTipTapDoc, tipTapDocToMarkdown } from "./wikiMarkdown.js";

export interface WikiEditorProps {
  initialBodyMd: string;
  mode: DataMode;
  saving: boolean;
  onSave: (bodyMd: string, summary: string) => Promise<void>;
  onCancel: () => void;
}

interface AutocompleteState {
  open: boolean;
  query: string;
  /** TipTap ProseMirror document range when in WYSIWYG mode */
  pmFrom: number | null;
  pmTo: number | null;
  /** Raw textarea character offsets when in Raw Markdown mode */
  rawStart: number | null;
  rawEnd: number | null;
}

const CLOSED_AC: AutocompleteState = {
  open: false,
  query: "",
  pmFrom: null,
  pmTo: null,
  rawStart: null,
  rawEnd: null,
};

export function WikiEditor({
  initialBodyMd,
  mode,
  saving,
  onSave,
  onCancel,
}: WikiEditorProps) {
  const [rawMode, setRawMode] = useState(false);
  const [markdownDraft, setMarkdownDraft] = useState(initialBodyMd);
  const [summary, setSummary] = useState("");

  // `[[` Autocomplete state
  const [acState, setAcState] = useState<AutocompleteState>(CLOSED_AC);
  const [suggestions, setSuggestions] = useState<WikiLinkSuggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const acReqSeqRef = useRef(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const suppressSyncRef = useRef(false);
  const lastInitialBodyRef = useRef(initialBodyMd);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
    ],
    content: markdownToTipTapDoc(initialBodyMd),
    editorProps: {
      attributes: {
        class: "dc-tiptap-content",
        "data-testid": "wiki-tiptap-editor",
        "aria-label": "Wiki article rich text editor",
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (suppressSyncRef.current) return;
      const md = tipTapDocToMarkdown(ed.getJSON());
      setMarkdownDraft(md);

      // Detect `[[query` immediately before cursor for wiki-link autocomplete
      const { from, empty } = ed.state.selection;
      if (!empty) {
        setAcState(CLOSED_AC);
        return;
      }
      const $pos = ed.state.doc.resolve(from);
      const textBefore = $pos.parent.textBetween(
        0,
        $pos.parentOffset,
        undefined,
        "\ufffc",
      );
      const m = /\[\[([^[\]\n]{0,60})$/.exec(textBefore);
      if (m) {
        const triggerLen = m[0].length;
        setAcState({
          open: true,
          query: m[1] ?? "",
          pmFrom: from - triggerLen,
          pmTo: from,
          rawStart: null,
          rawEnd: null,
        });
      } else {
        setAcState(CLOSED_AC);
      }
    },
  });

  // Reactive TipTap v3 toolbar state (selection changes & empty-caret mark toggles)
  const toolbarState = useEditorState({
    editor,
    selector: (ctx) => {
      const ed = ctx.editor;
      if (!ed || ed.isDestroyed) {
        return {
          h2: false,
          h3: false,
          bold: false,
          italic: false,
          bulletList: false,
          orderedList: false,
          blockquote: false,
          canUndo: false,
          canRedo: false,
        };
      }
      return {
        h2: ed.isActive("heading", { level: 2 }),
        h3: ed.isActive("heading", { level: 3 }),
        bold: ed.isActive("bold"),
        italic: ed.isActive("italic"),
        bulletList: ed.isActive("bulletList"),
        orderedList: ed.isActive("orderedList"),
        blockquote: ed.isActive("blockquote"),
        canUndo: ed.can().undo(),
        canRedo: ed.can().redo(),
      };
    },
  });

  // Sync external initialBodyMd reset only when prop genuinely changes (e.g. switching pages)
  useEffect(() => {
    if (lastInitialBodyRef.current === initialBodyMd) return;
    lastInitialBodyRef.current = initialBodyMd;
    setMarkdownDraft(initialBodyMd);
    if (editor && !editor.isDestroyed && !rawMode) {
      suppressSyncRef.current = true;
      editor.commands.setContent(markdownToTipTapDoc(initialBodyMd));
      suppressSyncRef.current = false;
    }
  }, [initialBodyMd, editor, rawMode]);

  // Fetch `[[` link suggestions when autocomplete is open
  useEffect(() => {
    if (!acState.open) {
      setSuggestions([]);
      setActiveIndex(0);
      return;
    }
    const seq = ++acReqSeqRef.current;
    const timer = window.setTimeout(() => {
      fetchWikiLinkSuggestions(acState.query, { limit: 12, mode })
        .then((res) => {
          if (acReqSeqRef.current !== seq) return;
          setSuggestions(res.items);
          setActiveIndex(0);
        })
        .catch(() => {
          if (acReqSeqRef.current !== seq) return;
          setSuggestions([]);
        });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [acState.open, acState.query, mode]);

  const applySuggestion = useCallback(
    (item: WikiLinkSuggestion) => {
      const token = `[[${item.canonicalName}]]`;
      if (rawMode && acState.rawStart !== null && acState.rawEnd !== null) {
        const next =
          markdownDraft.slice(0, acState.rawStart) +
          token +
          markdownDraft.slice(acState.rawEnd);
        setMarkdownDraft(next);
        setAcState(CLOSED_AC);
        const nextCursor = acState.rawStart + token.length;
        window.requestAnimationFrame(() => {
          textareaRef.current?.focus();
          textareaRef.current?.setSelectionRange(nextCursor, nextCursor);
        });
        return;
      }

      if (
        !rawMode &&
        editor &&
        acState.pmFrom !== null &&
        acState.pmTo !== null
      ) {
        editor
          .chain()
          .focus()
          .deleteRange({ from: acState.pmFrom, to: acState.pmTo })
          .insertContent(token)
          .run();
        setAcState(CLOSED_AC);
      }
    },
    [rawMode, acState, markdownDraft, editor],
  );

  // Keyboard navigation for `[[` autocomplete popup
  const handleKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!acState.open || suggestions.length === 0) {
      if (acState.open && e.key === "Escape") {
        e.preventDefault();
        setAcState(CLOSED_AC);
      }
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex(
        (prev) => (prev - 1 + suggestions.length) % suggestions.length,
      );
    } else if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      const chosen = suggestions[activeIndex];
      if (chosen) applySuggestion(chosen);
    } else if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setAcState(CLOSED_AC);
    }
  };

  function handleToggleRawMode() {
    setAcState(CLOSED_AC);
    if (!rawMode) {
      if (editor) {
        setMarkdownDraft(tipTapDocToMarkdown(editor.getJSON()));
      }
      setRawMode(true);
    } else {
      if (editor) {
        suppressSyncRef.current = true;
        editor.commands.setContent(markdownToTipTapDoc(markdownDraft));
        suppressSyncRef.current = false;
      }
      setRawMode(false);
    }
  }

  function handleRawChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const val = e.target.value;
    setMarkdownDraft(val);
    const cursor = e.target.selectionStart ?? val.length;
    const before = val.slice(0, cursor);
    const m = /\[\[([^[\]\n]{0,60})$/.exec(before);
    if (m) {
      setAcState({
        open: true,
        query: m[1] ?? "",
        pmFrom: null,
        pmTo: null,
        rawStart: cursor - m[0].length,
        rawEnd: cursor,
      });
    } else {
      setAcState(CLOSED_AC);
    }
  }

  function handleInsertCallout() {
    if (rawMode) {
      setMarkdownDraft((prev) =>
        prev ? `${prev}\n\n> [!NOTE]\n> Key takeaway here` : `> [!NOTE]\n> Key takeaway here`,
      );
      return;
    }
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "blockquote",
        content: [
          { type: "paragraph", content: [{ type: "text", text: "[!NOTE]" }] },
          {
            type: "paragraph",
            content: [{ type: "text", text: "Key takeaway here" }],
          },
        ],
      })
      .run();
  }

  async function handleSubmit() {
    const finalMd =
      !rawMode && editor
        ? tipTapDocToMarkdown(editor.getJSON())
        : markdownDraft;
    await onSave(finalMd, summary.trim());
  }

  return (
    <div
      className="dc-wiki-editor-shell"
      onKeyDownCapture={handleKeyDownCapture}
      data-testid="wiki-editor-shell"
    >
      {/* Formatting Toolbar */}
      <div className="dc-wiki-toolbar" role="toolbar" aria-label="Formatting tools">
        <div className="dc-wiki-toolbar-group">
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.h2 ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            title="Heading 2"
            data-testid="wiki-toolbar-h2"
          >
            H2
          </button>
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.h3 ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            title="Heading 3"
            data-testid="wiki-toolbar-h3"
          >
            H3
          </button>
          <span className="dc-wiki-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.bold ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            title="Bold"
            aria-label="Bold"
            data-testid="wiki-toolbar-bold"
          >
            <Icon name="bold" size={13} />
          </button>
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.italic ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            title="Italic"
            aria-label="Italic"
            data-testid="wiki-toolbar-italic"
          >
            <Icon name="italic" size={13} />
          </button>
          <span className="dc-wiki-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.bulletList ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            title="Bullet List"
            aria-label="Bullet list"
          >
            <Icon name="list" size={13} />
          </button>
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.orderedList ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            title="Numbered List"
            aria-label="Numbered list"
          >
            <Icon name="listOrdered" size={13} />
          </button>
          <button
            type="button"
            className={`dc-btn dc-btn-ghost dc-btn-xs${!rawMode && toolbarState?.blockquote ? " is-active" : ""}`}
            disabled={rawMode || !editor}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            title="Blockquote"
            aria-label="Blockquote"
          >
            <Icon name="quote" size={13} />
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-ghost dc-btn-xs"
            onClick={handleInsertCallout}
            title="Insert Note Callout"
          >
            <Icon name="info" size={13} />
            Callout
          </button>
          <span className="dc-wiki-toolbar-sep" aria-hidden="true" />
          <button
            type="button"
            className="dc-btn dc-btn-ghost dc-btn-xs"
            disabled={rawMode || !toolbarState?.canUndo}
            onClick={() => editor?.chain().focus().undo().run()}
            title="Undo"
            aria-label="Undo"
            data-testid="wiki-toolbar-undo"
          >
            <Icon name="undo" size={13} />
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-ghost dc-btn-xs"
            disabled={rawMode || !toolbarState?.canRedo}
            onClick={() => editor?.chain().focus().redo().run()}
            title="Redo"
            aria-label="Redo"
            data-testid="wiki-toolbar-redo"
          >
            <Icon name="redo" size={13} />
          </button>
        </div>

        <button
          type="button"
          className={`dc-btn dc-btn-secondary dc-btn-xs${rawMode ? " is-active" : ""}`}
          onClick={handleToggleRawMode}
          data-testid="wiki-raw-toggle"
        >
          <Icon name="code" size={12} />
          {rawMode ? "WYSIWYG" : "Raw Markdown"}
        </button>
      </div>

      {/* Editor Surface + `[[` Autocomplete Popover */}
      <div className="dc-wiki-editor-surface-wrap">
        {rawMode ? (
          <textarea
            ref={textareaRef}
            aria-label="Wiki article Markdown source"
            className="dc-textarea dc-mono dc-wiki-raw-textarea"
            rows={18}
            value={markdownDraft}
            onChange={handleRawChange}
            placeholder="Write Markdown here… Type [[ to link an Entity or Life Event, or [YYYY-MM-DD] to cite a journal day."
            data-testid="wiki-raw-textarea"
          />
        ) : (
          <div className="dc-tiptap-wrap">
            <EditorContent editor={editor} />
          </div>
        )}

        {acState.open && (
          <div
            className="dc-wiki-ac-popover"
            role="listbox"
            aria-label="Wiki link suggestions"
            data-testid="wiki-link-autocomplete"
            style={
              !rawMode && editor
                ? (() => {
                    try {
                      const wrap =
                        editor.view.dom.closest<HTMLElement>(
                          ".dc-wiki-editor-surface-wrap",
                        );
                      if (!wrap) return undefined;
                      const wrapRect = wrap.getBoundingClientRect();
                      const coords = editor.view.coordsAtPos(acState.pmFrom ?? 0);
                      const top = Math.max(
                        8,
                        Math.min(
                          wrapRect.height - 80,
                          coords.bottom - wrapRect.top + 4,
                        ),
                      );
                      const left = Math.max(
                        8,
                        Math.min(
                          wrapRect.width - 280,
                          coords.left - wrapRect.left,
                        ),
                      );
                      return { top, left };
                    } catch {
                      return undefined;
                    }
                  })()
                : undefined
            }
          >
            <div className="dc-wiki-ac-header">
              <span>
                Link Entity or Life Event
                {acState.query ? `: "${acState.query}"` : ""}
              </span>
              <span className="dc-muted-sm">↑↓ Enter · Esc</span>
            </div>
            {suggestions.length === 0 ? (
              <div className="dc-wiki-ac-empty">No matching entities or events.</div>
            ) : (
              suggestions.map((item, idx) => {
                const badgeColor = item.entityType
                  ? ENTITY_TYPE_COLORS[item.entityType]
                  : item.category
                    ? LIFE_EVENT_CATEGORY_COLORS[item.category]
                    : "var(--dc-text-muted)";
                const badgeLabel = item.entityType
                  ? ENTITY_TYPE_LABELS[item.entityType]
                  : item.category
                    ? LIFE_EVENT_CATEGORY_LABELS[item.category]
                    : item.targetType;
                return (
                  <button
                    key={`${item.targetType}-${item.targetId}`}
                    type="button"
                    role="option"
                    aria-selected={idx === activeIndex}
                    className={`dc-wiki-ac-item${idx === activeIndex ? " is-active" : ""}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      applySuggestion(item);
                    }}
                    onClick={() => applySuggestion(item)}
                    data-testid={`wiki-ac-option-${item.targetType}-${item.targetId}`}
                  >
                    <span className="dc-wiki-ac-main">
                      <span
                        className={`dc-wiki-ac-dot ${item.hasWikiPage ? "is-page" : "is-red"}`}
                        title={
                          item.hasWikiPage
                            ? "Has wiki page"
                            : "No wiki page yet (red link)"
                        }
                      />
                      <span className="dc-wiki-ac-name">
                        {item.canonicalName}
                      </span>
                      {item.matchedAlias && (
                        <span className="dc-muted-sm">
                          (alias: {item.matchedAlias})
                        </span>
                      )}
                    </span>
                    <span
                      className="dc-type-tag"
                      style={{ color: badgeColor }}
                    >
                      {badgeLabel}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Hint & Save Footer */}
      <div className="dc-wiki-editor-footer">
        <input
          type="text"
          aria-label="Optional revision note"
          className="dc-input dc-input-xs"
          style={{ flex: "1 1 220px" }}
          placeholder="Optional revision note (e.g. Added timeline notes)…"
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
          data-testid="wiki-edit-summary-input"
        />
        <span className="dc-muted-sm">
          Tip: type <code className="dc-wiki-inline-code">[[</code> to autocomplete links ·{" "}
          <code className="dc-wiki-inline-code">[YYYY-MM-DD]</code> for day citations
        </span>
        <div className="dc-modal-inline-actions" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="dc-btn dc-btn-secondary dc-btn-sm"
            disabled={saving}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="dc-btn dc-btn-primary dc-btn-sm"
            disabled={saving}
            onClick={() => void handleSubmit()}
            data-testid="wiki-editor-save-btn"
          >
            <Icon name="check" size={13} />
            {saving ? "Saving…" : "Save Article"}
          </button>
        </div>
      </div>
    </div>
  );
}

export default WikiEditor;
