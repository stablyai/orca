import type { OrcaWorkspaceProject } from './orca-yaml-hook-types'
import { isOrcaYamlFieldWithinLimit } from './orca-yaml-file-limit'

const MAX_PROJECTS = 64
const MAX_ALIASES = 16
const MAX_PATHS = 64

function text(value: unknown): string | undefined {
  if (typeof value !== 'string' || !isOrcaYamlFieldWithinLimit(value)) {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed && trimmed.length <= 64 ? trimmed : undefined
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Workspace-relative only: no absolute, drive, `..`, `.` or `.git` segments. */
export function normalizeWorkspaceRelativePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || !isOrcaYamlFieldWithinLimit(value)) {
    return undefined
  }
  const normalized = value.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  const segments = normalized.split('/')
  if (
    !normalized ||
    normalized.startsWith('/') ||
    /^[a-zA-Z]:/.test(normalized) ||
    segments.some((s) => s === '' || s === '.' || s === '..' || s === '.git')
  ) {
    return undefined
  }
  return normalized
}

/** Read `projects:` from orca.yaml. Invalid entries are skipped, never guessed. */
export function normalizeWorkspaceProjects(value: unknown): OrcaWorkspaceProject[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const projects: OrcaWorkspaceProject[] = []
  for (const entry of value.slice(0, MAX_PROJECTS)) {
    if (!isRecord(entry)) {
      continue
    }
    const record = entry
    const name = text(record.name)
    if (!name || seen.has(name.toLowerCase())) {
      continue
    }
    seen.add(name.toLowerCase())
    const aliases = Array.isArray(record.aliases)
      ? [
          ...new Set(
            record.aliases
              .slice(0, MAX_ALIASES)
              .map(text)
              .filter((a): a is string => !!a && a.toLowerCase() !== name.toLowerCase())
          )
        ]
      : []
    const paths = Array.isArray(record.paths)
      ? [
          ...new Set(
            record.paths
              .slice(0, MAX_PATHS)
              .map(normalizeWorkspaceRelativePath)
              .filter((p): p is string => !!p)
          )
        ]
      : []
    projects.push({ name, aliases, paths })
  }
  return projects
}

/** The manifest project a free-form label (a Work's project) refers to, by name or alias. */
export function findWorkspaceProject(
  projects: readonly OrcaWorkspaceProject[],
  label: string | null | undefined
): OrcaWorkspaceProject | undefined {
  const key = label?.trim().toLowerCase()
  if (!key) {
    return undefined
  }
  return projects.find(
    (p) => p.name.toLowerCase() === key || p.aliases.some((a) => a.toLowerCase() === key)
  )
}
