import { useEffect, useRef, useState } from 'react';
import { basicSetup } from 'codemirror';
import { indentWithTab } from '@codemirror/commands';
import { EditorState, StateEffect, StateField } from '@codemirror/state';
import {
  Decoration,
  EditorView,
  keymap,
  WidgetType,
  type DecorationSet,
} from '@codemirror/view';
import { yCollab } from 'y-codemirror.next';
import type { SharedNoteSession } from '../lib/collab/session';
import type { SharedPresenceParticipant } from '../lib/collab/types';

export interface SharedSelectionInfo {
  anchor: number;
  head: number;
  line: number;
  selectedText: string;
}

const setRemoteCursors = StateEffect.define<SharedPresenceParticipant[]>();

class RemoteCaretWidget extends WidgetType {
  constructor(
    private readonly name: string,
    private readonly color: string,
  ) {
    super();
  }

  toDOM(): HTMLElement {
    const caret = document.createElement('span');
    caret.className = 'cm-shared-caret';
    caret.style.setProperty('--presence-color', this.color);
    const label = document.createElement('span');
    label.className = 'cm-shared-caret-label';
    label.textContent = this.name;
    caret.appendChild(label);
    return caret;
  }

  eq(other: RemoteCaretWidget): boolean {
    return other.name === this.name && other.color === this.color;
  }

  ignoreEvent(): boolean {
    return true;
  }
}

function remoteCursorDecorations(
  state: EditorState,
  participants: SharedPresenceParticipant[],
): DecorationSet {
  const ranges: ReturnType<typeof Decoration.mark.prototype.range>[] = [];
  const length = state.doc.length;
  for (const participant of participants) {
    if (!participant.cursor) continue;
    const anchor = Math.max(0, Math.min(length, participant.cursor.anchor));
    const head = Math.max(0, Math.min(length, participant.cursor.head));
    const start = Math.min(anchor, head);
    const end = Math.max(anchor, head);
    const style = `--presence-color: ${participant.color}`;
    if (end > start) {
      ranges.push(
        Decoration.mark({
          class: 'cm-shared-selection',
          attributes: { style },
        }).range(start, end),
      );
    }
    ranges.push(
      Decoration.widget({
        widget: new RemoteCaretWidget(participant.displayName, participant.color),
        side: head >= anchor ? 1 : -1,
      }).range(head),
    );
  }
  return Decoration.set(ranges, true);
}

const remoteCursorsField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decorations, transaction) {
    let next = decorations.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setRemoteCursors)) {
        next = remoteCursorDecorations(transaction.state, effect.value);
      }
    }
    return next;
  },
  provide: (field) => EditorView.decorations.from(field),
});

const editorTheme = EditorView.theme({
  '&': {
    color: 'var(--text)',
    backgroundColor: 'var(--panel)',
    height: '100%',
    minHeight: '320px',
  },
  '.cm-content': {
    fontFamily: 'var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace)',
    fontSize: '14px',
    lineHeight: '1.65',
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
  '.cm-scroller': { fontFamily: 'inherit', lineHeight: '1.65' },
  '&.cm-focused': { outline: 'none' },
});

export function SharedNoteEditor({
  session,
  canEdit,
  label,
  participants,
  onSelectionChange,
}: {
  session: SharedNoteSession;
  canEdit: boolean;
  label: string;
  participants: SharedPresenceParticipant[];
  onSelectionChange?: (info: SharedSelectionInfo) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onSelectionRef = useRef(onSelectionChange);
  onSelectionRef.current = onSelectionChange;
  const [viewReady, setViewReady] = useState(false);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: session.ytext.toString(),
      extensions: [
        basicSetup,
        EditorView.lineWrapping,
        keymap.of([indentWithTab]),
        editorTheme,
        EditorState.readOnly.of(!canEdit),
        EditorView.editable.of(canEdit),
        yCollab(session.ytext, undefined),
        remoteCursorsField,
        EditorView.contentAttributes.of({
          'aria-label': label,
          'aria-multiline': 'true',
          'aria-readonly': canEdit ? 'false' : 'true',
          spellcheck: 'true',
        }),
        EditorView.updateListener.of((update) => {
          if (update.selectionSet || update.docChanged) {
            const selection = update.state.selection.main;
            onSelectionRef.current?.({
              anchor: selection.anchor,
              head: selection.head,
              line: update.state.doc.lineAt(selection.head).number,
              selectedText: update.state.doc.sliceString(selection.from, selection.to),
            });
          }
        }),
      ],
    });
    const view = new EditorView({ parent: host, state });
    viewRef.current = view;
    const initial = view.state.selection.main;
    onSelectionRef.current?.({
      anchor: initial.anchor,
      head: initial.head,
      line: view.state.doc.lineAt(initial.head).number,
      selectedText: view.state.doc.sliceString(initial.from, initial.to),
    });
    setViewReady(true);
    return () => {
      view.destroy();
      viewRef.current = null;
      setViewReady(false);
    };
  }, [session, canEdit, label]);

  useEffect(() => {
    const view = viewRef.current;
    if (!viewReady || !view) return;
    view.dispatch({ effects: setRemoteCursors.of(participants) });
  }, [participants, viewReady]);

  return <div ref={hostRef} className="note-editor shared-note-editor" />;
}

export default SharedNoteEditor;
