import { sanitizeCrashReportString } from '../../crash-reporting/crash-report-redaction'

type AutomationRunContentSource = {
  outputSnapshot?: { content: string } | null
  precheckResult?: { stdout: string; stderr: string } | null
  error?: string | null
  usage?: { unavailableMessage?: string | null } | null
}

export function getAutomationRunContent(
  run: AutomationRunContentSource,
  noOutputContent = 'No output content available.'
): string {
  const savedOutput = run.outputSnapshot?.content.trim()
  if (savedOutput) {
    return run.outputSnapshot?.content ?? savedOutput
  }
  if (run.precheckResult) {
    const output = [run.precheckResult.stderr.trim(), run.precheckResult.stdout.trim()]
      .filter(Boolean)
      .join('\n\n')
    if (output) {
      return output
    }
  }
  return run.error ?? run.usage?.unavailableMessage ?? noOutputContent
}

// Whitespace collapsed, without a leading "Error:" or a trailing period or truncation "...".
function comparableFailureText(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:error:\s*)+/i, '')
    .replace(/[.\s]+$/, '')
}

const HTML_COMMENT_PATTERN = /<!--[\s\S]*?(?:-->|$)/g

/** Whether a redacted provider detail already appears in one of the texts shown beside it. */
export function providerDetailShown(
  detail: string,
  shown: readonly (string | null | undefined)[]
): boolean {
  const needle = comparableFailureText(detail)
  if (!needle) {
    return true
  }
  return shown.some((text) => {
    const haystack = text?.replace(HTML_COMMENT_PATTERN, ' ').replace(/\s+/g, ' ') ?? ''
    return (
      haystack.includes(needle) ||
      (needle.includes('[redacted') &&
        sanitizeCrashReportString(haystack, haystack.length).includes(needle))
    )
  })
}

/** The run's provider detail for its failure Details, or null when Output or the banner already shows it. */
export function automationRunVisibleProviderDetail(
  run: Pick<AutomationRunContentSource, 'outputSnapshot' | 'precheckResult'> & {
    providerDetail?: string
  },
  bannerError?: string | null
): string | null {
  const detail = run.providerDetail?.replace(/^(?:\s*error:\s*)+/i, '').trim()
  const displayedOutput = run.outputSnapshot?.content.trim()
    ? [run.outputSnapshot.content]
    : [run.precheckResult?.stderr, run.precheckResult?.stdout]
  return detail && !providerDetailShown(detail, [...displayedOutput, bannerError]) ? detail : null
}
