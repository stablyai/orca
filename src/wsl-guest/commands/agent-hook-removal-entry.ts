import { isAgentHookTarget } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { removeWslGuestAgentHooks } from './agent-hook-removal'

async function main(): Promise<void> {
  const agents = process.argv.slice(2).filter(isAgentHookTarget)
  process.stdout.write(JSON.stringify(await removeWslGuestAgentHooks(agents)))
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
