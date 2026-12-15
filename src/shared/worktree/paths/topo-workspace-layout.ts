export type TopoWorkspaceLayout = {
  path: string
  nestWorkspaces: boolean
}

export function normalizeWorkspaceDirHistory(value: unknown): TopoWorkspaceLayout[] {
  return Array.isArray(value) ? value.filter(isTopoWorkspaceLayout) : []
}

function isTopoWorkspaceLayout(value: unknown): value is TopoWorkspaceLayout {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'nestWorkspaces' in value &&
    typeof value.nestWorkspaces === 'boolean'
  )
}
