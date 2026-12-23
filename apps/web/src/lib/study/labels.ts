import type { StudyFeedbackVerdict, StudyScope } from '../../types';

export function studyScopeLabel(scope: StudyScope): string {
  return scope === 'chapter' ? 'This chapter' : 'Everything up to here';
}

export function studyVerdictLabel(verdict: StudyFeedbackVerdict): string {
  if (verdict === 'strong') return 'Strong answer';
  if (verdict === 'partial') return 'Partly there';
  return 'Needs another look';
}
