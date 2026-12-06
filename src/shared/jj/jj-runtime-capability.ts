// Hosts without this predate `jj.workspaceState` and `jj.refreshWorkspace`; clients treat their checkouts as Git.
export const JJ_WORKSPACE_CAPABILITY = 'jj.workspace.v1' as const
