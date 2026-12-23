import { sliceTailAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import {
  isPushHookFailure,
  LINT_PUSH_FAILURE_SUMMARY,
  PRE_PUSH_FAILURE_SUMMARY,
  summarizePushFailure
} from '../../source-control/recovery/source-control-push-failure'

// Why: Git's closing push summary; it names the remote, not the cause.
export const PUSH_SUMMARY_ERROR_LINE_PREFIX = 'error: failed to push some refs'
// Why: both tails must fit the 64K the hook card keeps from the start of a push failure.
const HOOK_OUTPUT_TAIL_MAX_CHARS = 16 * 1024
// Why: any other stop has its cause right above Git's summary, as do git-lfs's missing credentials.
const OTHER_PUSH_STOP_LINE_PATTERN =
  /^(?: ?! \[|fatal:|hint: '|error: (?:src|dst) ref|error: unable to delete '|Neither worked, so we gave up|batch response: Git credentials)/

/** The hook's own output when Git stopped a push because the pre-push hook failed, else null. */
export function describePushHookFailure(output: { stdout: string; stderr: string }): string | null {
  const gitOutput = output.stderr.trim()
  const summaryStart = gitOutput.lastIndexOf('\n') + 1
  const hookStderr = gitOutput.slice(0, summaryStart).trimEnd()
  if (
    !gitOutput.startsWith(PUSH_SUMMARY_ERROR_LINE_PREFIX, summaryStart) ||
    OTHER_PUSH_STOP_LINE_PATTERN.test(hookStderr.slice(hookStderr.lastIndexOf('\n') + 1))
  ) {
    return null
  }
  const lintFailed = summarizePushFailure(hookStderr) === LINT_PUSH_FAILURE_SUMMARY
  return [
    lintFailed ? LINT_PUSH_FAILURE_SUMMARY : PRE_PUSH_FAILURE_SUMMARY,
    // Why: husky and most test runners report on stdout, which Git passes through unread.
    outputTail(output.stdout.trim()),
    outputTail(gitOutput)
  ]
    .filter(Boolean)
    .join('\n')
}

/** The hook card's summary, or null when no local hook stopped the push. */
export function pushHookFailureSummary(message: string): string | null {
  // Why: hook output below the headline may hold any text, such as "permission denied".
  const headline = [PRE_PUSH_FAILURE_SUMMARY, LINT_PUSH_FAILURE_SUMMARY].find((summary) =>
    message.startsWith(`${summary}\n`)
  )
  return headline ?? (isPushHookFailure(message) ? summarizePushFailure(message) : null)
}

function outputTail(output: string): string {
  if (output.length <= HOOK_OUTPUT_TAIL_MAX_CHARS) {
    return output
  }
  const tail = sliceTailAtCodeUnitLimit(output, HOOK_OUTPUT_TAIL_MAX_CHARS)
  return tail.slice(tail.indexOf('\n') + 1)
}
