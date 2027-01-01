import {
  getPackageManagerName,
  PACKAGE_MANAGER_LOCKFILES,
  type PackageManagerName
} from '../workspace-setup/setup-script-package-manager-suggestion'
import { parseJsonObject } from '../workspace-setup/setup-script-import-parsers'

const BARE_SCRIPT_NAME = /^[A-Za-z0-9_.:][A-Za-z0-9_.:/-]*$/
// Double quotes read literally in sh, zsh, bash, fish, PowerShell and cmd once these are excluded.
// Why the curly quotes: PowerShell treats them as double quotes. Control characters can interrupt the line.
const DOUBLE_QUOTE_UNSAFE = /["\u201C\u201D\u201E$`%!\\\p{Cc}]/u

/** `<pm> run <name>` typed into an unknown shell, or null when no spelling is safe in all of them. */
export function buildRunScriptCommand(
  packageManager: PackageManagerName,
  scriptName: string
): string | null {
  if (BARE_SCRIPT_NAME.test(scriptName)) {
    return `${packageManager} run ${scriptName}`
  }
  if (
    scriptName.length === 0 ||
    scriptName.startsWith('-') ||
    DOUBLE_QUOTE_UNSAFE.test(scriptName)
  ) {
    return null
  }
  return `${packageManager} run "${scriptName}"`
}

export type ScriptPackageManagerFiles = {
  readFile: (dir: string, fileName: string) => Promise<string | null>
  fileExists: (dir: string, fileName: string) => Promise<boolean>
}

/** Nearest `packageManager` field or single-manager lockfile, walking `dirs` (package dir first, workspace root last). */
export async function resolveScriptPackageManager(
  dirs: readonly string[],
  files: ScriptPackageManagerFiles
): Promise<PackageManagerName> {
  for (const dir of dirs) {
    const packageJson = parseJsonObject(await files.readFile(dir, 'package.json'))
    const declared = getPackageManagerName(packageJson?.packageManager)
    if (declared) {
      return declared
    }
    const present = await Promise.all(
      PACKAGE_MANAGER_LOCKFILES.map(async (entry) =>
        (await files.fileExists(dir, entry.path)) ? entry.manager : null
      )
    )
    const managers = new Set(present.filter((manager) => manager !== null))
    if (managers.size === 1) {
      return [...managers][0]
    }
    if (managers.size > 1) {
      return 'npm'
    }
  }
  return 'npm'
}
