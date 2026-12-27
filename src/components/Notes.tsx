import { useEditor, useEditorState, EditorContent, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "@tiptap/extension-link";
import TaskList from "@tiptap/extension-task-list";
import Placeholder from "@tiptap/extension-placeholder";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type DragEvent, type RefObject } from "react";
import type { ChainedCommands } from "@tiptap/core";
import { isTauri, type NotesDoc } from "../lib/store";
import { canShow, plainDoc, takeDoc } from "../lib/notesIncoming";
import { applyExternalDoc } from "../lib/notesThreeEditor";
import { StepTaskItem } from "../lib/stepTaskItem";
import { FocusedLine } from "../lib/focusedLineExtension";
import { getPinned, storePinned, MAX_PINS, type ToolbarItemId } from "../lib/toolbarPins";
import { ChevronDownIcon, CrosshairIcon, ListChecksIcon, ListIcon, ListOrderedIcon } from "./icons";

interface Props {
  doc: NotesDoc;
  onChange: (doc: NotesDoc) => void;
  onEditorReady: (editor: Editor | null) => void;
  /** Left out in the new look: there is nowhere to drop a line, so there is no handle. */
  onLineDragChange?: (dragging: boolean) => void;
  onFocusLine: (pos: number) => void;
  /** The new look: only whole, open lines, and only while the clock is at rest. */
  canFocusLine?: (pos: number) => boolean;
  focusDone: boolean;
  /** An external doc was really put into the editor (not skipped because it is focused). */
  onExternalApplied?: (doc: NotesDoc) => void;
  /** Filled in here: shows a note from another device or tab at once, also while the cursor is in
   * the notes. False: not now, what is on the screen stays (see takeDoc). */
  takeRef?: RefObject<((doc: NotesDoc) => boolean) | null>;
}

// Toolbar pin/unpin drag payload: "menu:<id>" (pinning) or "pinned:<id>" (unpinning).
const TOOLPIN_MIME = "application/x-focusbox-toolpin";

// Active pin/unpin drag, tracked in React (WKWebView hides custom MIME types
// from dataTransfer.types during dragover, and dropEffect is unreliable in
// dragend there — so drop targets decide from this instead, same pattern as
// App.tsx's lineDragging state for the focus-slot drag).
interface PinDrag {
  source: "menu" | "pinned";
  id: ToolbarItemId;
  handled: boolean; // set by whichever drop target consumed the drop
}

function Btn({
  active,
  onClick,
  label,
  text,
  children,
  disabled,
  draggable,
  onDragStart,
  onDragEnd,
}: {
  active?: boolean;
  onClick: () => void;
  label: string;
  /** Shown beside the icon (in the dropdowns). */
  text?: string;
  children: ReactNode;
  disabled?: boolean;
  draggable?: boolean;
  onDragStart?: (e: DragEvent) => void;
  onDragEnd?: (e: DragEvent) => void;
}) {
  return (
    <button
      type="button"
      className={`tool${active ? " tool--active" : ""}${text ? " tool--text" : ""}`}
      aria-label={label}
      aria-pressed={active}
      title={label}
      disabled={disabled}
      draggable={draggable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      // preventDefault on mousedown keeps the editor selection visually alive,
      // but it SUPPRESSES native dragstart in WebKit — so draggable buttons
      // skip it. On the CLICK path their commands still work (chain().focus()
      // restores the selection from ProseMirror state after the blur); on the
      // DRAG path no click fires, so drop handlers restore focus explicitly.
      onMouseDown={draggable ? undefined : (e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
      {text && <span className="tool__label">{text}</span>}
    </button>
  );
}

// Compact dropdown grouping for the toolbar: a trigger button (highlighted when
// any contained item is active) that reveals an absolutely-positioned panel of
// items on click. Closes on outside click / Escape. Trigger + items use
// onMouseDown preventDefault so the editor selection survives, matching Btn.
function MenuBar({
  label,
  trigger,
  active,
  open,
  onToggle,
  onClose,
  onUnpinDrop,
  pinDragRef,
  children,
}: {
  label: string;
  trigger: ReactNode;
  active?: boolean;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onUnpinDrop?: (id: ToolbarItemId) => void;
  pinDragRef?: RefObject<PinDrag | null>;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    function onDocMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    }
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("mousedown", onDocMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  function onDragOver(e: DragEvent) {
    if (!onUnpinDrop || pinDragRef?.current?.source !== "pinned") return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }
  function onDrop(e: DragEvent) {
    const d = pinDragRef?.current;
    if (!onUnpinDrop || !d || d.source !== "pinned") return;
    e.preventDefault();
    e.stopPropagation(); // handled here — don't let the toolbar's drop handler see it
    d.handled = true;
    onUnpinDrop(d.id);
  }

  return (
    <div className="tool-menu" ref={ref} onDragOver={onDragOver} onDrop={onDrop}>
      <button
        type="button"
        className={`tool tool-menu__trigger${active ? " tool--active" : ""}${open ? " tool-menu__trigger--open" : ""}`}
        aria-label={label}
        aria-haspopup="true"
        aria-expanded={open}
        title={label}
        onMouseDown={(e) => e.preventDefault()} // keep editor selection
        onClick={onToggle}
      >
        {trigger}
        <ChevronDownIcon className="tool-menu__caret" size={12} />
      </button>
      {open && (
        <div className="tool-menu__panel">
          {children}
        </div>
      )}
    </div>
  );
}

// Walk up from the selection's $from to the nearest listItem/taskItem ancestor
// (a "focusable" line for the timer's focus slot). Returns its doc position
// (the node itself, for setFocusedLineAt) plus whether it's already focused.
function findFocusableLine(editor: Editor): { pos: number; focused: boolean } | null {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const node = $from.node(d);
    if (node.type.name === "listItem" || node.type.name === "taskItem") {
      return { pos: $from.before(d), focused: node.attrs.focused === true };
    }
  }
  return null;
}

// The reactive per-item active flags Toolbar derives via useEditorState.
interface ActiveState {
  h1: boolean;
  h2: boolean;
  bold: boolean;
  italic: boolean;
  strike: boolean;
  bullet: boolean;
  ordered: boolean;
  task: boolean;
  focusableLine: { pos: number; focused: boolean } | null;
}

type MenuId = "heading" | "style" | "list";

interface ToolbarItemDef {
  id: ToolbarItemId;
  menu: MenuId;
  label: string;
  icon: ReactNode;
  isActive: (a: ActiveState) => boolean;
  run: (c: ChainedCommands) => ChainedCommands;
}

const bulletIcon = <ListIcon size={17} />;

// Single source for the formatting tools: the dropdowns render the un-pinned
// subset, the pinned row renders the pinned subset.
const TOOLBAR_ITEMS: ToolbarItemDef[] = [
  { id: "h1", menu: "heading", label: "Heading 1", icon: <span className="tool__txt">H1</span>, isActive: (a) => a.h1, run: (c) => c.toggleHeading({ level: 1 }) },
  { id: "h2", menu: "heading", label: "Heading 2", icon: <span className="tool__txt">H2</span>, isActive: (a) => a.h2, run: (c) => c.toggleHeading({ level: 2 }) },
  { id: "bold", menu: "style", label: "Bold", icon: <span className="tool__txt" style={{ fontWeight: 700 }}>B</span>, isActive: (a) => a.bold, run: (c) => c.toggleBold() },
  { id: "italic", menu: "style", label: "Italic", icon: <span className="tool__txt" style={{ fontStyle: "italic", fontFamily: "Fraunces, serif" }}>I</span>, isActive: (a) => a.italic, run: (c) => c.toggleItalic() },
  { id: "strike", menu: "style", label: "Strikethrough", icon: <span className="tool__txt" style={{ textDecoration: "line-through" }}>S</span>, isActive: (a) => a.strike, run: (c) => c.toggleStrike() },
  { id: "bullet", menu: "list", label: "Bullet list", icon: bulletIcon, isActive: (a) => a.bullet, run: (c) => c.toggleBulletList() },
  {
    id: "ordered", menu: "list", label: "Numbered list",
    icon: (
      <ListOrderedIcon size={17} />
    ),
    isActive: (a) => a.ordered, run: (c) => c.toggleOrderedList(),
  },
  {
    id: "task", menu: "list", label: "Checklist",
    icon: (
      <ListChecksIcon size={17} />
    ),
    isActive: (a) => a.task, run: (c) => c.toggleTaskList(),
  },
];

// The three dropdown groups, in display order. Trigger visuals unchanged.
const MENUS: { id: MenuId; label: string; trigger: ReactNode }[] = [
  { id: "heading", label: "Heading", trigger: <span className="tool__txt">H</span> },
  { id: "style", label: "Style", trigger: <span className="tool__txt" style={{ fontStyle: "italic", fontFamily: "Fraunces, serif" }}>Aa</span> },
  { id: "list", label: "List", trigger: bulletIcon },
];

function Toolbar({
  editor,
  onFocusLine,
  canFocusLine,
}: {
  editor: Editor | null;
  onFocusLine: (pos: number) => void;
  canFocusLine?: (pos: number) => boolean;
}) {
  // In TipTap v3, useEditor does not re-render on every transaction. Derive the
  // active states reactively so highlights track the cursor (and clear when it
  // leaves formatted text) instead of getting stuck "on" after a command.
  // focusableLine drives the "Focus this line" button: its pos (for the click
  // handler) and whether the cursor is already on the currently-focused line.
  const active = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor
        ? {
            h1: editor.isActive("heading", { level: 1 }),
            h2: editor.isActive("heading", { level: 2 }),
            bold: editor.isActive("bold"),
            italic: editor.isActive("italic"),
            strike: editor.isActive("strike"),
            bullet: editor.isActive("bulletList"),
            ordered: editor.isActive("orderedList"),
            task: editor.isActive("taskList"),
            focusableLine: findFocusableLine(editor),
          }
        : null,
  });

  const [openMenu, setOpenMenu] = useState<MenuId | null>(null);
  const [pinned, setPinned] = useState<ToolbarItemId[]>(getPinned);
  const [pinTarget, setPinTarget] = useState(false);
  const pinDrag = useRef<PinDrag | null>(null);

  useEffect(() => {
    storePinned(pinned);
  }, [pinned]);

  if (!editor || !active) return <div className="toolbar" />;
  const chain = () => editor.chain().focus();
  const closeMenu = () => setOpenMenu(null);

  // Mark the bullet/checklist line the cursor is in as the timer's focus
  // task — same semantics as dragging the line-handle onto the focus slot.
  function focusCurrentLine() {
    if (!editor) return;
    const line = findFocusableLine(editor);
    if (!line) return;
    onFocusLine(line.pos);
  }

  function pinItem(id: ToolbarItemId) {
    setPinned((prev) => {
      const next = prev.filter((p) => p !== id);
      next.push(id);
      // Cap: bump the oldest pin back to its dropdown.
      return next.slice(-MAX_PINS);
    });
  }

  function unpinItem(id: ToolbarItemId) {
    setPinned((prev) => prev.filter((p) => p !== id));
  }

  function onToolbarDragOver(e: DragEvent) {
    if (!pinDrag.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setPinTarget(true);
  }

  function onToolbarDragLeave(e: DragEvent) {
    // dragleave also fires when entering a child button — ignore those.
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setPinTarget(false);
  }

  function onToolbarDrop(e: DragEvent) {
    setPinTarget(false);
    const d = pinDrag.current;
    if (!d) return;
    e.preventDefault();
    d.handled = true;
    if (d.source === "menu") {
      pinItem(d.id);
      closeMenu();
      editor?.commands.focus();
    }
    // source "pinned": dropped back on the row — stays pinned.
  }
  return (
    <div
      className={`toolbar${pinTarget ? " toolbar--pin-target" : ""}`}
      onDragOver={onToolbarDragOver}
      onDragLeave={onToolbarDragLeave}
      onDrop={onToolbarDrop}
    >
      {MENUS.map((menu) => {
        const items = TOOLBAR_ITEMS.filter((i) => i.menu === menu.id && !pinned.includes(i.id));
        if (items.length === 0) return null;
        return (
          <MenuBar
            key={menu.id}
            label={menu.label}
            trigger={menu.trigger}
            active={items.some((i) => i.isActive(active))}
            open={openMenu === menu.id}
            onToggle={() => setOpenMenu((m) => (m === menu.id ? null : menu.id))}
            onClose={closeMenu}
            onUnpinDrop={(id) => {
              // Clear the drop highlight here: unpinning unmounts the dragged
              // button, and WKWebView then never delivers its dragend (whose
              // cleanup would normally clear it).
              setPinTarget(false);
              unpinItem(id);
            }}
            pinDragRef={pinDrag}
          >
            {items.map((item) => (
              <Btn
                key={item.id}
                label={`${item.label} (drag out to pin)`}
                text={item.label}
                active={item.isActive(active)}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(TOOLPIN_MIME, `menu:${item.id}`);
                  e.dataTransfer.effectAllowed = "move";
                  pinDrag.current = { source: "menu", id: item.id, handled: false };
                }}
                onDragEnd={() => {
                  pinDrag.current = null;
                  setPinTarget(false);
                }}
                onClick={() => {
                  item.run(chain()).run();
                  closeMenu();
                }}
              >
                {item.icon}
              </Btn>
            ))}
          </MenuBar>
        );
      })}

      <span className="toolbar__sep" />

      <Btn
        label="Focus this line"
        active={!!active.focusableLine?.focused}
        disabled={!active.focusableLine || canFocusLine?.(active.focusableLine.pos) === false}
        onClick={focusCurrentLine}
      >
        <CrosshairIcon size={17} />
      </Btn>

      {pinned.length > 0 && (
        <>
          <span className="toolbar__sep" />
          {pinned.map((id) => {
            const item = TOOLBAR_ITEMS.find((i) => i.id === id);
            if (!item) return null;
            return (
              <Btn
                key={item.id}
                label={`${item.label} (drag away to unpin)`}
                active={item.isActive(active)}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData(TOOLPIN_MIME, `pinned:${item.id}`);
                  e.dataTransfer.effectAllowed = "move";
                  pinDrag.current = { source: "pinned", id: item.id, handled: false };
                }}
                onDragEnd={() => {
                  const d = pinDrag.current;
                  pinDrag.current = null;
                  setPinTarget(false);
                  // No drop target consumed it -> released off the row -> unpin.
                  if (d && !d.handled) unpinItem(d.id);
                }}
                onClick={() => item.run(chain()).run()}
              >
                {item.icon}
              </Btn>
            );
          })}
        </>
      )}
    </div>
  );
}

export const LINE_DRAG_MIME = "application/x-focusbox-line";

/**
 * Schemes a note link may carry.
 *
 * The `//evil.example/x` case is the one worth spelling out: a protocol-relative URL has
 * no scheme of its own, so it inherits the page's. TipTap's stock `isAllowedUri` lets it
 * through (its `[^a-z]` branch never sees a scheme to reject), and on Windows the app's
 * page is served over `http://tauri.localhost`, so it resolves to plain HTTP.
 */
export function isSafeLinkUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.startsWith("//")) return false;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.\-]*):/.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme === undefined) return true; // bare host: TipTap prefixes defaultProtocol
  return scheme === "http" || scheme === "https" || scheme === "mailto";
}

/**
 * Links that cannot navigate the app's own window.
 *
 * `target` and `rel` are ordinary schema attributes with no custom `parseHTML`, so
 * TipTap's generic `node.getAttribute(name)` rule copies them straight off pasted
 * clipboard HTML and `mergeAttributes` lets them overwrite the safe defaults. Pasting
 * `<a href="…" target="_self" rel="">` therefore yields exactly that anchor, and a left
 * click becomes `window.open(href, "_self")` — an ordinary navigation of the current
 * webview, which Tauri's default navigation handler allows unconditionally. The window is
 * chromeless (no address bar, no back button), and the passphrase that unwraps everything
 * is typed in it, so "session expired, re-enter your sync passphrase" rendered in the
 * app's own frame is a convincing capture. Delivery is easy: a page installs a `copy`
 * handler so copying any innocuous sentence puts the malicious anchor on the clipboard.
 *
 * Pinning both attributes to constants on parse AND render closes it at the source;
 * `openOnClick: false` plus the explicit handler below means no click reaches the
 * browser's own link handling at all; the nav guard in src-tauri/src/lib.rs is the
 * backstop for whatever comes next.
 */
const SafeLink = Link.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      target: {
        default: "_blank",
        parseHTML: () => null,
        renderHTML: () => ({ target: "_blank" }),
      },
      rel: {
        default: "noopener noreferrer nofollow",
        parseHTML: () => null,
        renderHTML: () => ({ rel: "noopener noreferrer nofollow" }),
      },
    };
  },
}).configure({
  openOnClick: false,
  defaultProtocol: "https",
  protocols: ["http", "https", "mailto"],
  isAllowedUri: (url, ctx) => isSafeLinkUrl(url) && ctx.defaultValidate(url),
});

/** Left-click on a note link. In the browser this opens a new tab, as it always has. In
 * the packaged app it does nothing, which is also what it has always done — a `_blank`
 * click is inert there because no `on_new_window` handler is registered. Making it open
 * the system browser would mean widening the Tauri opener scope from the two URLs it
 * allows today to all of http/https, which is a bigger hole than this is a feature. */
function openNoteLink(href: string): void {
  if (!isSafeLinkUrl(href)) return;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return; // relative/!absolute: nothing sensible to open
  }
  if (url.protocol !== "http:" && url.protocol !== "https:" && url.protocol !== "mailto:") return;
  if ("__TAURI_INTERNALS__" in window) return;
  window.open(url.href, "_blank", "noopener,noreferrer");
}

export default function Notes({ doc, onChange, onEditorReady, onLineDragChange, onFocusLine, canFocusLine, focusDone, onExternalApplied, takeRef }: Props) {
  // The notes hold something this version doesn't know: they can be read here, not changed. The
  // editor would open them empty, and the next key press would save that empty page over them.
  const [readOnly, setReadOnly] = useState(false);
  const locked = useRef(false);
  // The doc the editor shows: the last one it was given, or the last one typed in it.
  const shown = useRef<{ editor: Editor; doc: NotesDoc } | null>(null);
  const editor = useEditor({
    extensions: [
      // StarterKit ships a Link extension; replace it wholesale with the hardened one.
      StarterKit.configure({ link: false }),
      SafeLink,
      TaskList,
      StepTaskItem.configure({ nested: true }),
      FocusedLine,
      Placeholder.configure({
        // U+00A0 after each symbol keeps "# heading", "- list", "[] checkbox" on one line.
        // A hyphen can still end a line before a no-break space (UAX #14), so "-" is glued
        // to it with a U+2060 word joiner.
        placeholder:
          "Start writing… #\u00A0heading, -\u2060\u00A0list, []\u00A0checkbox",
      }),
    ],
    content: doc ?? "",
    onUpdate: ({ editor }) => {
      if (locked.current) return;
      const next = editor.getJSON() as NotesDoc;
      shown.current = { editor, doc: next };
      onChange(next);
    },
  });
  const [handleTop, setHandleTop] = useState<number | null>(null);
  const hoveredLi = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  /** Put a doc in the editor now, or its plain words when this version can't show all of it. */
  function show(ed: Editor, next: NotesDoc): boolean {
    const newer = !canShow(ed.schema, next);
    if (!takeDoc(ed, newer ? plainDoc(next) : next)) return false;
    locked.current = newer;
    setReadOnly(newer);
    if (ed.isEditable === newer) ed.setEditable(!newer, false);
    shown.current = { editor: ed, doc: next };
    onExternalApplied?.(next);
    return true;
  }

  // Apply a doc change that didn't come from typing (a finished Focus line, a thought put down,
  // the notes just loaded). Skipped while the editor is focused so we never clobber what the user
  // is typing right now; the callers take the focus away first. Notes from another device or tab
  // don't wait for that: they come in through `takeRef`, before this runs. emitUpdate:false avoids
  // a feedback loop back through onUpdate. A layout effect: nothing can be typed before it.
  useLayoutEffect(() => {
    if (!editor || (shown.current?.editor === editor && shown.current.doc === doc)) return;
    if (locked.current || !canShow(editor.schema, doc)) show(editor, doc);
    else if (applyExternalDoc(editor, doc, (d) => onExternalApplied?.(d as NotesDoc))) shown.current = { editor, doc };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc, editor]);

  useLayoutEffect(() => {
    if (!takeRef) return;
    // Without an editor there is nothing on the screen that could be sent out over it.
    takeRef.current = (next) => !editor || editor.isDestroyed || show(editor, next);
    return () => {
      takeRef.current = null;
    };
  });

  useEffect(() => {
    onEditorReady(readOnly ? null : editor); // read-only: nobody else writes in it either
    return () => onEditorReady(null);
  }, [editor, onEditorReady, readOnly]);

  // Track which draggable line the pointer is over; position the handle beside it.
  function onMouseMove(e: React.MouseEvent) {
    const li = (e.target as HTMLElement).closest?.(
      'ul[data-type="taskList"] > li, ul:not([data-type="taskList"]) > li',
    ) as HTMLElement | null;
    // Exclude ordered lists implicitly (selector matches ULs only).
    if (li && scrollRef.current?.contains(li)) {
      hoveredLi.current = li;
      const box = li.getBoundingClientRect();
      const host = scrollRef.current.getBoundingClientRect();
      setHandleTop(box.top - host.top + scrollRef.current.scrollTop);
    } else {
      if ((e.target as HTMLElement).closest?.(".line-handle")) return;
      hoveredLi.current = null;
      setHandleTop(null);
    }
  }
  function onMouseLeave() {
    hoveredLi.current = null;
    setHandleTop(null);
  }

  function onHandleDragStart(e: React.DragEvent) {
    const li = hoveredLi.current;
    const view = editor?.view;
    if (!li || !view) return;
    // posAtDOM(li, 0) = position at the start of the li's content; the node
    // itself starts one position earlier.
    const pos = view.posAtDOM(li, 0) - 1;
    e.dataTransfer.setData(LINE_DRAG_MIME, String(pos));
    e.dataTransfer.effectAllowed = "copy";
    onLineDragChange?.(true);
  }
  function onHandleDragEnd() {
    onLineDragChange?.(false);
  }

  return (
    <section className={`notes${focusDone ? " notes--focus-done" : ""}`}>
      <Toolbar editor={readOnly ? null : editor} onFocusLine={onFocusLine} canFocusLine={canFocusLine} />
      <div
        className="notes__scroll"
        ref={scrollRef}
        onMouseMove={onMouseMove}
        onMouseLeave={onMouseLeave}
        onScroll={() => {
          hoveredLi.current = null;
          setHandleTop(null);
        }}
      >
        {readOnly && (
          <p className="setting__hint notes__newer" role="status">
            A newer version of Focusbox wrote these notes. You can read them here.{" "}
            {isTauri ? "Update Focusbox to change them." : "Reload this page to change them."}
          </p>
        )}
        <EditorContent
          editor={editor}
          className="notes__editor"
          onClick={(e) => {
            const a = (e.target as HTMLElement).closest?.("a[href]") as HTMLAnchorElement | null;
            if (!a) return;
            // Never let the anchor's own navigation run, whatever its attributes say.
            e.preventDefault();
            openNoteLink(a.getAttribute("href") ?? "");
          }}
        />
        {onLineDragChange && handleTop !== null && (
          <button
            type="button"
            className="line-handle"
            style={{ top: handleTop }}
            aria-label="Drag line to focus"
            title="Drag under the timer to focus on this task"
            draggable
            onDragStart={onHandleDragStart}
            onDragEnd={onHandleDragEnd}
            onMouseDown={(e) => e.preventDefault()} // don't steal editor focus
          >
            ⠿
          </button>
        )}
      </div>
    </section>
  );
}
