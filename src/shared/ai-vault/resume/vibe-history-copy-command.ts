import {
  buildShellCommandFromArgv,
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../../agent-launch/startup/tui-agent-startup-shell'
import { mistralVibeAccountEnvironment } from '../../agent-launch/environment/mistral-vibe-account-environment'
import { isWslUncPath } from '../../file-access/wsl-paths'

/** A Windows host cannot verify the owning Vibe account for a raw WSL transcript path. */
export function canPrepareVibeHistoryCopy(filePath: string | null | undefined): filePath is string {
  return !!filePath && !isWslUncPath(filePath)
}

/** Only the locator and public routing settings belong on the clipboard. */
export function buildVibeHistoryCopyCommand(
  session: { sessionId: string; cwd: string | null },
  account: { home: string; managed: boolean },
  shell: AgentStartupShell,
  override?: string | null
): string {
  const configured = override?.trim() || 'vibe'
  const parsed = tokenizeStartupCommand(
    shell === 'powershell' ? configured.replace(/^&\s+/, '') : configured,
    shell,
    { rejectExpansions: true }
  )
  if (
    !parsed.ok ||
    parsed.tokens.length !== 1 ||
    parsed.spans.some((span) => span.divergesFromShell || span.unquotedShellSyntax) ||
    !/^(?:mistral-)?vibe(?:\.exe)?$/i.test(parsed.tokens[0].split(/[\\/]/).at(-1) ?? '')
  ) {
    throw new Error('Copying a Vibe resume command needs a direct Vibe executable.')
  }
  const cwd = session.cwd
  const argv = [parsed.tokens[0], '--resume', session.sessionId]
  if ([cwd, account.home, ...argv].some((value) => value && /\p{Cc}/u.test(value))) {
    throw new Error('This Vibe resume command contains a control character.')
  }
  const env = account.managed
    ? mistralVibeAccountEnvironment(account.home)
    : { VIBE_HOME: account.home }
  const entries = Object.entries(env)
  if (shell === 'posix') {
    const command = buildShellCommandFromArgv(
      ['env', ...entries.map(([key, value]) => `${key}=${value}`), ...argv],
      shell
    )
    return cwd ? `cd ${quoteStartupArg(cwd, shell)} && ${command}` : command
  }
  if (shell === 'cmd') {
    // Both the receiving and child cmd parse this text. Refuse paths they could expand twice.
    if ([cwd, account.home, ...argv].some((value) => value && /[%!"&|<>()^]/.test(value))) {
      throw new Error('This Vibe resume path cannot be copied for Command Prompt.')
    }
    const parts = [
      ...(cwd ? [`cd /d ${quoteStartupArg(cwd, shell)}`] : []),
      ...entries.map(([key, value]) => `set "${key}=${value}"`),
      buildShellCommandFromArgv(argv, shell)
    ]
    return `cmd /d /v:off /s /c "${parts.join(' && ')}"`
  }
  // An isolated PowerShell job would lose the interactive TUI. Restore the caller's environment on exit.
  const statements = entries.map(([key, value]) => `$env:${key}=${quoteStartupArg(value, shell)}`)
  const previous = entries.map(([key]) => `$previous${key}=$env:${key}`)
  const restore = entries.map(([key]) => `$env:${key}=$previous${key}`)
  if (cwd) {
    previous.push(`Push-Location -LiteralPath ${quoteStartupArg(cwd, shell)} -ErrorAction Stop`)
    restore.push('Pop-Location')
  }
  statements.push(buildShellCommandFromArgv(argv, shell))
  return `& { ${previous.join('; ')}; try { ${statements.join('; ')} } finally { ${restore.join(
    '; '
  )} } }`
}
