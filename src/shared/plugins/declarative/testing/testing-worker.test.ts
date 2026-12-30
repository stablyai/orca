import { expect, it } from 'vitest'
import { createMockHost } from './testing-host'
import { mountWorker } from './testing-worker'

const context = {
  branch: 'main',
  displayName: 'repo',
  terminals: [{ id: 'term-1' }],
  activeTerminalId: 'term-1',
  activeSessionId: 'session-1'
}

/** A worker that records each `workspace.changed` context it hears. */
async function mounted(capabilities: readonly string[]) {
  const heard: unknown[] = []
  const host = createMockHost(
    { capabilities, results: { 'workspace.readContext': null } },
    capabilities
  )
  const worker = await mountWorker(
    {
      default: (orca: {
        events: { on: (event: string, handler: (payload: unknown) => void) => unknown }
      }) => {
        orca.events.on('workspace.changed', (payload) => void heard.push(payload))
      }
    },
    { host, events: ['workspace.changed'], commands: null, hooks: [] }
  )
  await host.idle()
  heard.length = 0
  return { heard, worker }
}

it('hands a worker without agent:read the context without its session, as Orca does', async () => {
  const { heard, worker } = await mounted(['workspace:read'])
  await worker.emit('workspace.changed', { context })

  const { activeSessionId: _hidden, ...visible } = context
  expect(heard).toEqual([{ context: visible }])
})

it('hands a worker with agent:read the session in front', async () => {
  const { heard, worker } = await mounted(['workspace:read', 'agent:read'])
  await worker.emit('workspace.changed', { context })

  expect(heard).toEqual([{ context }])
})
