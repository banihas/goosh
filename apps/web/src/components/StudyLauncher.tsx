import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Figure, StoredChapter, StudyScope } from '../types';
import { useAppStore } from '../state/store';
import {
  createStudyAttempt,
} from '../lib/study/grading';
import { hasStudyApiKey, getStudyApiKey } from '../lib/study/credentials';
import { generateStudyAssessment } from '../lib/study/generation';
import { buildStudyContext } from '../lib/study/context';
import {
  analyzeStudyContextCode,
  getStudyRuntimeCapabilities,
  allowedCodingLanguagesForScope,
  STUDY_CODING_LANGUAGE_META,
  type StudyRuntimeCapabilities,
} from '../lib/study/coding/languages';
import { studySetupIssue } from '../lib/study/settings';
import {
  StudyError,
  studyErrorMessage,
} from '../lib/study/provider';
import { putAssessment, putAssessmentAttempt } from '../lib/storage';
import { Icon } from './Icons';
import { Modal } from './ui';

const LENGTH_OPTIONS = [5, 8, 10] as const;

function runtimeCapabilitiesLabel(capabilities: StudyRuntimeCapabilities): string {
  const labels = capabilities.availableLanguages.map(
    (language) => STUDY_CODING_LANGUAGE_META[language].label,
  );
  return labels.length > 0 ? labels.join(', ') : 'no installed code runtimes';
}

export interface StudyLauncherProps {
  bookId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  chapter: StoredChapter;
}

export function StudyLauncher({
  bookId,
  contentHash,
  chapters,
  figures,
  chapter,
}: StudyLauncherProps) {
  const navigate = useNavigate();
  const titleId = useId();
  const [setupOpen, setSetupOpen] = useState(false);
  const [scope, setScope] = useState<StudyScope>('chapter');
  const [questionCount, setQuestionCount] = useState<number>(5);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSettings, setNeedsSettings] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [keyPresent, setKeyPresent] = useState<boolean | null>(null);
  const [includeCoding, setIncludeCoding] = useState(true);
  const [capabilities, setCapabilities] = useState<StudyRuntimeCapabilities | null>(
    null,
  );
  const abortRef = useRef<AbortController | null>(null);

  const studySettings = useAppStore((s) => s.settings.study);
  const pauseNarration = useAppStore((s) => s.pauseNarration);
   const chapterIndex = chapters.findIndex((item) => item.id === chapter.id);
   const hasPriorChapters = chapterIndex > 0;
   const codeAnalysis = useMemo(() => {
     try {
       const context = buildStudyContext({
         chapters,
         figures,
         targetChapterId: chapter.id,
         scope,
       });
       return analyzeStudyContextCode(context);
     } catch {
       return { hasCode: false, detectedLanguages: [], codeItemCount: 0 };
     }
   }, [chapters, figures, chapter.id, scope]);
   const scopeHasCode = codeAnalysis.hasCode;
   const allowedForScope = capabilities
     ? allowedCodingLanguagesForScope(capabilities.availableLanguages, codeAnalysis)
     : [];
   const hasUnsupportedCodeLanguage =
     scopeHasCode &&
     codeAnalysis.detectedLanguages.length > 0 &&
     capabilities !== null &&
     allowedForScope.length === 0;

   useEffect(() => {
     if (!setupOpen) return;
     let cancelled = false;
     setCapabilities(null);
     void getStudyRuntimeCapabilities()
       .then((result) => {
         if (!cancelled) setCapabilities(result);
       })
       .catch(() => {
         if (!cancelled) setCapabilities(null);
       });
     return () => {
       cancelled = true;
     };
   }, [setupOpen]);

  useEffect(() => {
    let cancelled = false;
    void hasStudyApiKey()
      .then((present) => {
        if (!cancelled) setKeyPresent(present);
      })
      .catch(() => {
        if (!cancelled) setKeyPresent(false);
      });
    return () => {
      cancelled = true;
    };
  }, [setupOpen, studySettings.providerBaseUrl, studySettings.model]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const issue =
    keyPresent === null ? null : studySetupIssue(studySettings, keyPresent);
  const ready = keyPresent !== null && !issue;

   const openSetup = (nextScope: StudyScope) => {
     setScope(nextScope === 'upToChapter' && !hasPriorChapters ? 'chapter' : nextScope);
     setQuestionCount(5);
     setIncludeCoding(true);
     setError(null);
     setNeedsSettings(false);
     setStatusNote(null);
     setSetupOpen(true);
   };

  const cancelGeneration = () => {
    abortRef.current?.abort();
  };

  const closeSetup = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setSetupOpen(false);
    setError(null);
    setNeedsSettings(false);
  };

  const startCheck = async () => {
    if (loading) return;
    if (scope === 'upToChapter' && !hasPriorChapters) {
      setScope('chapter');
      return;
    }
    const currentSettings = useAppStore.getState().settings.study;
    const apiKey = await getStudyApiKey();
    const settingsIssue = studySetupIssue(currentSettings, Boolean(apiKey));
    if (!apiKey || settingsIssue) {
      setKeyPresent(Boolean(apiKey));
      setError(settingsIssue ?? 'Add an API key in Settings → Study to write questions.');
      setNeedsSettings(true);
      return;
    }

    setLoading(true);
    setError(null);
    setNeedsSettings(false);
    setStatusNote(null);
    pauseNarration();

     const controller = new AbortController();
     abortRef.current = controller;
     try {
       const runtimeCapabilities =
         capabilities ?? (await getStudyRuntimeCapabilities());
       if (controller.signal.aborted) return;
       setCapabilities(runtimeCapabilities);
       const codingEnabled = scopeHasCode && includeCoding;
       const assessment = await generateStudyAssessment({
         bookId,
         contentHash,
         chapters,
         figures,
         targetChapterId: chapter.id,
         scope,
         count: questionCount,
         settings: currentSettings,
         apiKey,
         includeCoding: codingEnabled,
         availableLanguages: runtimeCapabilities.availableLanguages,
         signal: controller.signal,
       });
      if (controller.signal.aborted) {
        setStatusNote('Check cancelled.');
        return;
      }
      const attempt = createStudyAttempt(assessment, { now: Date.now() });
      await putAssessment(assessment);
      await putAssessmentAttempt(attempt);
      abortRef.current = null;
      setLoading(false);
      setSetupOpen(false);
      navigate(`/study/${assessment.id}`);
    } catch (caught) {
      if (caught instanceof StudyError && caught.code === 'cancelled') {
        setStatusNote('Check cancelled.');
      } else {
        setError(studyErrorMessage(caught));
        setNeedsSettings(
          caught instanceof StudyError &&
            (caught.code === 'missing-key' ||
              caught.code === 'invalid-config' ||
              caught.code === 'unauthorized'),
        );
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  };

  return (
    <>
      <section className="study-check-card" aria-labelledby={titleId}>
        <div className="study-check-copy">
          <p className="study-eyebrow">Chapter check</p>
          <h2 id={titleId}>Check yourself</h2>
          <p>
            Answer a few questions on what you just read. Questions are written
            from the book and stay on this device.
          </p>
        </div>
        <div className="study-check-actions">
          <button
            type="button"
            className="btn btn-tonal btn-sm"
            onClick={() => openSetup('chapter')}
          >
            This chapter
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={!hasPriorChapters}
            aria-describedby={!hasPriorChapters ? `${titleId}-first` : undefined}
            onClick={() => openSetup('upToChapter')}
          >
            Everything up to here
          </button>
        </div>
        {!hasPriorChapters ? (
          <p id={`${titleId}-first`} className="study-check-note">
            This is the first chapter, so there is no earlier material yet.
          </p>
        ) : null}
      </section>

      <Modal open={setupOpen} onClose={closeSetup} title="Chapter check">
        <div className="study-setup">
          <p className="study-setup-summary">
            {scope === 'chapter'
              ? `Questions on “${chapter.title}”.`
              : `Questions on “${chapter.title}” and the chapters before it. Earlier material is trimmed to fit the question limit.`}
          </p>

          <fieldset className="study-setup-group" disabled={loading}>
            <legend>What should the questions cover?</legend>
            <div className="study-choice-row">
              <button
                type="button"
                className="study-choice"
                aria-pressed={scope === 'chapter'}
                onClick={() => setScope('chapter')}
              >
                <strong>This chapter</strong>
                <span>Just the chapter you are reading.</span>
              </button>
              <button
                type="button"
                className="study-choice"
                aria-pressed={scope === 'upToChapter'}
                disabled={!hasPriorChapters}
                onClick={() => setScope('upToChapter')}
              >
                <strong>Everything up to here</strong>
                <span>
                  {hasPriorChapters
                    ? 'This chapter and earlier ones.'
                    : 'No earlier chapter yet.'}
                </span>
              </button>
            </div>
            {!hasPriorChapters ? (
              <p className="muted small">
                You are in the first chapter, so there is no earlier material yet.
              </p>
            ) : null}
          </fieldset>

           <fieldset className="study-setup-group" disabled={loading}>
             <legend>How many questions?</legend>
             <div className="study-length-row">
               {LENGTH_OPTIONS.map((option) => (
                 <button
                   key={option}
                   type="button"
                   className="study-length"
                   aria-pressed={questionCount === option}
                   onClick={() => setQuestionCount(option)}
                 >
                   {option}
                 </button>
               ))}
             </div>
           </fieldset>

           {scopeHasCode ? (
             <fieldset className="study-setup-group" disabled={loading}>
               <legend>Hands-on practice</legend>
               <label className="study-coding-toggle">
                 <input
                   type="checkbox"
                   checked={includeCoding}
                   onChange={(event) => setIncludeCoding(event.target.checked)}
                 />
                 <span>
                   <strong>Include hands-on coding</strong>
                   <span className="study-coding-toggle-hint">
                     Mix a small coding exercise into the check when this
                     material contains code.
                   </span>
                 </span>
               </label>
               {includeCoding ? (
                 <p className="muted small study-setup-runner-note">
                   {capabilities
                     ? `Code runs locally on this device with: ${
                         allowedForScope.length > 0
                           ? allowedForScope
                               .map(
                                 (language) =>
                                   STUDY_CODING_LANGUAGE_META[language].label,
                               )
                               .join(', ')
                           : runtimeCapabilitiesLabel(capabilities)
                       }. The provider is used only to write questions.`
                     : 'Checking which local code runners are available…'}
                 </p>
               ) : null}
               {includeCoding && hasUnsupportedCodeLanguage ? (
                 <p className="study-setup-issue" role="status">
                   This material appears to use{' '}
                   {codeAnalysis.detectedLanguages
                     .map((language) => STUDY_CODING_LANGUAGE_META[language].label)
                     .join(', ')}
                   , which this build cannot run locally. Questions will stay
                   objective unless a matching toolchain is available.
                 </p>
               ) : null}
             </fieldset>
           ) : null}

          {issue ? (
            <div className="study-setup-issue" role="status">
              <p>{issue}</p>
              <Link
                to="/settings?section=study"
                className="btn btn-tonal btn-sm"
                onClick={closeSetup}
              >
                Open Settings → Study
              </Link>
            </div>
          ) : null}

          {error ? (
            <div className="study-error" role="alert">
              <p>{error}</p>
              {needsSettings ? (
                <Link
                  to="/settings?section=study"
                  className="btn btn-tonal btn-sm"
                  onClick={closeSetup}
                >
                  Open Settings → Study
                </Link>
              ) : null}
            </div>
          ) : null}

          {statusNote && !loading ? (
            <p className="study-message" role="status" aria-live="polite">
              {statusNote}
            </p>
          ) : null}

          {loading ? (
            <div className="study-loading" role="status" aria-live="polite">
              <p>
                <strong>Writing your questions…</strong>
              </p>
              <p className="muted small">
                This usually takes a few seconds. You can cancel while it works.
              </p>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={cancelGeneration}
              >
                Cancel
              </button>
            </div>
          ) : (
            <div className="modal-actions">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={closeSetup}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!ready}
                onClick={() => void startCheck()}
              >
                Start check
                <Icon name="forward" size={16} />
              </button>
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}
