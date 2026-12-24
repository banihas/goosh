import {
  useEffect,
  useRef,
  useState,
  type ComponentType,
  type KeyboardEvent,
} from 'react';
import type { StudyCodingLanguage } from '../types';
import type { StudyCodeMirrorEditorProps } from './StudyCodeMirrorEditor';

export interface StudyCodeEditorProps {
  value: string;
  onChange: (value: string) => void;
  language: StudyCodingLanguage;
  label: string;
  id?: string;
  compact?: boolean;
}

/**
 * Accessible editor wrapper. The plain textarea renders immediately while the
 * CodeMirror 6 implementation loads, and stays as an automatic fallback if
 * the syntax editor fails; there is no manual editor-mode toggle.
 */
export function StudyCodeEditor({
  value,
  onChange,
  language,
  label,
  id,
  compact = false,
}: StudyCodeEditorProps) {
  const [EditorComponent, setEditorComponent] =
    useState<ComponentType<StudyCodeMirrorEditorProps> | null>(null);
  const [failed, setFailed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let cancelled = false;
    void import('./StudyCodeMirrorEditor')
      .then((module) => {
        if (!cancelled) setEditorComponent(() => module.default);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleTextareaKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Tab' || event.shiftKey) return;
    event.preventDefault();
    const textarea = event.currentTarget;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const next = `${value.slice(0, start)}  ${value.slice(end)}`;
    onChange(next);
    requestAnimationFrame(() => {
      const target = textareaRef.current;
      if (!target) return;
      const cursor = start + 2;
      target.setSelectionRange(cursor, cursor);
    });
  };

  if (failed || !EditorComponent) {
    return (
      <div className={`study-code-editor-field${compact ? ' is-compact' : ''}`}>
        <textarea
          ref={textareaRef}
          id={id}
          className="study-code-textarea"
          aria-label={label}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={handleTextareaKeyDown}
        />
        {failed ? (
          <p className="study-editor-note muted small">
            The syntax editor could not load; using a plain text editor instead.
          </p>
        ) : (
          <p className="study-editor-note muted small" role="status">
            Loading the syntax editor… You can type in the plain editor meanwhile.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className={`study-code-editor-field${compact ? ' is-compact' : ''}`}>
      <div className="study-code-editor-wrap">
        <EditorComponent
          value={value}
          onChange={onChange}
          language={language}
          label={label}
          compact={compact}
        />
      </div>
    </div>
  );
}
