import { expect, it } from 'vitest'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
import { diffNativeChatTaskLists, normalizeNativeChatTaskList } from './native-chat-task-list'
import {
  ACP_STANDARD_PLAN_ID,
  acpNamedPlanId,
  projectNativeChatTaskListFrames,
  readAntigravityPlanFrame
} from './native-chat-task-list-frames'
import {
  buildNativeChatTaskListRows,
  nativeChatTaskListPredecessors,
  workRunTaskListPredecessors
} from './native-chat-task-list-history'
import { nativeChatDockedTaskList } from './native-chat-task-list-state'

const st = (title: string, status: string) => ({ title, status })
const tk = (content: string, status: string) => ({ content, status })
const msg = (
  id: string,
  role: NativeChatMessage['role'],
  blocks: NativeChatMessage['blocks']
): NativeChatMessage => ({ id, role, source: 'transcript', timestamp: 1, blocks })

function stepCall(
  id: string,
  input: unknown,
  state: NativeChatToolCallBlock['state'] = 'completed'
) {
  const call: NativeChatToolCallBlock = { type: 'tool-call', name: 'update_steps', input, state }
  return { call, msg: msg(id, 'assistant', [call]) }
}

function frameMsg(
  id: string,
  kind: 'plan' | 'plan_update' | 'plan_removed',
  payload: unknown,
  truncated = false
) {
  const head = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const providerFrame = {
    provider: 'antigravity',
    kind,
    payload: { head, byteLength: 1, digest: 'd', truncated }
  }
  return msg(id, 'system', [{ type: 'text', text: `antigravity · ${kind}`, providerFrame }])
}

it('normalizes update_steps arrays/JSON strings and diffs skipped/failed statuses', () => {
  const pairs = [
    ['A', 'done', 'completed'],
    ['B', 'in_progress', 'in_progress'],
    ['C', 'skipped', 'skipped'],
    ['D', 'failed', 'failed'],
    ['E', 'pending', 'pending']
  ] as const
  const raw = pairs.map(([t, s]) => st(t, s))
  const tasks = pairs.map(([t, , s]) => tk(t, s))
  expect(normalizeNativeChatTaskList('update_steps', { steps: raw })).toEqual({ tasks })
  expect(normalizeNativeChatTaskList('update_steps', { steps: JSON.stringify(raw) })).toEqual({
    tasks
  })
  const a = normalizeNativeChatTaskList('update_steps', {
    steps: [st('X', 'in_progress'), st('Y', 'pending')]
  })!
  const b = normalizeNativeChatTaskList('update_steps', {
    steps: [st('X', 'failed'), st('Y', 'skipped')]
  })!
  expect(diffNativeChatTaskLists(a, b)).toEqual([
    { kind: 'failed', task: tk('X', 'failed') },
    { kind: 'skipped', task: tk('Y', 'skipped') }
  ])
})

it('scopes removals, truncated replacements, and running empty calls in the dock', () => {
  const items = (id: string, planId: string, content: string, status: string) =>
    frameMsg(id, 'plan_update', {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId, entries: [{ content, priority: 'high', status }] }
    })
  const rmB = frameMsg('rb', 'plan_removed', { sessionUpdate: 'plan_removed', planId: 'b' })
  const msgs = projectNativeChatTaskListFrames(
    foldToolMessages([
      items('pa', 'a', 'Keep A', 'in_progress'),
      items('pb', 'b', 'Drop B', 'pending'),
      rmB
    ])
  )
  const keepA = { planId: acpNamedPlanId('a'), tasks: [tk('Keep A', 'in_progress')] }
  expect(nativeChatDockedTaskList(msgs)).toEqual(keepA)
  const emptyRunning = stepCall('r', { steps: [] }, 'running').msg
  expect(nativeChatDockedTaskList([...msgs, emptyRunning])).toEqual(keepA)
  const md = `{"sessionUpdate":"plan_update","plan":{"type":"markdown","planId":"a","content":"${'x'.repeat(20_000)}`
  expect(nativeChatDockedTaskList([...msgs, frameMsg('md', 'plan_update', md, true)])).toBeNull()
  const decoyHead =
    '{"_meta":{"plan":{"type":"markdown","planId":"d"}},"plan":{"type":"items","planId":"a","entries":['
  const decoy = {
    provider: 'antigravity',
    kind: 'plan_update',
    payload: { head: decoyHead, truncated: true }
  }
  expect(readAntigravityPlanFrame(decoy)).toBeNull()
  const emptyStd = {
    provider: 'antigravity',
    kind: 'plan',
    payload: {
      head: '{"sessionUpdate":"plan","entries":[{"content":"  ","status":"pending"}]}',
      truncated: false
    }
  }
  expect(readAntigravityPlanFrame(emptyStd)).toEqual({
    kind: 'removed',
    planId: ACP_STANDARD_PLAN_ID
  })
})

it('isolates interleaved plans, work runs without pre-history, and removal resets', () => {
  const lead = msg('lead', 'assistant', [{ type: 'text', text: 'Plan' }])
  const p = (id: string, plan: string, status: string) =>
    stepCall(id, { planId: acpNamedPlanId(plan), steps: [st(`${plan}1`, status)] })
  const [a1, b1, a2, a3] = [
    p('a1', 'A', 'pending'),
    p('b1', 'B', 'pending'),
    p('a2', 'A', 'done'),
    p('a3', 'A', 'pending')
  ]
  const rmA = frameMsg('rm-a', 'plan_removed', { sessionUpdate: 'plan_removed', planId: 'A' })
  const run = [lead, a1.msg, b1.msg, a2.msg, a3.msg]
  const prev = workRunTaskListPredecessors(
    run,
    lead,
    nativeChatTaskListPredecessors([lead, a1.msg, b1.msg, a2.msg, rmA, a3.msg])
  )
  const { rows } = buildNativeChatTaskListRows([a1.call, b1.call, a2.call, a3.call], prev)
  expect([
    rows.get(a1.call)?.previous,
    rows.get(b1.call)?.previous,
    rows.get(a2.call)?.previous?.tasks,
    rows.get(a3.call)?.previous
  ]).toEqual([undefined, undefined, [tk('A1', 'pending')], undefined])
})
