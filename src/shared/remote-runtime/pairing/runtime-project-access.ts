/** Which of the host's projects a paired runtime connection may reach.
 *  `all`: full access, as every pairing had before project sharing (shell, agents, browser, settings).
 *  `projects`: only these repo ids, through the project-scoped methods; projects added later are never included. */
export type RuntimeProjectAccess = { kind: 'all' } | { kind: 'projects'; repoIds: string[] }

export const FULL_RUNTIME_PROJECT_ACCESS: RuntimeProjectAccess = { kind: 'all' }

const MAX_SHARED_PROJECTS = 1000

/** Stored or requested access. Absent stays absent (legacy full access); anything malformed narrows
 *  to no projects, so a damaged row can never widen into full access. */
export function parseRuntimeProjectAccess(value: unknown): RuntimeProjectAccess | undefined {
  if (value === undefined) {
    return undefined
  }
  if (typeof value === 'object' && value !== null && 'kind' in value) {
    if (value.kind === 'all') {
      return FULL_RUNTIME_PROJECT_ACCESS
    }
    if (value.kind === 'projects' && 'repoIds' in value && Array.isArray(value.repoIds)) {
      const repoIds = value.repoIds.filter(
        (id): id is string => typeof id === 'string' && id.length > 0
      )
      return {
        kind: 'projects',
        repoIds: [...new Set(repoIds)].slice(0, MAX_SHARED_PROJECTS).sort()
      }
    }
  }
  return { kind: 'projects', repoIds: [] }
}

/** The repo ids a connection is held to, or null when it has full access. */
export function restrictedRepoIds(
  access: RuntimeProjectAccess | undefined
): readonly string[] | null {
  return access?.kind === 'projects' ? access.repoIds : null
}

/** What both may reach: a child connection never reaches more than the pairing it came from. */
export function narrowerProjectAccess(
  a: RuntimeProjectAccess | undefined,
  b: RuntimeProjectAccess | undefined
): RuntimeProjectAccess | undefined {
  const left = restrictedRepoIds(a)
  const right = restrictedRepoIds(b)
  if (left === null) {
    return right === null ? (a ?? b) : b
  }
  if (right === null) {
    return a
  }
  const kept = new Set(right)
  return { kind: 'projects', repoIds: left.filter((id) => kept.has(id)) }
}

export function sameProjectAccess(
  a: RuntimeProjectAccess | undefined,
  b: RuntimeProjectAccess | undefined
): boolean {
  const left = restrictedRepoIds(a)
  const right = restrictedRepoIds(b)
  if (left === null || right === null) {
    return left === right
  }
  // As sets: a picker lists ids in sidebar order, the host stores them sorted.
  const shared = new Set(right)
  return new Set(left).size === shared.size && left.every((id) => shared.has(id))
}
