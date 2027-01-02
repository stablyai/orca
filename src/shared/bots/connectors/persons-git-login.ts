// The person's own git login, as their helpers keep it, asked for from inside a bot's chat or outside.
import { runProcess } from '@orca/process-host'
import { gitCredentialPromptGuardEnv } from '../../git/commands/git-credential-prompt-env'
import { BOT_GIT_PARAMETERS, NEVER_PERSON_GIT_PARAMETERS } from './bot-github-stand-in-env'

// A chat older than this Orca has other parameters than the ones taken out below: never ask in a circle.
const ASKS_PERSONS_GIT = 'ORCA_BOT_ASKS_PERSONS_GIT'

/** Their login for `fill`, if a helper has one; none may open a window or ask for a password. */
export async function personsGit(
  operation: 'fill' | 'approve' | 'reject',
  request: string,
  timeoutMs: number | null = null
): Promise<string | null> {
  if (process.env[ASKS_PERSONS_GIT]) {
    return null
  }
  const { GIT_CONFIG_PARAMETERS: parameters = '', ...env } = process.env
  const own = [BOT_GIT_PARAMETERS, NEVER_PERSON_GIT_PARAMETERS]
    .reduce((all, ours) => all.replaceAll(ours, ''), parameters)
    .trim()
  const asked = await runProcess({
    program: 'git',
    args: ['-c', 'credential.interactive=false', 'credential', operation],
    input: request,
    timeoutMs,
    env: gitCredentialPromptGuardEnv({
      ...env,
      ...(own ? { GIT_CONFIG_PARAMETERS: own } : {}),
      [ASKS_PERSONS_GIT]: '1',
      // Even an askpass program of the person's own is a window.
      GIT_ASKPASS: '',
      SSH_ASKPASS: ''
    })
  })
  return asked.code === 0 && /^password=./m.test(asked.stdout) ? asked.stdout : null
}
