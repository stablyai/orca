export type OrcaWorkspaceLayout = {
  path: string
  nestWorkspaces: boolean
}

export function normalizeWorkspaceDirHistory(value: unknown): OrcaWorkspaceLayout[] {
  return Array.isArray(value) ? value.filter(isOrcaWorkspaceLayout) : []
}

function isOrcaWorkspaceLayout(value: unknown): value is OrcaWorkspaceLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'nestWorkspaces' in value &&
    typeof value.nestWorkspaces === 'boolean'
  )
}
