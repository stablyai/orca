/**
 * Golden journey: a ticket launched from a client finishes on the engine after that
 * client has gone. Real Postgres, API and dispatcher; only the agent is fake.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createEngineClient } from '../../../src/packages/quibo-engine/src/client'
import { TEST_DSN_ENV, type Actor } from '../../../src/packages/quibo-engine/src/contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../../../src/packages/quibo-engine/src/db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../../../src/packages/quibo-engine/src/engine'

const system: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('journey: a ticket outlives its client', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let url: string
  let token: string
  let machineId: string
  let projectId: string
  let finishAgent = () => {}

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    // The long interval leaves the launch as the only thing that can start the ticket.
    const dispatcher: { intervalMs: number; machineId?: string } = { intervalMs: 60_000 }
    engine = createEngine({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: { fakeRunner: { default: { outcome: 'done', message: 'agent done' } }, dispatcher }
    })
    // The fake agent ends at once; hold it so it is still working when the client leaves.
    const held = new Promise<void>((resolve) => {
      finishAgent = resolve
    })
    const outcome = engine.runner.outcome.bind(engine.runner)
    engine.runner.outcome = async (session) => {
      await held
      return outcome(session)
    }
    url = (await engine.start()).url

    const owner = await engine.members.add(system, 'Owner', 'owner')
    const person: Actor = { ...system, kind: 'person', memberId: owner.id }
    // Added as the person: the host's token stops speaking for one once it runs agents.
    projectId = (await engine.members.addProject(person, { name: 'P', repo: null, folder: null }))
      .id
    const host = await engine.machines.register(person, { name: 'host', kind: 'computer' })
    await engine.machines.setRunAgents(person, host.id, true)
    token = (await engine.machines.issueToken(person, host.id)).token
    machineId = host.id
    dispatcher.machineId = host.id
  })

  afterAll(async () => {
    finishAgent()
    await engine?.stop()
    await temp?.drop()
  })

  it('creates and launches, disconnects, and the ticket still finishes', async () => {
    const client = createEngineClient({ url, token, version: '1.0.0' })
    await client.connect()
    const ticket = await client.tickets.create({ projectId, title: 'Ship it' })
    await client.dispatcher.launch(ticket.id)
    await vi.waitFor(
      async () => expect((await client.tickets.get(ticket.id)).status).toBe('running'),
      5_000
    )
    expect(await client.claims.get(ticket.id)).toMatchObject({ machineId })

    client.close()
    expect(client.state()).toBe('offline')
    finishAgent()

    await vi.waitFor(
      async () => expect((await engine.tickets.get(system, ticket.id)).status).toBe('done'),
      5_000
    )
    const comments = await engine.tickets.comments(system, ticket.id)
    expect(comments.map((comment) => comment.body)).toEqual(['agent done'])
    await vi.waitFor(
      async () => expect(await engine.claims.get(system, ticket.id)).toBeNull(),
      5_000
    )
  })
})
