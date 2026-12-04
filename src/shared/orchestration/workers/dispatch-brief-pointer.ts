// Bounded scan covers the single-line pointer plus an optional sandbox hint and pasted_content wrappers.
const BRIEF_POINTER_SCAN_LIMIT = 1024
const POINTER_LEAD =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running '
const POINTER_BODY_RE =
  /^`?(?:orca(?:-dev|-ide)?)\s+orchestration\s+brief\s+--dispatch\s+(ctx_[A-Za-z0-9_-]+)`?(?:,\s+then follow it\.?)?(?:\s+([^\r\n]+))?$/

/** Single-line Windows terminal worker pointer; backticks stay intact under PowerShell single quotes and cmd double quotes. */
export function buildWindowsDispatchBriefPointer(
  dispatchId: string,
  cli: 'orca' | 'orca-dev' | 'orca-ide' = 'orca'
): string {
  return `${POINTER_LEAD}\`${cli} orchestration brief --dispatch ${dispatchId}\`, then follow it.`
}

/** Extract the Dispatch ID from a brief-pointer prompt, or null when trailing text is not an allowed hint. */
export function getOrcaDispatchBriefPointerDispatchId(
  prompt: string,
  allowedTrailingHints?: readonly string[]
): string | null {
  if (prompt.length > BRIEF_POINTER_SCAN_LIMIT) {
    return null
  }
  const stripped = prompt
    .trim()
    .replace(/^(?:<pasted_content[^>]{0,64}>\s*)+|(?:\s*<\/pasted_content>)+$/g, '')
  if (!stripped.startsWith(POINTER_LEAD)) {
    return null
  }
  const match = POINTER_BODY_RE.exec(stripped.slice(POINTER_LEAD.length))
  if (!match) {
    return null
  }
  const [, dispatchId, trailing] = match
  if (!trailing) {
    return dispatchId
  }
  return allowedTrailingHints?.some(
    (hint) => trailing === hint || trailing === hint.replaceAll('`', '')
  )
    ? dispatchId
    : null
}
