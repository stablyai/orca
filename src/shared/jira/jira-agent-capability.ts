// Verified single-site reads and atomic label changes must not be silently ignored by older hosts.
export const JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY = 'jira.agent-access.v1' as const

// Older updateIssue schemas drop unknown fields and can return success without a write.
export const JIRA_CUSTOM_TEXT_FIELD_RUNTIME_CAPABILITY = 'jira.custom-text-field.v1' as const
