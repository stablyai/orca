import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { AgentHookInstallStatus } from '../../shared/agent-hook-listener/configuration/agent-hook-types'
import { isDefinitiveAbsence } from '../../shared/errors/definitive-filesystem-absence'
import { hermesHookService } from '../../main/hermes/hook-service'
import { getHermesHome } from '../../main/hermes/hermes-default-home'
import {
  getConfigPath,
  getPluginDir,
  readConfigFile,
  writeConfigFile
} from '../../main/hermes/hermes-home-filesystem'
import { HERMES_PLUGIN_MARKER } from '../../main/hermes/hermes-managed-plugin-source'
import { removeOrcaStatusContent } from '../../main/hermes/hermes-config-yaml'

function getManifestPath(pluginDir: string): string {
  return join(pluginDir, 'plugin.yaml')
}

function getInitPath(pluginDir: string): string {
  return join(pluginDir, '__init__.py')
}

function listOwnedHermesPluginFiles(pluginDir: string): string[] {
  return [getManifestPath(pluginDir), getInitPath(pluginDir)].filter((filePath) => {
    try {
      return (
        lstatSync(filePath).isFile() &&
        readFileSync(filePath, 'utf8').includes(HERMES_PLUGIN_MARKER)
      )
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
  })
}

export function removeGuestHermesHooks(
  canModify: (path: string) => boolean
): AgentHookInstallStatus {
  const failures: string[] = []
  const defaultHome = getHermesHome()
  const homes = [defaultHome]
  const profilesDir = join(defaultHome, 'profiles')
  try {
    homes.push(...readdirSync(profilesDir).map((name) => join(profilesDir, name)))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      failures.push(profilesDir)
    }
  }
  for (const home of homes) {
    const configPath = getConfigPath(home)
    const pluginDir = getPluginDir(home)
    try {
      const owned = listOwnedHermesPluginFiles(pluginDir)
      if (!owned.length) {
        continue
      }
      if (!canModify(configPath) || !canModify(pluginDir)) {
        throw new Error('Hermes hooks are redirected outside the guest home.')
      }
      const parsed = readConfigFile(configPath)
      const next = parsed.ok ? removeOrcaStatusContent(parsed.content).content : null
      if (next === null) {
        throw new Error('Could not update Hermes config.yaml.')
      }
      if (parsed.ok && next !== parsed.content) {
        writeConfigFile(configPath, next)
      }
      for (const filePath of owned) {
        rmSync(filePath, { force: true })
      }
    } catch {
      failures.push(configPath)
    }
  }
  return failures.length
    ? {
        agent: 'hermes',
        state: 'error',
        configPath: failures[0],
        managedHooksPresent: true,
        detail: 'Could not remove hooks from every Hermes profile.'
      }
    : hermesHookService.getStatus()
}
