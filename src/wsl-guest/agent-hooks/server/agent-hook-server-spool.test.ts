import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  clearPaneCacheState,
  createHookListenerState
} from '#shared/agent-hook-listener/listener-state'
import type {
  AgentHookRelayEnvelope,
  AgentHookSource
} from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { applyRelayHookEvent } from '../status/agent-hook-event-admission'
import { RelayProviderHookNormalization } from '../status/agent-hook-provider-normalization'
import { RelayAgentHookServer } from './agent-hook-server'
// Loaded up front: the code under test imports it lazily, and a cold load outlasts the wait.
import '../../../main/agent-hooks/server/agent-hook-server'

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

it.each(['ended', 'claude', 'cleared'] as const)(
  'does not resurrect stale Antigravity session or turn caches after relay %s',
  (mode) => {
    const paneKey = 'tab_4:11111111-1111-4111-8111-000000000004'
    const oldId = '11111111-1111-4111-8111-111111111111'
    const oldProc = { pid: 7001, platform: 'linux' as const, startTime: '100' }
    const base = { paneKey, tabId: 'tab_4', worktreeId: 'wt-1', env: 'remote', launchToken: 'tok' }
    const noop = () => {}
    const state = createHookListenerState()
    const norm = new RelayProviderHookNormalization()
    const host = {
      state,
      metadata: new Map(),
      isCanonicalPane: () => false,
      isPaneSurfaceRetired: () => false,
      clearPaneState: noop,
      clearAssistantMessageRetry: noop,
      forward: noop,
      checkAgentPresence: async () => {}
    }
    const send = (
      evName: string,
      payload: Record<string, unknown>,
      proc?: typeof oldProc,
      src: AgentHookSource = 'antigravity'
    ) => {
      const ev = norm.normalize(
        state,
        src,
        { ...base, ...(proc ? { agentProcess: proc } : {}), hook_event_name: evName, payload },
        'remote'
      )
      return ev ? (applyRelayHookEvent(host, ev, src, 'remote', '1') ?? ev) : null
    }
    send('TuiConversationChanged', { conversationId: oldId, agent_state: 'idle' }, oldProc)
    send(
      'PreToolUse',
      { conversationId: oldId, prompt: 'Old', toolCall: { name: 'invoke_subagent' } },
      oldProc
    )
    if (mode === 'cleared') {
      clearPaneCacheState(state, paneKey)
    } else {
      const prior = state.lastStatusByPaneKey.get(paneKey)!
      const exited = {
        ...prior,
        hookEventName: 'AgentProcessExit',
        agentPresence: { ...prior.agentPresence!, ended: true as const }
      }
      applyRelayHookEvent(host, exited, 'antigravity', 'remote', '1')
      if (mode === 'claude') {
        send('UserPromptSubmit', { session_id: 'c1', prompt: 'Other' }, undefined, 'claude')
        send('Stop', { session_id: 'c1', last_assistant_message: 'ok' }, undefined, 'claude')
      }
    }
    if (mode === 'ended') {
      expect(send('PreToolUse', { conversationId: 'sub', parentConversationId: 'new' })).toBeNull()
      expect(send('Stop', { conversationId: 'sub', fullyIdle: true })).toBeNull()
    }
    const first =
      mode === 'ended'
        ? send('Stop', { conversationId: 'new', fullyIdle: false })
        : send('PreToolUse', mode === 'cleared' ? {} : { conversationId: 'new' })
    expect(first?.providerSession).toBeUndefined()
    expect(first?.payload).toMatchObject({
      agentType: 'antigravity',
      state: 'working',
      prompt: '',
      toolName: undefined,
      ...(mode === 'ended' ? { mainAgent: { state: 'done' } } : {})
    })
    expect(send('Stop', { conversationId: 'new', fullyIdle: true })?.payload).toMatchObject({
      agentType: 'antigravity',
      state: 'done'
    })
  }
)
