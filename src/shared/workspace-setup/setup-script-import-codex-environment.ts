import type { SetupScriptImportCandidate, SetupScriptImportFileRead } from './setup-script-imports'
import {
  isSetupScriptImportFieldWithinLimit,
  SETUP_SCRIPT_IMPORT_MAX_TOML_LINES,
  SETUP_SCRIPT_IMPORT_MAX_UNSUPPORTED_FIELDS
} from './setup-script-import-limits'
import { asRecord, parseTomlObject } from './setup-script-import-parsers'

const CODEX_ENVIRONMENT_PATH = '.codex/environments/environment.toml'

export async function inspectCodexEnvironmentConfig(
  readFile: SetupScriptImportFileRead
): Promise<SetupScriptImportCandidate | null> {
  const content = await readFile(CODEX_ENVIRONMENT_PATH)
  if (!content || countTomlLines(content) > SETUP_SCRIPT_IMPORT_MAX_TOML_LINES) {
    return null
  }

  // Normalize file line endings before decoding, so explicit TOML escapes survive.
  const config = parseTomlObject(content.replaceAll('\r\n', '\n'))
  if (!config) {
    return null
  }
  const setupTable = asRecord(config.setup)
  const cleanupTable = asRecord(config.cleanup)
  const setup = normalizeCodexScript(setupTable?.script)
  if (!setup) {
    return null
  }

  return {
    provider: 'codex',
    label: 'Codex environment',
    files: [CODEX_ENVIRONMENT_PATH],
    setup,
    archive: normalizeCodexScript(cleanupTable?.script) || undefined,
    unsupportedFields: unsupportedActions(
      config.actions ?? setupTable?.actions ?? cleanupTable?.actions
    )
  }
}

function unsupportedActions(actions: unknown): string[] {
  if (actions === undefined) {
    return []
  }
  const table = asRecord(actions)
  if (!table) {
    return ['actions']
  }
  // Preserve the named [actions.build] labels in the setup review.
  const sections = Object.keys(table)
    .filter((name) => /^[A-Za-z0-9_.-]+$/.test(name) && asRecord(table[name]))
    .slice(0, SETUP_SCRIPT_IMPORT_MAX_UNSUPPORTED_FIELDS)
    .map((name) => `[actions.${name}]`)
  return sections.length > 0 ? sections : ['[actions]']
}

function normalizeCodexScript(value: unknown): string {
  if (typeof value !== 'string' || !isSetupScriptImportFieldWithinLimit(value)) {
    return ''
  }
  return value.trim()
}

function countTomlLines(content: string): number {
  let lines = 1
  for (let index = 0; index < content.length; index++) {
    if (content.charCodeAt(index) === 10 && ++lines > SETUP_SCRIPT_IMPORT_MAX_TOML_LINES) {
      return lines
    }
  }
  return lines
}
