// Runs as `claude`, `codex` or `grok` inside the lab: node lab-agent-entry.ts <agent> <socket> <workspace> …args
import { connect } from 'node:net'
import { createInterface } from 'node:readline'
import type { AgentToHub, HubToAgent } from '../scenarios/lab-contract.ts'
import { runClaude } from './claude-wire.ts'
import { runCodex } from './codex-app-server.ts'
import { runGrok } from './grok-acp-server.ts'
import { LabEngine } from './lab-engine.ts'
import type { LabProgram } from './lab-wire.ts'

const [agent, socketPath = '', workspace = '', ...args] = process.argv.slice(2)

function programFor(name: string | undefined): ((program: LabProgram) => void) | undefined {
  switch (name) {
    case 'claude':
      return args.some((arg) => arg.startsWith('--input-format')) ? runClaude : undefined
    case 'codex':
      return args.includes('app-server') ? runCodex : undefined
    case 'grok':
      return args.includes('stdio') ? runGrok : undefined
    case undefined:
    default:
      return undefined
  }
}

/** Joins a chat to the panel. One Codex process can serve several chats, so each has its own link. */
const openChat: LabProgram['openChat'] = (createWire) => {
  const hub = connect(socketPath)
  const tell = (message: AgentToHub): void => {
    if (hub.writable) {
      hub.write(`${JSON.stringify(message)}\n`)
    }
  }
  let ready = (): void => {}
  const hubIsReady = new Promise<void>((resolve) => {
    ready = resolve
  })
  // The chat keeps working without its panel, for example while Vite restarts.
  hub.on('error', () => ready())
  const engine = new LabEngine(createWire, workspace, {
    publish: (state) => tell({ type: 'state', state }),
    send: (text, images) =>
      tell({ type: 'send', request: { chatId: engine.chatId, text, images } }),
    ready: hubIsReady,
    problem: (message) => tell({ type: 'problem', chatId: engine.chatId, message })
  })
  const commands = createInterface({ input: hub })
  // It repeats the socket's error, which ends the process when nothing listens.
  commands.on('error', () => {})
  commands.on('line', (line) => {
    // The hub is this run's own Vite server, and it writes this type.
    const message: HubToAgent = JSON.parse(line)
    if (message.type === 'ready') {
      ready()
    } else {
      engine.handle(message.command)
    }
  })
  engine.publish()
}

const run = programFor(agent)
if (!run) {
  // Orca also runs its agents for one-off facts, such as an update check. None apply here.
  process.exit(1)
}
run({ args, workspace, scratch: `${workspace}-scratch`, openChat })
