import type { OrcaDefaultTabTemplate, OrcaProjectCommand } from './orca-yaml-hook-types'
import type { ProjectSecretDeclaration, ProjectSecretStage } from '../project/project-config-types'
import {
  isOrcaYamlFieldWithinLimit,
  MAX_ORCA_YAML_COLLECTION_ENTRIES
} from './orca-yaml-file-limit'
import { asPlainRecord } from '../validation/plain-record'

const MAX_SECRET_DECLARATIONS = 100
const SECRET_ENV_NAME_RE = /^[A-Z_][A-Z0-9_]{0,127}$/
const DEFAULT_TAB_COLOR_RE = /^#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string' || !isOrcaYamlFieldWithinLimit(value)) {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

/** Keeps one leading space, which asks for the command to stay out of the shell's history. */
function asTabCommand(value: unknown): string | undefined {
  const command = asTrimmedString(value)
  return command && String(value).startsWith(' ') ? ` ${command}` : command
}

export function normalizeDefaultTabs(value: unknown): OrcaDefaultTabTemplate[] {
  if (!Array.isArray(value) || value.length > MAX_ORCA_YAML_COLLECTION_ENTRIES) {
    return []
  }
  return value
    .map((entry) => {
      const record = asPlainRecord(entry)
      if (!record) {
        return null
      }
      const title = asTrimmedString(record.title)
      const command = asTabCommand(record.command)
      const color = asTrimmedString(record.color)
      const normalizedColor = color && DEFAULT_TAB_COLOR_RE.test(color) ? color : undefined
      if (!title && !command && !normalizedColor) {
        return null
      }
      return {
        ...(title ? { title } : {}),
        ...(normalizedColor ? { color: normalizedColor } : {}),
        ...(command ? { command } : {})
      }
    })
    .filter((entry): entry is OrcaDefaultTabTemplate => entry !== null)
}

export function normalizeProjectCommands(value: unknown): OrcaProjectCommand[] {
  if (!Array.isArray(value) || value.length > MAX_ORCA_YAML_COLLECTION_ENTRIES) {
    return []
  }
  const seenNames = new Set<string>()
  const commands: OrcaProjectCommand[] = []
  for (const entry of value) {
    const record = asPlainRecord(entry)
    if (!record) {
      continue
    }
    const name = asTrimmedString(record.name)
    const command = asTrimmedString(record.command)
    if (!name || !command || seenNames.has(name)) {
      continue
    }
    seenNames.add(name)
    const description = asTrimmedString(record.description)
    const icon = asTrimmedString(record.icon)
    const port =
      typeof record.port === 'number' &&
      Number.isInteger(record.port) &&
      record.port >= 1 &&
      record.port <= 65535
        ? record.port
        : undefined
    commands.push({
      name,
      command,
      ...(description ? { description } : {}),
      ...(port !== undefined ? { port } : {}),
      ...(icon ? { icon } : {})
    })
  }
  return commands
}

/** Parse names-only secret declarations from orca.yaml; raw values and vault references are ignored by design. */
export function normalizeSecretDeclarations(value: unknown): ProjectSecretDeclaration[] {
  if (!Array.isArray(value)) {
    return []
  }
  const seen = new Set<string>()
  const declarations: ProjectSecretDeclaration[] = []
  for (const entry of value.slice(0, MAX_SECRET_DECLARATIONS)) {
    if (typeof entry === 'string') {
      const name = asTrimmedString(entry)
      if (name && SECRET_ENV_NAME_RE.test(name) && !seen.has(name)) {
        seen.add(name)
        declarations.push({ name })
      }
      continue
    }
    const record = asPlainRecord(entry)
    if (!record) {
      continue
    }
    const name = asTrimmedString(record.name)
    if (!name || !SECRET_ENV_NAME_RE.test(name) || seen.has(name)) {
      continue
    }
    seen.add(name)
    const description = asTrimmedString(record.description)
    const required = typeof record.required === 'boolean' ? record.required : undefined
    const rawStage = asTrimmedString(record.stage)
    const stage: ProjectSecretStage | undefined =
      rawStage === 'build' || rawStage === 'runtime' || rawStage === 'both' ? rawStage : undefined
    declarations.push({
      name,
      ...(description ? { description } : {}),
      ...(required !== undefined ? { required } : {}),
      ...(stage ? { stage } : {})
    })
  }
  return declarations
}
