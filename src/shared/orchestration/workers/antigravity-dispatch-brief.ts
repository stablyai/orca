import {
  findOrcaDispatchPreambleStart,
  findOrcaDispatchTaskMarkerIndex,
  ORCA_DISPATCH_STATUS_TASK_MARKER
} from './orca-dispatch-status-prompt'

/**
 * Antigravity's summary keeps only the start of each earlier message, so its brief opens with the
 * IDs, the report command and the task; the other rules follow. Any other text returns unchanged.
 * Saved briefs are matched to agy's transcript through this: ones already sent must keep their result.
 */
export function antigravityDispatchBrief(brief: string): string {
  const marker = findOrcaDispatchTaskMarkerIndex(brief)
  if (marker === -1 || findOrcaDispatchPreambleStart(brief) !== 0) {
    return brief
  }
  const [ids, ...rules] = brief.slice(0, marker).trimEnd().split('\n\n')
  const reportAt = rules.findIndex((rule) => rule.includes(' --type worker_done '))
  // A lone report block is a brief already in this order.
  if (reportAt === -1 || rules.length === 1) {
    return brief
  }
  const [report] = rules.splice(reportAt, 1)
  const task = brief.slice(marker + ORCA_DISPATCH_STATUS_TASK_MARKER.length).trimEnd()
  return [
    ids,
    `=== REPORT BACK WHEN THE TASK IS DONE ===\n\`\`\`sh\n${report}\n\`\`\`\nThe rules after the task apply too.`,
    `${ORCA_DISPATCH_STATUS_TASK_MARKER}${task}`,
    '=== RULES FOR THIS TASK ===',
    ...rules
  ].join('\n\n')
}
