import { markdownPlainLine } from '../markdown/markdown-plain-line'

export const ORCHESTRATION_TASK_TITLE_MAX_LENGTH = 80
export const ORCHESTRATION_DISPLAY_NAME_MAX_LENGTH = 160
// Bounds the Markdown pass on one huge spec line; a heading's link fits well within it.
const SPEC_LINE_SCAN_LIMIT = 4_000
// "Repo: /a/b" or "Repo: name (local clone /a/b)" and nothing else, so a label with prose stays a title.
const LOCAL_PATH_START = String.raw`(?:(?:~|\.\.?)[/\\]|[A-Za-z]:[/\\]|\\\\|/[^\s/()])`
const QUOTED_LOCAL_PATH = String.raw`"${LOCAL_PATH_START}[^"]*"|'${LOCAL_PATH_START}[^']*'`
const SPEC_LOCATION_VALUE = [
  '/',
  QUOTED_LOCAL_PATH,
  String.raw`${LOCAL_PATH_START}[^\s()]*`,
  String.raw`[\w.@/-]+\s*\((?:(?:local|clone|checkout|worktree|path|at|in)\s+)*(?:${QUOTED_LOCAL_PATH}|${LOCAL_PATH_START})[^()]*\)`
].join('|')
const SPEC_LOCATION_LINE = new RegExp(
  String.raw`^(?:repo|repository|project|workspace|worktree|cwd|path|dir|directory|clone)\s*:\s*(?:${SPEC_LOCATION_VALUE})$`,
  'i'
)

export type OrchestrationTaskDisplayMetadata = {
  taskTitle: string
  displayName: string
}

export function buildOrchestrationTaskDisplayMetadata(input: {
  spec: string
  taskTitle?: string | null
  displayName?: string | null
}): OrchestrationTaskDisplayMetadata {
  const taskTitle =
    normalizeSingleLine(input.taskTitle, ORCHESTRATION_TASK_TITLE_MAX_LENGTH) ||
    deriveTaskTitleFromSpec(input.spec)
  const displayName =
    normalizeSingleLine(input.displayName, ORCHESTRATION_DISPLAY_NAME_MAX_LENGTH) || taskTitle
  return { taskTitle, displayName }
}

function deriveTaskTitleFromSpec(spec: string): string {
  let locationLine = ''
  for (const line of spec.split('\n')) {
    const plain = markdownPlainLine(line.slice(0, SPEC_LINE_SCAN_LIMIT))
    if (!plain) {
      continue
    }
    if (locationLine || !SPEC_LOCATION_LINE.test(plain)) {
      return normalizeSingleLine(plain, ORCHESTRATION_TASK_TITLE_MAX_LENGTH)
    }
    locationLine = plain
  }
  return normalizeSingleLine(locationLine || spec, ORCHESTRATION_TASK_TITLE_MAX_LENGTH)
}

function normalizeSingleLine(value: string | null | undefined, maxLength: number): string {
  if (!value) {
    return ''
  }
  const normalized = value.trim().replace(/\s+/g, ' ')
  if (!normalized) {
    return ''
  }
  if (normalized.length <= maxLength) {
    return normalized
  }
  const body = trimDanglingHighSurrogate(normalized.slice(0, maxLength - 3)).trimEnd()
  return `${body}...`
}

function trimDanglingHighSurrogate(value: string): string {
  if (value.length === 0) {
    return value
  }
  const lastCode = value.charCodeAt(value.length - 1)
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? value.slice(0, -1) : value
}
