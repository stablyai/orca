import { homedir } from 'node:os'
import { isAgentHookTarget } from '../../shared/agent-hook-listener/configuration/agent-hook-consent'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { createNodeServiceEnvironment } from '../../main/backend/node-service-environment'
import { getOrcaUserDataPath } from '../../main/codex/configuration/homes/codex-home-paths'
import { removeWslGuestAgentHooks } from './agent-hook-removal'

async function main(): Promise<void> {
  const agents = process.argv.slice(2).filter(isAgentHookTarget)
  const { environment } = createNodeServiceEnvironment({
    getPath: (name) => (name === 'userData' ? getOrcaUserDataPath() : homedir()),
    getAppPath: () => __dirname,
    getVersion: () => '',
    isPackaged: () => true
  })
  setAppEnvironment(environment)
  process.stdout.write(JSON.stringify(await removeWslGuestAgentHooks(agents)))
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
