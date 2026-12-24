import type {
  StudyFeedbackVerdict,
  StudyQuestionType,
  StudyScope,
} from '../../types';

export function studyScopeLabel(
  scope: StudyScope,
  options: { section?: boolean } = {},
): string {
  if (options.section) {
    return scope === 'chapter' ? 'This section' : 'Everything up to here';
  }
  return scope === 'chapter' ? 'This chapter' : 'Everything up to here';
}

export function studyQuestionTypeLabel(type: StudyQuestionType): string {
  if (type === 'multiple-choice') return 'Multiple choice';
  if (type === 'true-false') return 'True or false';
  if (type === 'short-answer') return 'Short answer';
  if (type === 'long-answer') return 'Long answer';
  return 'Hands-on coding';
}

export function studyVerdictLabel(verdict: StudyFeedbackVerdict): string {
  if (verdict === 'strong') return 'Strong answer';
  if (verdict === 'partial') return 'Partly there';
  return 'Needs another look';
}
