import type { EntitlementSummary } from '../sync/entitlement';
import type { RagCitation } from './types';

export interface AskAvailabilityInput {
  configured: boolean;
  hostedCloud: boolean;
  askSelfHosted: boolean;
  signedIn: boolean;
  entitlement: EntitlementSummary | null;
}

/** Ask requires a configured Supabase backend. Hosted builds require a signed-in
 * account with an active Ask entitlement; self-hosted builds require the
 * operator's VITE_GOOSH_ASK_ENABLED flag plus a signed-in account (the edge
 * functions authenticate the Supabase JWT). Pure local builds stay hidden. */
export function askAvailable(input: AskAvailabilityInput): boolean {
  if (!input.configured || !input.signedIn) return false;
  if (input.hostedCloud) return input.entitlement?.askEnabled === true;
  return input.askSelfHosted;
}

export function askNavigationVisible(input: {
  configured: boolean;
  hostedCloud: boolean;
  askSelfHosted: boolean;
}): boolean {
  if (!input.configured) return false;
  return input.hostedCloud || input.askSelfHosted;
}

export interface AnswerSegment {
  type: 'text' | 'citation';
  text: string;
  citation?: RagCitation;
}

/** Splits an answer into plain-text and clickable [n] citation segments.
 * Unknown or out-of-range markers remain plain text. */
export function splitAnswerCitations(
  answer: string,
  citations: RagCitation[],
): AnswerSegment[] {
  const byNumber = new Map(citations.map((citation) => [citation.number, citation]));
  const segments: AnswerSegment[] = [];
  const pattern = /\[(\d{1,3})\]/g;
  let cursor = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(answer)) !== null) {
    const citation = byNumber.get(Number(match[1]));
    if (!citation) continue;
    if (match.index > cursor) {
      segments.push({ type: 'text', text: answer.slice(cursor, match.index) });
    }
    segments.push({
      type: 'citation',
      text: `[${citation.number}]`,
      citation,
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < answer.length) {
    segments.push({ type: 'text', text: answer.slice(cursor) });
  }
  return segments;
}
