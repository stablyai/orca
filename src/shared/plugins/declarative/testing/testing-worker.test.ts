import { expect, it } from 'vitest'
import type { PluginWorkerOrcaApi } from '../../workers/plugin-worker-orca-api'
import { mockHost, mountWorker } from './orca-testing'

it('does not let a worker test receive tool outcomes on a status-only grant', async () => {
  const event = 'agent.tool.completed'
  const outcome = {
    agent: 'pi',
    chatId: 'chat',
    callId: 'a'.repeat(64),
    cursor: { epoch: 'epoch', sequence: 1, index: 0 },
    tool: 'bash',
    outcome: 'failed',
    exitCode: 7
  }
  const received: unknown[] = []
  const main = {
    default(orca: PluginWorkerOrcaApi) {
      orca.events.on(event, (payload) => {
        received.push(payload)
      })
    }
  }
  async function emit(capabilities: string[]) {
    const worker = await mountWorker(main, { host: mockHost({ capabilities }), events: [event] })
    try {
      await worker.emit(event, outcome)
    } finally {
      await worker.deactivate()
    }
  }
  await expect(emit([])).rejects.toMatchObject({ code: 'capability_denied' })
  await expect(emit(['agent:read'])).rejects.toMatchObject({ code: 'capability_denied' })
  await emit(['tool-outcomes:read'])
  expect(received).toEqual([outcome])
})
