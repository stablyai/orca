import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { parseJiraIssueUrl } from '../../jira/jira-issue-url'
import { ALL_SURFACES, spec } from './plugin-host-method-spec'

/** Host API 1.11: show a Jira issue on Orca's Tasks page, read through the person's Jira connection. */

// The same limit as `shell.openExternal`'s url.
const JIRA_ISSUE_URL_MAX_LENGTH = 8192

const tasksOpenJiraIssueParams = lazyZodSchema(() =>
  z.strictObject({
    /** A Jira issue address: `https://<site>/browse/<KEY>`, or a board, list or search view with the
     *  issue selected. */
    url: z
      .string()
      .min(1)
      .max(JIRA_ISSUE_URL_MAX_LENGTH)
      .refine((url) => parseJiraIssueUrl(url) !== null, 'url must be a Jira issue address')
  })
)
const tasksOpenJiraIssueResult = lazyZodSchema(() =>
  z.object({
    /** Whether Tasks shows the issue now. */
    opened: z.boolean()
  })
)

export const PLUGIN_JIRA_ISSUE_OPEN_API = {
  'tasks.openJiraIssue': spec({
    summary:
      "Shows a Jira issue on Orca's Tasks page when one of the person's connected Jira accounts can read it. Desktop app only. Panels and editors need a click or key press in the frame. `opened` is false, and nothing opens, when no connected account matches the issue's site, more than one does, the issue cannot be read, Jira is hidden in Tasks or the Jira connection Tasks shows is not connected; Orca does not open the address in a browser.",
    since: 11,
    scope: 'desktop',
    capability: 'workspace:write',
    userActivation: true,
    mutation: true,
    surfaces: ALL_SURFACES,
    params: tasksOpenJiraIssueParams,
    result: tasksOpenJiraIssueResult
  })
}
