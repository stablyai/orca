import { expect, it } from 'vitest'
import type { NativeChatMessage, NativeChatToolCallBlock } from '../../native-chat-types'
import { foldToolMessages } from '../../tools/native-chat-tool-fold'
import { diffNativeChatTaskLists, normalizeNativeChatTaskList } from './native-chat-task-list'
import { projectNativeChatTaskListFrames } from './native-chat-task-list-frames'
import {
  buildNativeChatTaskListRows,
  nativeChatTaskListPredecessors
} from './native-chat-task-list-history'
import {
  nativeChatDockedTaskList,
  nativeChatLatestTaskList,
  nativeChatTurnTaskLists
} from './native-chat-task-list-state'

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

const frameMsg = (id: string, kind: 'plan_update' | 'plan_removed', payload: unknown) =>
  msg(id, 'system', [
    {
      type: 'text',
      text: `antigravity · ${kind}`,
      providerFrame: {
        provider: 'antigravity',
        kind,
        payload: { head: JSON.stringify(payload), byteLength: 1, digest: 'd', truncated: false }
      }
    }
  ])

it('normalizes update_steps arrays/JSON strings and diffs skipped/failed statuses', () => {
  const s = (title: string, status: string) => ({ title, status })
  const t = (content: string, status: string) => ({ content, status })
  const raw = [
    s('A', 'done'),
    s('B', 'in_progress'),
    s('C', 'skipped'),
    s('D', 'failed'),
    s('E', 'pending')
  ]
  const tasks = [
    t('A', 'completed'),
    t('B', 'in_progress'),
    t('C', 'skipped'),
    t('D', 'failed'),
    t('E', 'pending')
  ]
  expect(normalizeNativeChatTaskList('update_steps', { steps: raw })).toEqual({ tasks })
  expect(normalizeNativeChatTaskList('update_steps', { steps: JSON.stringify(raw) })).toEqual({
    tasks
  })
  const prev = normalizeNativeChatTaskList('update_steps', {
    steps: [s('X', 'in_progress'), s('Y', 'pending')]
  })!
  const next = normalizeNativeChatTaskList('update_steps', {
    steps: [s('X', 'failed'), s('Y', 'skipped')]
  })!
  expect(diffNativeChatTaskLists(prev, next)).toEqual([
    { kind: 'failed', task: t('X', 'failed') },
    { kind: 'skipped', task: t('Y', 'skipped') }
  ])
})

it('projects historical ACP frames and isolates named plan dock & predecessor history', () => {
  const items = (id: string, planId: string, content: string, status: string) =>
    frameMsg(id, 'plan_update', {
      sessionUpdate: 'plan_update',
      plan: { type: 'items', planId, entries: [{ content, priority: 'high', status }] }
    })
  const msgs = projectNativeChatTaskListFrames(
    foldToolMessages([
      items('pa', 'a', 'Keep A', 'in_progress'),
      items('pb', 'b', 'Drop B', 'pending'),
      frameMsg('rb', 'plan_removed', { sessionUpdate: 'plan_removed', planId: 'b' })
    ])
  )
  const keepA = { planId: 'acp-plan:a', tasks: [{ content: 'Keep A', status: 'in_progress' }] }
  expect(nativeChatDockedTaskList(msgs)).toEqual(keepA)
  expect(nativeChatDockedTaskList([...msgs, stepCall('r', { steps: [] }, 'running').msg])).toEqual(
    keepA
  )
  const clearA = frameMsg('md', 'plan_update', {
    sessionUpdate: 'plan_update',
    plan: { type: 'markdown', planId: 'a', content: '# Plan' }
  })
  expect(nativeChatDockedTaskList([...msgs, clearA])).toBeNull()

  const p = (id: string, plan: string, status: string) =>
    stepCall(id, { planId: `acp-plan:${plan}`, steps: [{ title: `${plan}1`, status }] })
  const [a1, b1, a2, a3] = [
    p('a1', 'A', 'pending'),
    p('b1', 'B', 'pending'),
    p('a2', 'A', 'done'),
    p('a3', 'A', 'pending')
  ]
  const rmA = frameMsg('rm-a', 'plan_removed', { sessionUpdate: 'plan_removed', planId: 'A' })
  const history = nativeChatTaskListPredecessors([a1.msg, b1.msg, a2.msg, rmA, a3.msg])
  const prevOf = (x: typeof a1) =>
    buildNativeChatTaskListRows([x.call], history.get(x.msg.id)).rows.get(x.call)?.previous
  expect([prevOf(a1), prevOf(b1), prevOf(a2)?.tasks, prevOf(a3)]).toEqual([
    undefined,
    undefined,
    [{ content: 'A1', status: 'pending' }],
    undefined
  ])
})

it('moves a turn task list from the composer dock to its originating turn when a new user turn begins', () => {
  const u1 = msg('u1', 'user', [{ type: 'text', text: 'do task 1' }])
  const step1a = stepCall('t1a', {
    steps: [
      { title: 'Step 1', status: 'in_progress' },
      { title: 'Step 2', status: 'pending' }
    ]
  }).msg
  const step1b = stepCall('t1b', {
    steps: [
      { title: 'Step 1', status: 'done' },
      { title: 'Step 2', status: 'done' }
    ]
  }).msg
  const a1 = msg('a1', 'assistant', [{ type: 'text', text: 'done 1' }])
  const u2 = msg('u2', 'user', [{ type: 'text', text: 'follow up' }])
  const a2 = msg('a2', 'assistant', [{ type: 'text', text: 'answer' }])
  const u3 = msg('u3', 'user', [{ type: 'text', text: 'do task 3' }])
  const step3 = stepCall('t3', {
    steps: [{ title: 'Step 3', status: 'in_progress' }]
  }).msg

  const turn1Msgs = [u1, step1a, step1b, a1]
  const turn1Keys = ['turn-1', 'turn-1', 'turn-1', 'turn-1']
  expect(nativeChatDockedTaskList(turn1Msgs)?.tasks).toEqual([
    { content: 'Step 1', status: 'completed' },
    { content: 'Step 2', status: 'completed' }
  ])
  expect(nativeChatTurnTaskLists(turn1Msgs, turn1Keys).size).toBe(0)

  const twoTurnMsgs = [...turn1Msgs, u2, a2]
  const twoTurnKeys = [...turn1Keys, 'turn-2', 'turn-2']
  expect(nativeChatDockedTaskList(twoTurnMsgs)).toBeNull()
  expect(nativeChatTurnTaskLists(twoTurnMsgs, twoTurnKeys).get('turn-1')?.tasks).toEqual([
    { content: 'Step 1', status: 'completed' },
    { content: 'Step 2', status: 'completed' }
  ])
  expect(nativeChatTurnTaskLists(twoTurnMsgs, twoTurnKeys).has('turn-2')).toBe(false)

  const threeTurnMsgs = [...twoTurnMsgs, u3, step3]
  const threeTurnKeys = [...twoTurnKeys, 'turn-3', 'turn-3']
  expect(nativeChatDockedTaskList(threeTurnMsgs)?.tasks).toEqual([
    { content: 'Step 3', status: 'in_progress' }
  ])
  const anchored = nativeChatTurnTaskLists(threeTurnMsgs, threeTurnKeys)
  expect(anchored.get('turn-1')?.tasks).toEqual([
    { content: 'Step 1', status: 'completed' },
    { content: 'Step 2', status: 'completed' }
  ])
  expect(anchored.has('turn-3')).toBe(false)

  // Held and committed same-turn steers stay in the current turn and must not clear the dock.
  const heldSteer: NativeChatMessage = {
    ...msg('s1', 'user', [{ type: 'text', text: 'steer mid-turn' }]),
    steers: true
  }
  const committedSteer = msg('s2', 'user', [{ type: 'text', text: 'accepted steer' }])
  expect(nativeChatDockedTaskList([u1, step1a, heldSteer])?.tasks).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])
  expect(
    nativeChatDockedTaskList([u1, step1a, heldSteer], ['turn-1', 'turn-1', undefined])?.tasks
  ).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])
  expect(
    nativeChatDockedTaskList([u1, step1a, committedSteer], ['turn-1', 'turn-1', 'turn-1'])?.tasks
  ).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])
  expect(
    nativeChatTurnTaskLists([u1, step1a, committedSteer], ['turn-1', 'turn-1', 'turn-1']).size
  ).toBe(0)

  // Latest task list across turns (used by handoff state) survives a follow-up turn without task updates.
  expect(nativeChatLatestTaskList(twoTurnMsgs)?.tasks).toEqual([
    { content: 'Step 1', status: 'completed' },
    { content: 'Step 2', status: 'completed' }
  ])

  // Subagent views (all-undefined turnKeys) still dock a task list that follows a user message.
  expect(nativeChatDockedTaskList([u1, step1a], [undefined, undefined])?.tasks).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])

  // Unsent/rejected user rows must not open a new turn or clear the active dock.
  const unsentUser: NativeChatMessage = {
    ...msg('u-unsent', 'user', [{ type: 'text', text: 'failed send' }]),
    unsent: true
  }
  expect(
    nativeChatDockedTaskList([u1, step1a, unsentUser], ['turn-1', 'turn-1', undefined])?.tasks
  ).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])
  expect(
    nativeChatTurnTaskLists([u1, step1a, unsentUser], ['turn-1', 'turn-1', undefined]).size
  ).toBe(0)

  // Earlier turns retain their historical snapshot even when a later turn reuses the shared default ACP planId.
  const defaultPlan1 = stepCall('dp1', {
    planId: 'acp-plan-default',
    steps: [{ title: 'Turn 1 plan', status: 'done' }]
  }).msg
  const defaultPlan3 = stepCall('dp3', {
    planId: 'acp-plan-default',
    steps: [{ title: 'Turn 3 plan', status: 'in_progress' }]
  }).msg
  const sharedPlanMsgs = [u1, defaultPlan1, u2, a2, u3, defaultPlan3]
  const sharedPlanKeys = ['turn-1', 'turn-1', 'turn-2', 'turn-2', 'turn-3', 'turn-3']
  const sharedPlanAnchored = nativeChatTurnTaskLists(sharedPlanMsgs, sharedPlanKeys)
  expect(sharedPlanAnchored.get('turn-1')?.tasks).toEqual([
    { content: 'Turn 1 plan', status: 'completed' }
  ])
  expect(sharedPlanAnchored.has('turn-3')).toBe(false)

  // Queued follow-ups waiting behind a running turn must not undock the active turn's task list.
  const queuedSelfKeyed: NativeChatMessage = {
    ...msg('q1', 'user', [{ type: 'text', text: 'queued next' }]),
    queued: true
  }
  const queuedPendingSend: NativeChatMessage = {
    ...msg('q2', 'user', [{ type: 'text', text: 'queued echo' }]),
    pendingSend: 'queued'
  }
  expect(
    nativeChatDockedTaskList([u1, step1a, queuedSelfKeyed], ['turn-1', 'turn-1', 'q1'])?.tasks
  ).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])
  expect(
    nativeChatTurnTaskLists([u1, step1a, queuedSelfKeyed], ['turn-1', 'turn-1', 'q1']).size
  ).toBe(0)
  expect(
    nativeChatDockedTaskList([u1, step1a, queuedPendingSend], ['turn-1', 'turn-1', undefined])
      ?.tasks
  ).toEqual([
    { content: 'Step 1', status: 'in_progress' },
    { content: 'Step 2', status: 'pending' }
  ])

  // Thread-scoped idle plan_removed (turnKey: undefined) excludes that plan from earlier inline turn lists too.
  const namedPlan = stepCall('np1', {
    planId: 'acp-plan:named',
    steps: [{ title: 'Named step', status: 'in_progress' }]
  }).msg
  const idleRemoval = frameMsg('rm-idle', 'plan_removed', {
    sessionUpdate: 'plan_removed',
    planId: 'named'
  })
  expect(
    nativeChatDockedTaskList([u1, namedPlan, idleRemoval], ['turn-1', 'turn-1', undefined])
  ).toBeNull()
  expect(
    nativeChatTurnTaskLists([u1, namedPlan, idleRemoval], ['turn-1', 'turn-1', undefined]).size
  ).toBe(0)
})
