import { aiReviewRangeLabel, type AiReviewRange } from './ai-review-types'

export const AI_REVIEW_PATCH_BYTE_BUDGET = 200_000

/** Placeholders: {{range}}, {{files}}, {{untracked}}, {{patch}}. */
export const DEFAULT_AI_REVIEW_PROMPT_TEMPLATE = `You are reviewing code changes in this repository ({{range}}).
Read any file in the working tree you need for context. Do not edit files or run commands that change anything.

Report real problems only: bugs, security issues, data loss, races, broken edge cases, missing error handling, and changes that break callers. Skip style preferences and praise.

Changed files:
{{files}}
{{untracked}}
Patch:
{{patch}}

Answer with JSON only, no prose and no code fence: an array of findings, [] when there is nothing to report.
Each finding: {"file": "<path relative to the repository root>", "line": <line in the new file, 0 for the whole file>, "endLine": <optional last line>, "severity": "blocker" | "should-fix" | "nit", "title": "<one line>", "body": "<what is wrong and how to fix it>"}`

export type AiReviewPromptInput = {
  range: AiReviewRange
  files: readonly string[]
  untracked: readonly string[]
  patch: string
  template?: string
}

function truncatePatch(patch: string): string {
  const bytes = new TextEncoder().encode(patch)
  if (bytes.length <= AI_REVIEW_PATCH_BYTE_BUDGET) {
    return patch
  }
  const cut = new TextDecoder().decode(bytes.subarray(0, AI_REVIEW_PATCH_BYTE_BUDGET))
  return `${cut}\n[patch truncated; read the remaining changed files from the working tree]`
}

export function renderAiReviewPrompt(input: AiReviewPromptInput): string {
  const template = input.template?.trim() ? input.template : DEFAULT_AI_REVIEW_PROMPT_TEMPLATE
  const values = new Map<string, string>([
    ['range', aiReviewRangeLabel(input.range)],
    ['files', input.files.map((file) => `- ${file}`).join('\n') || '(none)'],
    [
      'untracked',
      input.untracked.length
        ? `New untracked files (not in the patch; read them):\n${input.untracked.map((file) => `- ${file}`).join('\n')}\n`
        : ''
    ],
    ['patch', truncatePatch(input.patch)]
  ])
  // One pass, so a placeholder inside the patch is never expanded.
  return template.replace(
    /\{\{(range|files|untracked|patch)\}\}/g,
    (_match, key: string) => values.get(key) ?? ''
  )
}
