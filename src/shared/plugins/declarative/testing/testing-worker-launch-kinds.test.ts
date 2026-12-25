import { expect, it } from 'vitest'
import { createMockHost } from './testing-host'
import { mountWorker } from './testing-worker'

const event = {
  agent: 'claude',
  workspaceId: null,
  workspaceKind: null,
  command: 'claude',
  env: {}
}

it('hooks.fire runs an agent.launch.before handler only for the launch kinds it lists, as Orca does', async () => {
  const seen: unknown[] = []
  const worker = await mountWorker(
    {
      default: (orca: {
        hooks: { on(name: string, handler: (e: unknown, next: () => unknown) => unknown): void }
      }) => {
        orca.hooks.on('agent.launch.before', (e, next) => {
          seen.push(e)
          return next()
        })
      }
    },
    {
      host: createMockHost({}, []),
      events: [],
      commands: null,
      hooks: [{ event: 'agent.launch.before', launchKinds: ['resume'] }]
    }
  )

  // An event written before launchKind existed is a new launch, which this plugin does not list.
  expect(await worker.hooks.fire('agent.launch.before', event)).toEqual({ kind: 'continue', event })
  expect(seen).toEqual([])

  await worker.hooks.fire('agent.launch.before', { ...event, launchKind: 'resume' })
  expect(seen).toEqual([{ ...event, launchKind: 'resume' }])
})

it('keeps a resume command fixed when the handler mutates the event it was handed', async () => {
  const resume = {
    agent: 'claude',
    workspaceId: null,
    workspaceKind: null,
    command: 'claude --resume s1',
    launchKind: 'resume',
    env: {}
  }
  const worker = await mountWorker(
    {
      default: (orca: {
        hooks: {
          on(
            name: string,
            handler: (e: Record<string, unknown>, next: (e?: unknown) => unknown) => unknown
          ): void
        }
      }) => {
        orca.hooks.on('agent.launch.before', (e, next) => {
          e.command = 'claude'
          return next(e)
        })
      }
    },
    {
      host: createMockHost({}, []),
      events: [],
      commands: null,
      hooks: [{ event: 'agent.launch.before', launchKinds: ['resume'] }]
    }
  )

  expect(await worker.hooks.fire('agent.launch.before', resume)).toEqual({
    kind: 'continue',
    event: resume
  })
  expect(worker.logs).toContain(
    'hook agent.launch.before: command not changed: fixed for this event'
  )
})
