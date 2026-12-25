import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type KeyboardEvent as ReactKeyboardEvent,
  type SetStateAction,
} from 'react';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import type { Document } from '../types';
import {
  buildWikilinkCompletions,
  wikilinkContextAt,
  type WikilinkCompletionItem,
} from '../lib/knowledge/completions';
import { computeMarkdownMask } from '../lib/knowledge/tags';

const editorTheme = EditorView.theme({
  '&': {
    color: 'var(--text)',
    backgroundColor: 'var(--panel)',
    height: '100%',
    minHeight: '280px',
  },
  '.cm-content': {
    fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    fontSize: '14px',
    lineHeight: '1.6',
    caretColor: 'var(--text)',
    padding: '12px 0',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--panel)',
    color: 'var(--muted)',
    borderColor: 'var(--hairline)',
  },
  '.cm-activeLine': { backgroundColor: 'var(--panel-high)' },
  '.cm-activeLineGutter': { backgroundColor: 'var(--panel-high)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': {
    backgroundColor: 'var(--selected)',
  },
  '.cm-cursor': { borderLeftColor: 'var(--text)' },
  '.cm-scroller': {
    fontFamily: 'inherit',
    lineHeight: '1.6',
  },
  '&.cm-focused': {
    outline: '2px solid var(--focus-ring)',
    outlineOffset: '2px',
  },
});

interface CompletionPopup {
  items: WikilinkCompletionItem[];
  activeIndex: number;
  from: number;
  to: number;
}

export function NoteMarkdownEditor({
  value,
  onChange,
  label,
  documents = [],
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  documents?: Document[];
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const documentsRef = useRef(documents);
  const setPopupRef = useRef<Dispatch<SetStateAction<CompletionPopup | null>>>(
    () => undefined,
  );
  valueRef.current = value;
  onChangeRef.current = onChange;
  documentsRef.current = documents;
  const [popup, setPopup] = useState<CompletionPopup | null>(null);
  setPopupRef.current = setPopup;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const recompute = (view: EditorView) => {
      const head = view.state.selection.main.head;
      const doc = view.state.doc.toString();
      const before = doc.slice(0, head);
      if (!wikilinkContextAt(before)) {
        setPopupRef.current(null);
        return;
      }
      const open = before.lastIndexOf('[[');
      const masked = computeMarkdownMask(doc, { maskUrls: false });
      if (open < 0 || masked[open] !== 0) {
        setPopupRef.current(null);
        return;
      }
      const items = buildWikilinkCompletions(documentsRef.current, before);
      if (items.length === 0) {
        setPopupRef.current(null);
        return;
      }
      setPopupRef.current((previous) => {
        if (
          previous &&
          previous.from === open + 2 &&
          previous.to === head &&
          previous.items.length === items.length &&
          previous.items.every(
            (item, index) => item.insertText === items[index].insertText,
          )
        ) {
          return previous;
        }
        return { items, activeIndex: 0, from: open + 2, to: head };
      });
    };

    const view = new EditorView({
      parent: host,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          basicSetup,
          EditorView.lineWrapping,
          keymap.of([indentWithTab]),
          editorTheme,
          EditorView.contentAttributes.of({
            'aria-label': label,
            'aria-multiline': 'true',
            spellcheck: 'true',
          }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) {
              onChangeRef.current(update.state.doc.toString());
            }
            if (update.docChanged || update.selectionSet) {
              recompute(update.view);
            }
          }),
          EditorView.domEventHandlers({
            blur: () => {
              setPopupRef.current(null);
              return false;
            },
          }),
        ],
      }),
    });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, [label]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const head = view.state.selection.main.head;
    const before = view.state.doc.toString().slice(0, head);
    if (!wikilinkContextAt(before)) return;
    const open = before.lastIndexOf('[[');
    if (open < 0) return;
    const items = buildWikilinkCompletions(documents, before);
    setPopup(
      items.length > 0
        ? { items, activeIndex: 0, from: open + 2, to: head }
        : null,
    );
  }, [documents]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (view.state.doc.toString() !== value) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: value },
      });
    }
  }, [value]);

  const applyCompletion = (item: WikilinkCompletionItem) => {
    const view = viewRef.current;
    if (!view || !popup) return;
    const after = view.state.doc.sliceString(
      popup.to,
      Math.min(view.state.doc.length, popup.to + 2),
    );
    const insert = after === ']]' ? item.insertText : `${item.insertText}]]`;
    const cursor = popup.from + insert.length;
    view.dispatch({
      changes: { from: popup.from, to: popup.to, insert },
      selection: { anchor: cursor },
    });
    view.focus();
    setPopup(null);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!popup) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setPopup({
        ...popup,
        activeIndex: (popup.activeIndex + 1) % popup.items.length,
      });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setPopup({
        ...popup,
        activeIndex:
          (popup.activeIndex - 1 + popup.items.length) % popup.items.length,
      });
      return;
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      const item = popup.items[popup.activeIndex];
      if (!item) return;
      event.preventDefault();
      event.stopPropagation();
      applyCompletion(item);
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setPopup(null);
      viewRef.current?.focus();
    }
  };

  return (
    <div className="note-editor-wrap" onKeyDownCapture={onKeyDown}>
      <div ref={hostRef} className="note-editor" />
      {popup ? (
        <div
          className="wikilink-popup"
          role="listbox"
          aria-label="Wikilink suggestions"
        >
          {popup.items.map((item, index) => (
            <button
              key={`${item.kind}:${item.insertText}`}
              type="button"
              role="option"
              aria-selected={index === popup.activeIndex}
              tabIndex={-1}
              className={`wikilink-option${index === popup.activeIndex ? ' is-active' : ''}`}
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setPopup({ ...popup, activeIndex: index })}
              onClick={() => applyCompletion(item)}
            >
              <span className="wikilink-option-label">{item.label}</span>
              {item.detail ? (
                <span className="wikilink-option-detail">{item.detail}</span>
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export default NoteMarkdownEditor;
