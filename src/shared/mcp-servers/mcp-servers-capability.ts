// The host serves mcpServers.* (Settings › MCP servers, the phone's page, the bot Tools switch).
// An older host doesn't advertise it, so clients hide the feature there.
export const MCP_SERVERS_RUNTIME_CAPABILITY = 'mcp-servers.v1' as const
// The host stops a command line's add or remove until it carries an approval fingerprint. A host
// without this would act at once, so the CLI sends it neither.
export const MCP_SERVERS_CLI_APPROVAL_RUNTIME_CAPABILITY = 'mcp-servers.cli-approval.v1' as const
