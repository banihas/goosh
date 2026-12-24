import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { Figure, StoredChapter, StudyScope, TocEntry } from '../types';
import { useAppStore } from '../state/store';
import { createStudyAttempt } from '../lib/study/grading';
import { getStudyApiKey, hasStudyApiKey } from '../lib/study/credentials';
import { generateStudyAssessment } from '../lib/study/generation';
import { buildStudyContext } from '../lib/study/context';
import {
  findStudyTarget,
  hasPriorStudyMaterial,
  listStudyTargets,
  studyChapterTargetKey,
  studySectionTargetKey,
  type StudyTarget,
} from '../lib/study/targets';
import {
  analyzeStudyContextCode,
  allowedCodingLanguagesForScope,
  getStudyRuntimeCapabilities,
  STUDY_CODING_LANGUAGE_META,
  type StudyRuntimeCapabilities,
} from '../lib/study/coding/languages';
import { studySetupIssue } from '../lib/study/settings';
import { StudyError, studyErrorMessage } from '../lib/study/provider';
import { putAssessment, putAssessmentAttempt } from '../lib/storage';
import { Icon } from './Icons';
import { Modal } from './ui';

const LENGTH_OPTIONS = [5, 8, 10] as const;

export interface StudySetupDialogProps {
  open: boolean;
  onClose: () => void;
  documentId: string;
  contentHash: string;
  chapters: StoredChapter[];
  figures: Figure[];
  chapter: StoredChapter;
  toc?: TocEntry[];
  /** Optional section anchor to select when the dialog opens. */
  initialTargetParagraphId?: string;
  initialScope?: StudyScope;
}

export function StudySetupDialog({
  open,
  onClose,
  documentId,
  contentHash,
  chapters,
  figures,
  chapter,
  toc,
  initialTargetParagraphId,
  initialScope = 'chapter',
}: StudySetupDialogProps) {
  const navigate = useNavigate();
  const [scope, setScope] = useState<StudyScope>(initialScope);
  const [targetKey, setTargetKey] = useState<string>(() =>
    initialTargetParagraphId
      ? studySectionTargetKey(chapter.id, initialTargetParagraphId)
      : studyChapterTargetKey(chapter.id),
  );
  const [questionCount, setQuestionCount] = useState<number>(5);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsSettings, setNeedsSettings] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);
  const [keyPresent, setKeyPresent] = useState<boolean | null>(null);
  const [includeCoding, setIncludeCoding] = useState(true);
  const [capabilities, setCapabilities] =
    useState<StudyRuntimeCapabilities | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const studySettings = useAppStore((s) => s.settings.study);
  const pauseNarration = useAppStore((s) => s.pauseNarration);
  const targets = useMemo(
    () => listStudyTargets(chapters, toc),
    [chapters, toc],
  );
  const chapterTargets = useMemo(
    () => targets.filter((target) => target.kind === 'chapter'),
    [targets],
  );
  const selectedTarget: StudyTarget | null =
    targets.find((target) => target.key === targetKey) ??
    findStudyTarget(
      targets,
      chapter.id,
      initialTargetParagraphId,
    ) ??
    findStudyTarget(targets, chapter.id) ??
    null;
  const studyableChapter = selectedTarget !== null;
  const isSectionTarget = selectedTarget?.kind === 'section';
  const targetChapterTitle =
    selectedTarget?.chapterTitle ?? chapter.title;
  const targetTitle = selectedTarget?.title ?? chapter.title;
  const hasPriorChapters = selectedTarget
    ? hasPriorStudyMaterial(chapters, selectedTarget, toc)
    : false;
  const codeAnalysis = useMemo(() => {
    try {
      const context = buildStudyContext({
        chapters,
        figures,
        toc,
        targetChapterId: selectedTarget?.chapterId ?? chapter.id,
        targetParagraphId:
          selectedTarget?.kind === 'section'
            ? selectedTarget.paragraphId
            : undefined,
        targetTitle:
          selectedTarget?.kind === 'section'
            ? selectedTarget.title
            : undefined,
        scope,
      });
      return analyzeStudyContextCode(context);
    } catch {
      return { hasCode: false, detectedLanguages: [], codeItemCount: 0 };
    }
  }, [chapters, figures, toc, chapter.id, selectedTarget, scope]);
  const scopeHasCode = codeAnalysis.hasCode;
  const allowedForScope = capabilities
    ? allowedCodingLanguagesForScope(
        capabilities.availableLanguages,
        codeAnalysis,
      )
    : [];
  const hasUnsupportedCodeLanguage =
    scopeHasCode &&
    codeAnalysis.detectedLanguages.length > 0 &&
    capabilities !== null &&
    allowedForScope.length === 0;

  useEffect(() => {
    if (!open) return;
    const nextTargetKey = initialTargetParagraphId
      ? studySectionTargetKey(chapter.id, initialTargetParagraphId)
      : studyChapterTargetKey(chapter.id);
    setTargetKey(nextTargetKey);
    const nextTarget = targets.find((target) => target.key === nextTargetKey);
    setScope(
      initialScope === 'upToChapter' &&
        nextTarget &&
        !hasPriorStudyMaterial(chapters, nextTarget, toc)
        ? 'chapter'
        : initialScope,
    );
    setQuestionCount(5);
    setIncludeCoding(true);
    setError(null);
    setNeedsSettings(false);
    setStatusNote(null);
  }, [
    open,
    initialScope,
    chapter.id,
    initialTargetParagraphId,
    chapters,
    targets,
    toc,
  ]);

  useEffect(() => {
    if (!open) return;
    if (scope === 'upToChapter' && !hasPriorChapters) {
      setScope('chapter');
    }
  }, [open, scope, hasPriorChapters, targetKey]);

  useEffect(() => {
    if (!open) return;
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
  }, [open]);

  useEffect(() => {
    if (!open) return;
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
  }, [open, studySettings.providerBaseUrl, studySettings.model]);

  useEffect(
    () => () => {
      abortRef.current?.abort();
    },
    [],
  );

  const issue =
    keyPresent === null ? null : studySetupIssue(studySettings, keyPresent);
  const ready = keyPresent !== null && !issue;

  const cancelGeneration = () => {
    abortRef.current?.abort();
  };

  const closeSetup = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setLoading(false);
    setError(null);
    setNeedsSettings(false);
    setStatusNote(null);
    onClose();
  };

  const startCheck = async () => {
    if (loading) return;
    if (!studyableChapter || !selectedTarget) {
      setError(
        'Front matter is not studyable. Open a chapter to start a check.',
      );
      return;
    }
    if (scope === 'upToChapter' && !hasPriorChapters) {
      setScope('chapter');
      return;
    }
    const currentSettings = useAppStore.getState().settings.study;
    const apiKey = await getStudyApiKey();
    const settingsIssue = studySetupIssue(currentSettings, Boolean(apiKey));
    if (!apiKey || settingsIssue) {
      setKeyPresent(Boolean(apiKey));
      setError(
        settingsIssue ??
          'Add an API key in Settings → Study to write questions.',
      );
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
        documentId,
        contentHash,
        chapters,
        figures,
        toc,
        targetChapterId: selectedTarget.chapterId,
        targetParagraphId:
          selectedTarget.kind === 'section'
            ? selectedTarget.paragraphId
            : undefined,
        targetTitle:
          selectedTarget.kind === 'section'
            ? selectedTarget.title
            : undefined,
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
      closeSetup();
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
    <Modal open={open} onClose={closeSetup} title="Chapter check">
      <div className="study-setup">
        <p className="study-setup-summary">
          {scope === 'chapter'
            ? isSectionTarget
              ? `Questions on the section “${targetTitle}” in “${targetChapterTitle}” only.`
              : `Questions on “${targetTitle}” only.`
            : isSectionTarget
              ? `Questions on every chapter up to and including the section “${targetTitle}” in “${targetChapterTitle}”. Material is chosen from across those chapters to fit the length limit.`
              : `Questions on every chapter up to and including “${targetTitle}”. Material is chosen from across those chapters to fit the length limit.`}
        </p>
        <p className="muted small study-setup-provider">
          Questions are written by your configured Study LLM provider
          {studySettings.model ? ` (${studySettings.model})` : ''} at{' '}
          {studySettings.providerBaseUrl}. No offline question bank is used.
        </p>
        {!studyableChapter ? (
          <p className="study-setup-issue" role="status">
            Front matter is not studyable. Open a chapter to start a check.
          </p>
        ) : null}

        <fieldset className="study-setup-group" disabled={loading}>
          <legend>Study target</legend>
          <label className="study-target-field">
            <span className="muted small">Chapter or section</span>
            <select
              className="study-target-select"
              value={selectedTarget?.key ?? ''}
              disabled={loading || targets.length === 0}
              onChange={(event) => setTargetKey(event.target.value)}
            >
              {chapterTargets.map((chapterTarget) => (
                <optgroup
                  key={chapterTarget.chapterId}
                  label={chapterTarget.chapterTitle}
                >
                  <option value={chapterTarget.key}>
                    Whole chapter — {chapterTarget.title}
                  </option>
                  {targets
                    .filter(
                      (candidate) =>
                        candidate.kind === 'section' &&
                        candidate.chapterId === chapterTarget.chapterId,
                    )
                    .map((section) => (
                      <option key={section.key} value={section.key}>
                        {`${'— '.repeat(Math.min(section.depth, 4))}${section.title}`}
                      </option>
                    ))}
                </optgroup>
              ))}
            </select>
          </label>
        </fieldset>

        <fieldset className="study-setup-group" disabled={loading}>
          <legend>What should the questions cover?</legend>
          <div className="study-choice-row">
            <button
              type="button"
              className="study-choice"
              aria-pressed={scope === 'chapter'}
              onClick={() => setScope('chapter')}
            >
              <strong>
                {isSectionTarget ? 'Just this section' : 'This chapter'}
              </strong>
              <span>
                {isSectionTarget
                  ? `Just the section “${targetTitle}” in “${targetChapterTitle}”.`
                  : `Just “${targetTitle}”.`}
              </span>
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
                  ? isSectionTarget
                    ? `Everything through “${targetTitle}” and earlier sections.`
                    : `“${targetTitle}” and earlier study material.`
                  : 'No earlier study material yet.'}
              </span>
            </button>
          </div>
          {!hasPriorChapters ? (
            <p className="muted small">
              This is the first studyable chapter, so there is no earlier material yet.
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
                  Prioritize hands-on coding when this material contains code.
                  Coding exercises appear first and fill at least half the check.
                </span>
              </span>
            </label>
            {includeCoding ? (
              <p className="muted small study-setup-runner-note">
                {capabilities
                  ? allowedForScope.length > 0
                    ? `Code runs locally on this device with: ${allowedForScope
                        .map(
                          (language) =>
                            STUDY_CODING_LANGUAGE_META[language].label,
                        )
                        .join(', ')}. The configured Study LLM provider is used only to write questions.`
                    : hasUnsupportedCodeLanguage
                      ? 'This build has no local runner for the material’s code, so questions stay objective. The configured Study LLM provider is used only to write questions.'
                      : `No local coding language was identified in the material, so questions stay objective. The configured Study LLM provider is used only to write questions.`
                  : 'Checking which local code runners are available…'}
              </p>
            ) : null}
            {includeCoding && hasUnsupportedCodeLanguage ? (
              <p className="study-setup-issue" role="status">
                This material appears to use{' '}
                {codeAnalysis.detectedLanguages
                  .map(
                    (language) => STUDY_CODING_LANGUAGE_META[language].label,
                  )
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
              disabled={!ready || !studyableChapter}
              onClick={() => void startCheck()}
            >
              Start check
              <Icon name="forward" size={16} />
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
