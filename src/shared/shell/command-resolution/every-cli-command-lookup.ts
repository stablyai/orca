import { homedir } from 'node:os'
import type { CliFsReads } from './cli-fs-reads'
import { getExecutableNames } from './executable-names'
import { cliInstallDirectories, firstRunnable, splitPath } from './node-cli-command-resolution'

/** The command in every PATH entry and install directory, not only the first. Run with cli-fs-reads. */
export function* findEveryCliCommand(commandName: string, pathEnv: string): CliFsReads<string[]> {
  const platform = process.platform
  const names = getExecutableNames(platform, commandName)
  const directories = [
    ...splitPath(pathEnv, platform),
    ...(yield* cliInstallDirectories(platform, homedir()))
  ]
  const commands: string[] = []
  for (const directory of new Set(directories)) {
    const command = yield* firstRunnable(platform, [directory], names)
    if (command) {
      commands.push(command)
    }
  }
  return commands
}
