import { execFileSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { buildEphemeralVmRecipeCleanupCommand } from './ephemeral-vm-recipe-lifecycle-payload'
import { quoteShellToken, runRecipeCommand } from './ephemeral-vm-recipe-process'

// Windows generates a cmd.exe command that /bin/sh cannot interpret.
const usesPosixShell = process.platform !== 'win32'

it.runIf(!usesPosixShell)(
  'drops credential forwarding from a mixed-case Windows recipe environment',
  async () => {
    const command = `${quoteShellToken(process.execPath)} -e ${quoteShellToken(
      "process.stdout.write(JSON.stringify([Object.hasOwn(process.env,'Infisical_Token'),process.env.WSLENV]))"
    )}`
    const result = await runRecipeCommand({
      command,
      repoPath: process.cwd(),
      context: { recipeId: 'fixture', repoPath: process.cwd() },
      mode: 'create',
      resultSchemaVersion: 1,
      env: { Infisical_Token: 'synthetic-only', WsLeNv: 'Infisical_Token/u:APP_PATH/p' },
      envToDelete: ['INFISICAL_TOKEN'],
      passEnv: [],
      timeoutMs: 5000
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toBe('[false,"APP_PATH/p"]')
  }
)

it.runIf(usesPosixShell)(
  'passes the cleanup payload to the destroy step after a directory change',
  () => {
    const command = buildEphemeralVmRecipeCleanupCommand({
      destroyCommand: 'cd . && cat',
      payload: { schemaVersion: 1, mode: 'destroy', recipeId: 'cloud', instanceId: 'vm-123' }
    })

    const output = execFileSync('/bin/sh', ['-c', command], { encoding: 'utf8', stdio: 'pipe' })
    expect(output).toBe(
      '{"schemaVersion":1,"mode":"destroy","recipeId":"cloud","instanceId":"vm-123"}\n'
    )
  }
)
