import { readFileSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { posix } from 'node:path'
import {
  WSL_CLAUDE_HOOK_FILES,
  type WslClaudeHookAgent
} from '../../shared/agent-hook-listener/configuration/wsl-claude-hook-config'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { isExactPosixManagedHookCommand } from '../../main/agent-hooks/installation/commands/managed-hook-command-ownership'
import {
  isPlainObject,
  parseHooksJsonText
} from '../../main/agent-hooks/installation/configuration/hooks-json-read'
import type { HooksConfig } from '../../main/agent-hooks/installation/configuration/hook-config-schema'
import { claudeProfileMarkerPath } from '../../main/claude-accounts/profiles/claude-profile-paths'
import {
  wslClaudeProfile,
  wslClaudeProfilesDir,
  wslClaudeSettingsLockPath
} from '../../main/claude-accounts/profiles/wsl/claude-profile-wsl-paths'
import {
  getManagedCommand,
  getRemoteManagedEventCommand,
  removeManagedHooks,
  removeManagedStatusLine
} from '../../main/claude/hooks/hook-settings'
import {
  recoverInterruptedGuardedFileOperation,
  writeFileAtomicallyIfUnchanged
} from '../../main/filesystem/atomic-file-publication'
import { withFileTransactionLock } from '../../main/filesystem/file-transaction-lock'
import type { RequestContext } from '../transport/connection/dispatcher-contract'

async function readIfPresent(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  }
}

async function ownedClaudeProfileSettings(home: string, distro: string): Promise<string[]> {
  const dirs = await readdir(wslClaudeProfilesDir(home), { withFileTypes: true }).catch(
    (error: unknown) => {
      if (isDefinitiveAbsence(error)) {
        return []
      }
      throw error
    }
  )
  const settings = await Promise.all(
    dirs
      .filter((dir) => dir.isDirectory() && /^[a-zA-Z0-9_-]+$/.test(dir.name))
      .map(async ({ name: id }) => {
        const { profile } = wslClaudeProfile(home, distro, id)
        const raw = await readIfPresent(claudeProfileMarkerPath(profile))
        if (raw === null) {
          return null
        }
        const marker: unknown = JSON.parse(raw)
        return isPlainObject(marker) &&
          marker.version === profile.version &&
          marker.accountId === id &&
          marker.runtime === 'wsl' &&
          typeof marker.distro === 'string' &&
          marker.distro.trim().toLowerCase() === distro.trim().toLowerCase()
          ? posix.join(profile.home, 'settings.json')
          : null
      })
  )
  return settings.filter((path) => path !== null)
}

function stripHooks(config: HooksConfig, scriptPath: string) {
  const command = getRemoteManagedEventCommand('Stop', scriptPath)
  const postCompact = getRemoteManagedEventCommand('PostCompact', scriptPath)
  const hooks = removeManagedHooks(
    config,
    posix.basename(scriptPath),
    (entry) =>
      typeof entry === 'string' &&
      (entry === command ||
        entry === postCompact ||
        isExactPosixManagedHookCommand(entry, scriptPath))
  )
  const statusLinePath = scriptPath.replace(/-hook\.sh$/, '-statusline.sh')
  const statusCommand = getManagedCommand(statusLinePath)
  const status = removeManagedStatusLine(
    hooks.changed ? hooks.config : config,
    posix.basename(statusLinePath),
    (entry) =>
      typeof entry === 'string' &&
      (entry === statusCommand || isExactPosixManagedHookCommand(entry, statusLinePath))
  )
  return { config: status.config, changed: hooks.changed || status.changed }
}

function resolveSettingsPath(path: string, depth = 0): string {
  try {
    return realpathSync(path)
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
    // The guarded writer might have been interrupted while holding the target under a sibling name.
    let link: string
    try {
      link = readlinkSync(path)
    } catch (readError) {
      if (!isDefinitiveAbsence(readError)) {
        throw readError
      }
      return posix.join(realpathSync(posix.dirname(path)), posix.basename(path))
    }
    if (depth === 40) {
      throw new Error(`Could not resolve hook settings in ${path}`)
    }
    return resolveSettingsPath(posix.resolve(posix.dirname(path), link), depth + 1)
  }
}

function removeHooks(path: string, scriptPath: string, context: RequestContext): void {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (context.isStale()) {
      throw new Error('WSL connection closed during hook removal')
    }
    let target: string
    let raw: string
    try {
      target = resolveSettingsPath(path)
      recoverInterruptedGuardedFileOperation(target, { requireHardLinks: true })
      raw = readFileSync(target, 'utf8')
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return
      }
      throw error
    }
    const config = parseHooksJsonText(raw)
    if (!config) {
      throw new Error(`Could not read hook settings in ${path}`)
    }
    const next = stripHooks(config, scriptPath)
    if (realpathSync(path) !== target) {
      continue
    }
    if (!next.changed) {
      return
    }
    if (next.config.hooks && Object.keys(next.config.hooks).length === 0) {
      delete next.config.hooks
    }
    writeFileAtomicallyIfUnchanged(target, raw, `${JSON.stringify(next.config, null, 2)}\n`, {
      mode: statSync(target).mode & 0o777,
      requireHardLinks: true
    })
    // Read the active file again after writing or losing a concurrent save.
  }
  throw new Error(`Hook settings kept changing in ${path}`)
}

export async function accessWslClaudeHookFiles(
  home: string,
  distro: string,
  agent: WslClaudeHookAgent,
  remove: boolean,
  context: RequestContext
): Promise<string[]> {
  const [configDir, script] = WSL_CLAUDE_HOOK_FILES[agent]
  const primary = posix.join(home, configDir, 'settings.json')
  const scriptPath = posix.join(home, '.orca', 'agent-hooks', `${script}.sh`)
  const profiles = () => (agent === 'claude' ? ownedClaudeProfileSettings(home, distro) : [])
  if (remove) {
    const apply = async () => {
      removeHooks(primary, scriptPath, context)
      for (const path of await profiles()) {
        removeHooks(path, scriptPath, context)
      }
      // Other desktop builds may still be publishing settings that call the shared launcher.
      return []
    }
    return withFileTransactionLock(wslClaudeSettingsLockPath(home), apply)
  }
  const pathsWithHooks = await Promise.all(
    [primary, ...(await profiles())].map(async (path) => {
      const raw = await readIfPresent(path)
      if (raw === null) {
        return null
      }
      const config = parseHooksJsonText(raw)
      if (!config) {
        throw new Error(`Could not read hook settings in ${path}`)
      }
      return stripHooks(config, scriptPath).changed ? path : null
    })
  )
  return pathsWithHooks.filter((path) => path !== null)
}
