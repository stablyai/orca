export const JIRA_CREDENTIAL_UNREADABLE_MESSAGE =
  'Could not read the saved Jira credential. Try again, or reconnect Jira if this continues.'

export const JIRA_TOKEN_SCOPES_MESSAGE = "Jira rejected this request's API token scopes"

// Not anchored: local IPC prefixes "Error invoking remote method '…': Error: ".
const STATUS_ERROR_PATTERN = /\bError (\d{3}):\s*([\s\S]*)$/

/** Reads the `Error <status>: <details>` shape main gives a failed Jira request; null without it. */
export function parseJiraStatusError(message: string): { code: number; details: string } | null {
  const match = STATUS_ERROR_PATTERN.exec(message)
  return match ? { code: Number(match[1]), details: match[2].trim() } : null
}
