import { cleanGeneratedCommitMessage } from './commit-message-agent-output'
import { limitSection, truncateDiffForPrompt } from './commit-message-prompt'

export type CommitMessageDraftContext = {
  branch: string | null
  stagedSummary: string
  stagedPatch: string
  /** Workspace-linked GitHub issue number. Omitted entirely when none resolves. */
  linkedIssue?: number | null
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

/** Strips a sentence's final period, but keeps a path or wildcard such as `./...` or ` ..`. */
export function stripFinalPeriod(line: string): string {
  return line
    .trim()
    .replace(/(?<=[^\s/\\.])\.+$/, '')
    .replace(/^\.+$/, '')
    .trimEnd()
}

export function splitGeneratedCommitMessage(message: string): GeneratedCommitMessage {
  const normalized = cleanGeneratedCommitMessage(message)
  const firstNewline = normalized.indexOf('\n')
  const subjectLine = firstNewline === -1 ? normalized : normalized.slice(0, firstNewline)
  const subject = stripFinalPeriod(subjectLine)
  const body = firstNewline === -1 ? '' : normalized.slice(firstNewline + 1).trim()
  const safeSubject = subject.length > 0 ? subject : 'Update project files'
  return {
    subject: safeSubject,
    body,
    message: body.length > 0 ? `${safeSubject}\n\n${body}` : safeSubject
  }
}
