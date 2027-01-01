import type { PRCheckDetail } from '../../github/checks/check-types'

// Matrix jobs may share a name, and distinct jobs may link to the same workflow run.
export function getWorkflowJobIdentity(check: PRCheckDetail): string {
  return `workflow-run:${check.workflowRunId}:${JSON.stringify([check.url, check.name])}`
}
