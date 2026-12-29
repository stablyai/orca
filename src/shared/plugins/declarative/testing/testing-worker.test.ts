import { expect, it } from 'vitest'
import { createMockHost } from './testing-host'
import { mountWorker } from './testing-worker'
import type { PluginWorkerOrcaApi } from '../../workers/plugin-worker-orca-api'

it('delivers a queue change only to workers granted access to the queue', async () => {
  const event = 'chat.queue.changed'
  const payload = { orcaSessionId: 'fixture-session' }
  async function delivered(grants: string[]) {
    const received: unknown[] = []
    const worker = await mountWorker(
      {
        default(orca: PluginWorkerOrcaApi) {
          orca.events.on(event, (change) => {
            received.push(change)
          })
        }
      },
      { host: createMockHost({}, grants), events: [event], commands: [], hooks: [] }
    )
    try {
      await worker.emit(event, payload)
      return received
    } finally {
      await worker.deactivate()
    }
  }
  expect(await delivered([])).toEqual([])
  expect(await delivered(['agent:read'])).toEqual([])
  expect(await delivered(['queue:read'])).toEqual([payload])
})
