import type { TextGenerationFailureCode } from '../../../text-generation/text-generation-failure-copy'
import type { SourceControlActionVariable } from './source-control-ai-action-variables'
import {
  renderSourceControlActionCommandTemplate,
  SOURCE_CONTROL_TEXT_ACTION_IDS,
  type SourceControlTextActionId
} from './source-control-ai-actions'

// Only always-populated variables count; `assistantMessage` can be empty.
const WORK_CONTEXT_VARIABLES = {
  commitMessage: ['basePrompt', 'stagedFiles', 'stagedPatch'],
  pullRequest: ['basePrompt', 'commitSummary', 'changedFiles', 'patch'],
  branchName: ['basePrompt', 'firstPrompt']
} as const satisfies Record<SourceControlTextActionId, readonly SourceControlActionVariable[]>

const MISSING_WORK_CONTEXT_CODE = {
  commitMessage: 'commandTemplateMissingCommitContext',
  pullRequest: 'commandTemplateMissingPullRequestContext',
  branchName: 'commandTemplateMissingBranchContext'
} as const satisfies Record<SourceControlTextActionId, TextGenerationFailureCode>

const SOURCE_CONTROL_TEXT_ACTION_ID_SET = new Set<string>(SOURCE_CONTROL_TEXT_ACTION_IDS)

export type MissingWorkContextFailureCode =
  (typeof MISSING_WORK_CONTEXT_CODE)[SourceControlTextActionId]

export function isSourceControlTextActionId(
  actionId: string
): actionId is SourceControlTextActionId {
  return SOURCE_CONTROL_TEXT_ACTION_ID_SET.has(actionId)
}

/** Returns the coded failure when a template references no work-context variable (#20112). */
export function missingWorkContextFailureCode(
  actionId: SourceControlTextActionId,
  template: string | undefined
): MissingWorkContextFailureCode | null {
  if (template === undefined) {
    return null
  }
  const variables = WORK_CONTEXT_VARIABLES[actionId]
  let sentinel = '\u0000orca-work-context\u0000'
  while (template.includes(sentinel)) {
    sentinel += '_'
  }
  // Render through the real substitution so every accepted placeholder spelling counts.
  const rendered = renderSourceControlActionCommandTemplate(
    template,
    Object.fromEntries(variables.map((name) => [name, sentinel]))
  )
  return rendered.includes(sentinel) ? null : MISSING_WORK_CONTEXT_CODE[actionId]
}
