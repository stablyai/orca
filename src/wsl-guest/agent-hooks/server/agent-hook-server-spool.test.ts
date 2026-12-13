import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentHookRelayEnvelope } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { AgentHookServer } from '../../../main/agent-hooks/server/agent-hook-server'
import {
  TERMINAL_MODEL_WAIT_MS,
  type TerminalModelWait
} from '../../../main/agent-hooks/server/server-model-wait'
import { buildBody } from '../../../main/agent-hooks/server/testing/server.test-fixtures'
import { createHookListenerState } from '../../../shared/agent-hook-listener/listener-state'
import { normalizeHookPayload } from '../../../shared/agent-hook-listener/normalization/normalize-hook-payload'
import { buildRelayHookEnvelope } from '../publication/agent-hook-envelope-build'
import { RelayAgentHookServer } from './agent-hook-server'

vi.mock('../../../main/telemetry/client', () => ({ track: vi.fn() }))
vi.mock('../../../main/telemetry/cohort-classifier', () => ({ getCohortAtEmit: () => ({}) }))

const FIXED_NOW = new Date('2026-12-13T12:00:00Z').getTime()
const dirs: string[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(FIXED_NOW)
})

afterEach(() => {
  vi.useRealTimers()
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
      record(FIXED_NOW - 30_000, { hook_event_name: 'UserPromptSubmit', prompt: 'Run long bash' }),
      record(FIXED_NOW - 20_000, {
        hook_event_name: 'PreToolUse',
        tool_name: 'Bash',
        tool_use_id: 'tool-lead',
        tool_input: { command: 'sleep 840' }
      }),
      record(FIXED_NOW - 15_000, {
        hook_event_name: 'PreToolUse',
        agent_id: 'sub-1',
        tool_name: 'Read',
        tool_use_id: 'tool-sub',
        tool_input: { file_path: '/tmp/a' }
      }),
      record(FIXED_NOW - 10_000, {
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
      spooledAgeMs: e.spooledAgeMs
    }))
  ).toEqual([
    {
      hookEventName: 'UserPromptSubmit',
      toolUseId: undefined,
      isReplay: true,
      spooledAgeMs: 30_000
    },
    { hookEventName: 'PreToolUse', toolUseId: 'tool-lead', isReplay: true, spooledAgeMs: 20_000 },
    { hookEventName: 'PostToolUse', toolUseId: 'tool-lead', isReplay: true, spooledAgeMs: 10_000 },
    {
      hookEventName: 'PostToolUse',
      toolUseId: 'tool-lead',
      isReplay: true,
      spooledAgeMs: undefined
    }
  ])
})

it('delivers a lone spooled lead PostToolBatch from a fresh relay and app status accepts it on a working pane', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-batch-'))
  dirs.push(endpointDir)
  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })

  const paneKey = 'tab_2:11111111-1111-4111-8111-000000000002'
  writeFileSync(
    join(spoolDir, 'pane-2.jsonl'),
    `${JSON.stringify({
      paneKey,
      tabId: 'tab_2',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      source: 'claude',
      receivedAt: FIXED_NOW - 5_000,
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

  const appServer = new AgentHookServer()
  const observed: TerminalModelWait[] = []
  appServer.setTerminalPaneLifecycle({
    ownsProcess: () => true,
    isStopping: () => false,
    isReversibleStop: () => false,
    isPlaced: () => true,
    modelWaitElapsed: async (_key, wait) => {
      observed.push(wait)
      return false
    }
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

  // Advance 10s so the spooled batch end (age 5s) is newer than the live PreToolUse and clears tool-1.
  vi.advanceTimersByTime(10_000)
  const generation = appServer.beginRemoteRelaySession('wsl:Ubuntu')
  appServer.ingestRemote(batchEnvelope!, 'wsl:Ubuntu')
  appServer.markRemoteRelaySessionCaughtUp('wsl:Ubuntu', generation)
  const stored = appServer.getStatusSnapshot().find((row) => row.paneKey === paneKey)
  expect(stored && 'spooledAgeMs' in stored).toBe(false)

  await vi.advanceTimersByTimeAsync(TERMINAL_MODEL_WAIT_MS)
  expect(observed).toHaveLength(1)
  expect(observed[0].toolMaybeOpen).toBe(false)
})

it('drops queued spooled events for a pane when a live Stop arrives before attach replay', async () => {
  const endpointDir = mkdtempSync(join(tmpdir(), 'orca-relay-live-supersede-'))
  dirs.push(endpointDir)
  const spoolDir = join(endpointDir, 'spool')
  mkdirSync(spoolDir, { recursive: true })

  const paneKey = 'tab_3:11111111-1111-4111-8111-000000000003'
  writeFileSync(
    join(spoolDir, 'pane-3.jsonl'),
    `${JSON.stringify({
      paneKey,
      tabId: 'tab_3',
      worktreeId: 'wt-1',
      env: 'remote',
      version: '1',
      source: 'claude',
      receivedAt: FIXED_NOW - 10_000,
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
