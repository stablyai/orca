import type { SetupScriptImportCandidate, SetupScriptImportFileRead } from './setup-script-imports'
import {
  isSetupScriptImportFieldWithinLimit,
  SETUP_SCRIPT_IMPORT_MAX_TOML_LINES,
  SETUP_SCRIPT_IMPORT_MAX_UNSUPPORTED_FIELDS
} from './setup-script-import-limits'
import { parseTomlObject } from './setup-script-import-parsers'
import { asPlainRecord } from '../validation/plain-record'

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
  const setupTable = asPlainRecord(config.setup)
  const cleanupTable = asPlainRecord(config.cleanup)
  const setup = normalizeCodexScript(scriptForThisPlatform(setupTable))
  if (!setup) {
    return null
  }

  return {
    provider: 'codex',
    label: 'Codex environment',
    files: [CODEX_ENVIRONMENT_PATH],
    setup,
    archive: normalizeCodexScript(scriptForThisPlatform(cleanupTable)) || undefined,
    unsupportedFields: [
      ...skippedPowerShellScript('setup', setupTable),
      ...skippedPowerShellScript('cleanup', cleanupTable),
      ...unsupportedActions(config.actions ?? setupTable?.actions ?? cleanupTable?.actions)
    ]
  }
}

/** Codex runs a platform's own script, such as [setup.darwin], in place of the shared one. */
function scriptForThisPlatform(table: Record<string, unknown> | null): unknown {
  const { platform } = process
  const override =
    platform === 'darwin' || platform === 'linux'
      ? asPlainRecord(table?.[platform])?.script
      : undefined
  return override || table?.script
}

/** Codex runs win32 scripts in PowerShell but Orca runs setup in cmd.exe, so report them as skipped. */
function skippedPowerShellScript(name: string, table: Record<string, unknown> | null): string[] {
  return process.platform === 'win32' && asPlainRecord(table?.win32)?.script
    ? [`[${name}.win32]`]
    : []
}

function unsupportedActions(actions: unknown): string[] {
  if (actions === undefined) {
    return []
  }
  const table = asPlainRecord(actions)
  if (!table) {
    return ['actions']
  }
  // Preserve the named [actions.build] labels in the setup review.
  const sections = Object.keys(table)
    .filter((name) => /^[A-Za-z0-9_.-]+$/.test(name) && asPlainRecord(table[name]))
    .slice(0, SETUP_SCRIPT_IMPORT_MAX_UNSUPPORTED_FIELDS)
    .map((name) => `[actions.${name}]`)
  return sections.length > 0 ? sections : ['[actions]']
}

function normalizeCodexScript(value: unknown): string {
  if (typeof value !== 'string' || !isSetupScriptImportFieldWithinLimit(value)) {
    return ''
  }
  const script = renameCodexVariable(value.trim(), 'CODEX_SOURCE_TREE_PATH', 'ORCA_ROOT_PATH')
  return renameCodexVariable(script, 'CODEX_WORKTREE_PATH', 'ORCA_WORKTREE_PATH')
}

function renameCodexVariable(script: string, codexName: string, orcaName: string): string {
  // A script that assigns the name itself may pass it to a child process, so keep that name.
  const assignment = new RegExp(`(?<!\\$)\\b${codexName}\\s*:?=`)
  return assignment.test(script)
    ? script
    : script.replace(new RegExp(`\\b${codexName}\\b`, 'g'), orcaName)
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
