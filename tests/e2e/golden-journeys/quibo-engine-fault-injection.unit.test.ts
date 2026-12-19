import type { ChildProcess } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTemporaryDatabase } from '../../../src/packages/quibo-engine/src/db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../../../src/packages/quibo-engine/src/engine'
import { TEST_DSN_ENV, type Actor } from '../../../src/packages/quibo-engine/src/contracts'
import { createSandbox, kill, spawnEngine } from './quibo-engine-fault-tools'

const system: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
const HOUR = 3_600_000
const settled = () => new Promise((done) => setTimeout(done, 1500))

// The fake orca and gh are shebang scripts, so this runs on macOS and Linux only.
describe.skipIf(!process.env[TEST_DSN_ENV] || process.platform === 'win32')(
  'quibo engine fault injection',
  () => {
    let temp: Awaited<ReturnType<typeof createTemporaryDatabase>>
    let root: string
    let sandbox: ReturnType<typeof createSandbox>
    let engine: Engine | undefined
    let child: ChildProcess | undefined
    let offset = 0
    const path = process.env.PATH

    beforeEach(async () => {
      temp = await createTemporaryDatabase()
      root = await mkdtemp(join(tmpdir(), 'quibo-fault-'))
      sandbox = createSandbox(root)
      process.env.PATH = `${sandbox.bin}${delimiter}${path}`
      offset = 0
    })

    afterEach(async () => {
      if (child) {
        await kill(child)
      }
      // End every agent so no in-flight run keeps the engine from stopping.
      for (const agent of sandbox.agents()) {
        sandbox.editAgent(agent.handle, { connected: false })
      }
      await engine?.stop()
      engine = child = undefined
      process.env.PATH = path
      await temp.drop()
      await rm(root, { recursive: true, force: true })
    })

    const config = (runner: 'orca' | 'fake', machineId?: string) => ({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner,
      options: {
        orcaRunner: { stateDir: sandbox.stateDir, cliPath: sandbox.orca, pollMs: 100 },
        fakeRunner: { default: { outcome: 'hang' as const } },
        dispatcher: { intervalMs: 200, maxConcurrent: 10, machineId },
        recovery: { intervalMs: 200 },
        reconciler: { intervalMs: HOUR }
      }
    })

    async function startEngine(runner: 'orca' | 'fake', machineId?: string) {
      const settings = config(runner, machineId)
      engine = createEngine(settings, { now: () => new Date(Date.now() + offset) })
      await engine.start()
      return { engine, dispatcher: settings.options.dispatcher }
    }

    // Migrates the database and returns the ids every engine in the journey shares.
    async function prepare() {
      const { engine } = await startEngine('fake')
      const owner = await engine.members.add(system, 'Owner', 'owner')
      const person: Actor = { ...system, kind: 'person', memberId: owner.id }
      const machine = async (name: string) => {
        const host = await engine.machines.register(person, { name, kind: 'computer' })
        await engine.machines.setRunAgents(person, host.id, true)
        return host.id
      }
      const host = await machine('host')
      const laptop = await machine('laptop')
      const project = await engine.members.addProject(person, {
        name: 'Sandbox',
        repo: sandbox.repo,
        folder: null
      })
      await engine.stop()
      const ticket = async (live: Engine, title: string) => {
        const { id, number } = await live.tickets.create(person, { projectId: project.id, title })
        return { id, branch: `quibo/ticket-${number}-${id.replace(/[^a-z0-9]/gi, '').slice(0, 8)}` }
      }
      return { person, host, laptop, ticket }
    }

    const status = async (live: Engine, person: Actor, id: string) =>
      (await live.tickets.get(person, id)).status
    const detected = async (live: Engine, person: Actor, id: string) =>
      (await live.tickets.history(person, id))
        .filter((event) => event.type.startsWith('reconciler.'))
        .map(({ data }) =>
          typeof data === 'object' && data !== null && 'kind' in data ? data.kind : undefined
        )
    const claimsOf = async (live: Engine, person: Actor, id: string) =>
      (await live.tickets.history(person, id)).filter((event) => event.type === 'claim.claimed')
        .length

    async function running(branch: string) {
      await vi.waitFor(() => expect(sandbox.agentFor(branch)).toBeDefined(), { timeout: 15_000 })
      const agent = sandbox.agentFor(branch)!
      // The agent exists before the engine records it; a kill in between is a different fault.
      await vi.waitFor(() => expect(sandbox.recorded(agent.handle)).toBe(true), { timeout: 15_000 })
      return agent
    }

    it('keeps one agent through an engine killed mid-ticket and reports it once it stops moving', async () => {
      const { person, host, ticket } = await prepare()
      child = await spawnEngine(root, config('orca', host))
      const restarted = await startEngine('orca')
      const work = await ticket(restarted.engine, 'Survive a crash')
      await running(work.branch)
      await restarted.engine.stop()
      await kill(child)

      offset = HOUR
      const after = await startEngine('orca', host)
      await settled()
      expect(sandbox.launches()).toHaveLength(1)
      expect(await status(after.engine, person, work.id)).toBe('running')
      await expect(after.engine.dispatcher.launch(person, work.id)).rejects.toThrow()

      await after.engine.reconciler.run(person)
      expect(await detected(after.engine, person, work.id)).toContain('agent-stuck')
      expect(await status(after.engine, person, work.id)).toBe('needs-owner')
      await after.engine.dispatcher.launch(person, work.id).catch(() => {})
      await settled()
      expect(sandbox.launches()).toHaveLength(1)
    }, 60_000)

    it('reports a hung agent, a hand-merged pull request and a deleted worktree without starting a second agent', async () => {
      const { person, host, ticket } = await prepare()
      const { engine: live } = await startEngine('orca', host)

      const hung = await ticket(live, 'Hang')
      const stuck = await running(hung.branch)
      sandbox.editAgent(stuck.handle, { updatedAt: Date.now() - HOUR })
      const merged = await ticket(live, 'Merge by hand')
      const busy = await running(merged.branch)
      sandbox.setPullRequest(merged.branch, 'MERGED')
      const deleted = await ticket(live, 'Delete the worktree')
      const orphan = await running(deleted.branch)
      await rm(orphan.worktreeId, { recursive: true, force: true })

      await live.reconciler.run(person)
      expect(await detected(live, person, hung.id)).toEqual(['agent-stuck'])
      expect(await detected(live, person, merged.id)).toEqual(['pr-merged'])
      expect(await detected(live, person, deleted.id)).toEqual(['worktree-missing'])
      for (const work of [hung, merged, deleted]) {
        expect(await status(live, person, work.id)).toBe('needs-owner')
        await live.dispatcher.launch(person, work.id).catch(() => {})
      }
      await settled()
      expect(sandbox.launches()).toHaveLength(3)

      sandbox.editAgent(busy.handle, { connected: false })
      await vi.waitFor(async () => expect(await live.claims.get(system, merged.id)).toBeNull(), {
        timeout: 15_000
      })
      await live.reconciler.run(person)
      expect(await status(live, person, merged.id)).toBe('done')
      expect(sandbox.launches()).toHaveLength(3)
    }, 60_000)

    it('frees the lease of a machine that went offline and starts exactly one agent', async () => {
      const { person, host, laptop, ticket } = await prepare()
      const { engine: live, dispatcher } = await startEngine('orca')
      const work = await ticket(live, 'Laptop goes away')
      await live.claims.claim(system, work.id, laptop)
      dispatcher.machineId = host
      await settled()
      expect(sandbox.launches()).toHaveLength(0)

      dispatcher.machineId = undefined
      await settled()
      offset = HOUR
      await live.reconciler.run(person)
      expect(await detected(live, person, work.id)).toEqual(['lease-offline'])
      dispatcher.machineId = host
      await running(work.branch)
      await settled()
      expect(sandbox.launches()).toHaveLength(1)
    }, 60_000)

    it('requeues a fake-runner ticket once after its engine is killed', async () => {
      const { person, host, ticket } = await prepare()
      child = await spawnEngine(root, config('fake', host))
      const observer = await startEngine('fake')
      const work = await ticket(observer.engine, 'Fake crash')
      await vi.waitFor(
        async () => expect(await claimsOf(observer.engine, person, work.id)).toBe(1),
        {
          timeout: 15_000
        }
      )
      await observer.engine.stop()
      await kill(child)

      offset = HOUR
      const after = await startEngine('fake', host)
      await settled()
      expect(await claimsOf(after.engine, person, work.id)).toBe(2)
      // The hung fake session never ends, so free it for the engine to stop.
      await after.engine.recovery.cancel(person, work.id)
    }, 60_000)
  }
)
