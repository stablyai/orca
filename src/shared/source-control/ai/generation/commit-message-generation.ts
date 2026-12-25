import { iterateNulDelimitedFields } from '../../../git/commands/nul-delimited-fields'
import { sliceAtCodeUnitLimit } from '../../../text/surrogate-safe-text-slice'
import { cleanGeneratedCommitMessage } from './commit-message-agent-output'
import { limitSection, truncateDiffForPrompt } from './commit-message-prompt'

export const COMMIT_HISTORY_MAX_COMMITS = 15
// Leaves room under Windows' 30K argv cap alongside staged files and diff budgets.
const COMMIT_HISTORY_MAX_CHARS = 4_000
const COMMIT_HISTORY_SEPARATOR = '\n\n---\n\n'
const COMMIT_HISTORY_ELLIPSIS = '...'

export type CommitMessageDraftContext = {
  branch: string | null
  stagedSummary: string
  stagedPatch: string
  /** Recent commit messages (subject and body) from HEAD, newest first. Omitted when the template does not reference {commitHistory}. */
  commitHistory?: string
  /** Workspace-linked GitHub issue number. Omitted entirely when none resolves. */
  linkedIssue?: number | null
}

/** Parse `git log --format=%B -z` output into bounded, newest-first commit messages. */
export function formatCommitHistoryFromGitLog(rawNulDelimitedLog: string): string {
  const kept: string[] = []
  let totalChars = 0
  for (const rawRecord of iterateNulDelimitedFields(rawNulDelimitedLog)) {
    const normalized = rawRecord.replace(/\r\n?/g, '\n').trim()
    if (!normalized) {
      continue
    }
    if (kept.length === 0) {
      if (normalized.length > COMMIT_HISTORY_MAX_CHARS) {
        const cut = sliceAtCodeUnitLimit(
          normalized,
          COMMIT_HISTORY_MAX_CHARS - COMMIT_HISTORY_ELLIPSIS.length
        )
        return `${cut.trimEnd()}${COMMIT_HISTORY_ELLIPSIS}`
      }
      kept.push(normalized)
      totalChars = normalized.length
      continue
    }
    const addedLength = COMMIT_HISTORY_SEPARATOR.length + normalized.length
    if (totalChars + addedLength > COMMIT_HISTORY_MAX_CHARS) {
      break
    }
    kept.push(normalized)
    totalChars += addedLength
  }
  return kept.join(COMMIT_HISTORY_SEPARATOR)
}

type GeneratedCommitMessage = {
  subject: string
  body: string
  message: string
}

export function buildCommitMessagePrompt(
  context: CommitMessageDraftContext,
  customPrompt: string,
  diffBudget?: number
): string {
  // Oversized patches are omitted; use the file summary and tell the agent why.
  const patch = context.stagedPatch.trim()
    ? truncateDiffForPrompt(context.stagedPatch, diffBudget)
    : '(diff omitted — too large to read; infer the change from the staged file list above)'
  const base = [
    'You are generating a single git commit message.',
    'Return only the commit message text. Do not include a preamble, quotes, or code fences.',
    '',
    'Rules:',
    '- First line: imperative mood, <= 72 chars, no trailing period.',
    '- Optional body: blank line, then short wrapped bullet points or prose explaining WHY.',
    '- Capture the primary user-visible or developer-visible change.',
    '- Use only the staged changes below as context.',
    '- Do not include "Co-authored-by" or other git trailers.',
    '',
    `Branch: ${context.branch ?? '(detached)'}`,
    '',
    'Staged files:',
    limitSection(context.stagedSummary, 6_000),
    '',
    'Staged patch:',
    '```diff',
    patch,
    '```'
  ].join('\n')

  const trimmedPrompt = customPrompt.trim()
  if (!trimmedPrompt) {
    return base
  }
  return [base, '', 'Additional user prompt:', limitSection(trimmedPrompt, 4_000)].join('\n')
}

export function splitGeneratedCommitMessage(message: string): GeneratedCommitMessage {
  const normalized = cleanGeneratedCommitMessage(message)
  const firstNewline = normalized.indexOf('\n')
  const subjectLine = firstNewline === -1 ? normalized : normalized.slice(0, firstNewline)
  const subject = subjectLine.trim().replace(/[.]+$/g, '').trimEnd()
  const body = firstNewline === -1 ? '' : normalized.slice(firstNewline + 1).trim()
  const safeSubject = subject.length > 0 ? subject : 'Update project files'
  return {
    subject: safeSubject,
    body,
    message: body.length > 0 ? `${safeSubject}\n\n${body}` : safeSubject
  }
}
