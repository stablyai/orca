import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { AgentHookRelayEnvelope } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { AgentHookServer } from '../../../main/agent-hooks/server/agent-hook-server'
import { buildBody } from '../../../main/agent-hooks/server/testing/server.test-fixtures'
import { createHookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../publication/agent-hook-envelope-build'
import { RelayAgentHookServer } from './agent-hook-server'

vi.mock('../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

it('holds drained Claude events until replay, forwards them in order with spooledAgeMs before cached rows, drops subagent tool events, and empties the spool only after hand-over', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-spool-'))
  dirs.push(endpointDir)
  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })

  const paneKey = 'tab_1:11111111-1111-4111-8111-000000000001'
  const now = Date.now()
  const record = (receivedAt: number, payload: Record<string, unknown>) =>
    JSON.stringify({
      paneKey,
      tabId: 'tab_1',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      source: 'claude',
      receivedAt,
      payload: { session_id: 'sess-1', cwd: '/tmp', ...payload }
    })

  const spoolPath = join(spoolDir, 'pane-1.jsonl')
  writeFileSync(
    spoolPath,
    `${[
      record(now - 30_000, { hook_event_name: 'UserPromptSubmit', prompt: 'Run long bash' }),
      record(now - 20_000, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_use_id: 'tool-lead',
        tool_input: { command: 'sleep 840' }
      }),
      record(now - 15_000, {
        hook_event_name: 'PreToolUse',
        agent_id: 'sub-1',
        tool_name: 'Read',
        tool_use_id: 'tool-sub',
        tool_input: { file_path: '/tmp/a' }
      }),
      record(now - 10_000, {
        hook_event_name: 'PostToolUse',
        tool_name: 'Bash',
        tool_use_id: 'tool-lead',
        tool_input: { command: 'sleep 840' }
      })
    ].join('\n')}\n`
  )

  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir,
    forward: (env) => {
      if (!('statusUnavailable' in env)) {
        forwarded.push(env)
      }
    }
  })

  await relay.start({ publishEndpoint: false })
  expect(forwarded).toEqual([])
  expect(readFileSync(spoolPath, 'utf8').length).toBeGreaterThan(0)

  relay.replayCachedPayloadsForPanes()
  relay.stop()

  expect(readFileSync(spoolPath, 'utf8')).toBe('')
  expect(
    forwarded.map((e) => ({
      hookEventName: e.hookEventName,
      toolUseId: e.toolUseId,
      isReplay: e.isReplay,
      hasSpooledAge: e.spooledAgeMs !== undefined
    }))
  ).toEqual([
    {
      hookEventName: 'UserPromptSubmit',
      toolUseId: undefined,
      isReplay: true,
      hasSpooledAge: true
    },
    { hookEventName: 'PreToolUse', toolUseId: 'tool-lead', isReplay: true, hasSpooledAge: true },
    { hookEventName: 'PostToolUse', toolUseId: 'tool-lead', isReplay: true, hasSpooledAge: true },
    { hookEventName: 'PostToolUse', toolUseId: 'tool-lead', isReplay: true, hasSpooledAge: false }
  ])
  expect(forwarded[0].spooledAgeMs).toBeGreaterThanOrEqual(29_000)
  expect(forwarded[1].spooledAgeMs).toBeLessThanOrEqual(forwarded[0].spooledAgeMs!)
  expect(forwarded[2].spooledAgeMs).toBeLessThanOrEqual(forwarded[1].spooledAgeMs!)
})

it('delivers a lone spooled lead PostToolBatch from a fresh relay and app status accepts it on a working pane', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-batch-'))
  dirs.push(endpointDir)
  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })

  const paneKey = 'tab_2:11111111-1111-4111-8111-000000000002'
  const now = Date.now()
  writeFileSync(
    join(spoolDir, 'pane-2.jsonl'),
    `${JSON.stringify({
      paneKey,
      tabId: 'tab_2',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      source: 'claude',
      receivedAt: now - 5_000,
      payload: {
        session_id: 'sess-batch',
        hook_event_name: 'PostToolBatch',
        tool_calls: [{ tool_use_id: 'tool-1' }],
        cwd: '/tmp'
      }
    })}\n`
  )

  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir,
    forward: (env) => {
      if (!('statusUnavailable' in env)) {
        forwarded.push(env)
      }
    }
  })

  await relay.start({ publishEndpoint: false })
  relay.replayCachedPayloadsForPanes()
  relay.stop()

  const batchEnvelope = forwarded.find(
    (e) => e.hookEventName === 'PostToolBatch' && e.spooledAgeMs !== undefined
  )
  expect(batchEnvelope).toBeDefined()

  // Feed the replayed batch end into an app server whose pane is already working with an open tool.
  const appServer = new AgentHookServer()
  const accepted: string[] = []
  const origObserve = (
    appServer as unknown as { observeRemoteModelWaitHook: (e: { hookEventName?: string }) => void }
  ).observeRemoteModelWaitHook.bind(appServer)
  vi.spyOn(
    appServer as unknown as { observeRemoteModelWaitHook: (e: { hookEventName?: string }) => void },
    'observeRemoteModelWaitHook'
  ).mockImplementation((e) => {
    if (e.hookEventName) {
      accepted.push(e.hookEventName)
    }
    origObserve(e)
  })

  const liveHost = createHookListenerState()
  const sendLive = (fields: Record<string, unknown>) => {
    const body = buildBody({ session_id: 'sess-batch', ...fields }, { paneKey, tabId: 'tab_2' })
    const ev = normalizeHookPayload(liveHost, 'claude', body, 'production')!
    appServer.ingestRemote(buildRelayHookEnvelope(ev, 'claude'), 'wsl:Ubuntu')
  }
  sendLive({ hook_event_name: 'UserPromptSubmit', prompt: 'work' })
  sendLive({
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_use_id: 'tool-1',
    tool_input: { command: 'echo ok' }
  })

  // Deliver the batch end as newer than the live PreToolUse so the stopwatch applies it too.
  appServer.ingestRemote({ ...batchEnvelope!, spooledAgeMs: 0 }, 'wsl:Ubuntu')
  expect(accepted).toEqual(['UserPromptSubmit', 'PreToolUse', 'PostToolBatch'])
  const stored = appServer.getStatusSnapshot().find((row) => row.paneKey === paneKey)
  expect(stored && 'spooledAgeMs' in stored).toBe(false)
})

it('drops queued spooled events for a pane when a live hook arrives before attach replay', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-live-supersede-'))
  dirs.push(endpointDir)
  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })

  const paneKey = 'tab_3:11111111-1111-4111-8111-000000000003'
  const now = Date.now()
  writeFileSync(
    join(spoolDir, 'pane-3.jsonl'),
    `${JSON.stringify({
      paneKey,
      tabId: 'tab_3',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      source: 'claude',
      receivedAt: now - 10_000,
      payload: {
        session_id: 'sess-3',
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_use_id: 'tool-old',
        tool_input: { command: 'sleep 10' },
        cwd: '/tmp'
      }
    })}\n`
  )

  const forwarded: AgentHookRelayEnvelope[] = []
  const relay = new RelayAgentHookServer({
    endpointDir,
    forward: (env) => {
      if (!('statusUnavailable' in env)) {
        forwarded.push(env)
      }
    }
  })
  await relay.start({ publishEndpoint: false })

  // A live Stop arrives over loopback HTTP before the host requests replay.
  const { port, token } = relay.getCoordinates()
  const res = await fetch(`http://127.0.0.1:${port}/hook/claude`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-orca-agent-hook-token': token
    },
    body: JSON.stringify({
      paneKey,
      tabId: 'tab_3',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      payload: { session_id: 'sess-3', hook_event_name: 'Stop', cwd: '/tmp' }
    })
  })
  expect(res.status).toBe(204)

  relay.replayCachedPayloadsForPanes()
  relay.stop()

  // The spooled PreToolUse must not replay after the live Stop.
  expect(forwarded.some((e) => e.hookEventName === 'PreToolUse')).toBe(false)
  expect(forwarded.map((e) => e.hookEventName)).toEqual(['Stop', 'Stop'])
})
