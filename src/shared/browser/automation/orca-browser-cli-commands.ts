import { CLI_GLOBAL_VALUE_FLAGS, findCliCommandIndex } from '../../cli/cli-argument-boundary'
import { isLocalEnvironmentSelector } from '../../cli/local-environment-selector'
import { orcaCliInvocations } from '../../cli/orca-cli-invocations'
import { ORCA_BROWSER_CLI_COMMAND_KEYS } from './orca-browser-cli-command-keys'

export { ORCA_BROWSER_CLI_COMMAND_KEYS }

// Why full paths: root commands such as `orca tab move` share a first word with browser ones.
const BROWSER_COMMAND_PATHS: readonly (readonly string[])[] = [
  // Alias of `browser identity get`; the keys above only list commands that have a handler.
  ['browser', 'identity', 'show'],
  ...Object.values(ORCA_BROWSER_CLI_COMMAND_KEYS).flatMap((keys) =>
    keys.flatMap((key) => {
      const words = key.split(' ')
      if (key === 'open-url' || words[0] === 'browser') {
        return [words]
      }
      return [['browser', ...words], words]
    })
  )
]
const VALUE_FLAGS = [...CLI_GLOBAL_VALUE_FLAGS, 'page']

export type OrcaBrowserCommand = {
  pageId: string | null
  /** The command names another Orca, so activity on this one is not its own. */
  selectsOtherHost: boolean
}

/** The first `orca <browser command>` a shell command line runs, with the page it
 *  targets, or null when it runs none. Quoted text is an argument, never a command. */
export function parseOrcaBrowserCommand(command: string): OrcaBrowserCommand | null {
  const args = orcaCliInvocations(command).find(
    (invocation) => findCliCommandIndex(invocation, BROWSER_COMMAND_PATHS, VALUE_FLAGS) !== -1
  )
  return args
    ? { pageId: lastFlagValue(args, 'page') || null, selectsOtherHost: selectsOtherHost(args) }
    : null
}

function selectsOtherHost(args: readonly string[]): boolean {
  return CLI_GLOBAL_VALUE_FLAGS.some((flag) => {
    const value = lastFlagValue(args, flag)
    return value !== undefined && !(flag === 'environment' && isLocalEnvironmentSelector(value))
  })
}

/** Like the CLI's own parser, a repeated flag keeps its last value. */
function lastFlagValue(args: readonly string[], flag: string): string | undefined {
  const name = `--${flag}`
  let value: string | undefined
  for (const [index, arg] of args.entries()) {
    if (arg === name) {
      value = args[index + 1] ?? ''
    } else if (arg.startsWith(`${name}=`)) {
      value = arg.slice(name.length + 1)
    }
  }
  return value
}
