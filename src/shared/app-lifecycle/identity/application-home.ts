import { homedir } from 'node:os'
import { join } from 'node:path'
import { APPLICATION_HOME_DIRECTORY_NAME } from './product-identity'

/** Kairo's user-wide home. Callers must never fall back to Orca's home. */
export function applicationHomePath(homeDirectory: string = homedir()): string {
  return join(homeDirectory, APPLICATION_HOME_DIRECTORY_NAME)
}

export function applicationHomeChildPath(...segments: string[]): string {
  return join(applicationHomePath(), ...segments)
}

export function applicationHomeChildPathIn(homeDirectory: string, ...segments: string[]): string {
  return join(applicationHomePath(homeDirectory), ...segments)
}

/** Remote POSIX homes are built as strings because the host may be Windows. */
export function applicationHomeRemotePath(remoteHome: string, ...segments: string[]): string {
  return [remoteHome.replace(/\/+$/, ''), APPLICATION_HOME_DIRECTORY_NAME, ...segments].join('/')
}

const KAIRO_HOOK_FILE_PREFIX = 'kairo-'

/** Application-owned hook files are Kairo-named even inside Kairo's own home. */
export function kairoAgentHookFileName(scriptFileName: string): string {
  return scriptFileName.startsWith(KAIRO_HOOK_FILE_PREFIX)
    ? scriptFileName
    : `${KAIRO_HOOK_FILE_PREFIX}${scriptFileName}`
}

export function applicationAgentHookRemotePath(remoteHome: string, scriptFileName: string): string {
  return applicationHomeRemotePath(
    remoteHome,
    'agent-hooks',
    kairoAgentHookFileName(scriptFileName)
  )
}
