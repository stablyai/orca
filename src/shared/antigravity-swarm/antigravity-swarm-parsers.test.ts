import { describe, expect, it } from 'vitest'
import {
  buildChannelRegistry,
  channelMentions,
  deriveSwarmBoard,
  extractPostedScreenshots,
  mentionsOf,
  visibleUnreadCount,
  type RawSwarmBoardLine
} from './antigravity-swarm-channels'
import {
  computeSwarmStepFailure,
  computeSwarmSystemAttention,
  deriveSwarmMemberStatus,
  extractSwarmMemberTranscriptEntries,
  stopNoticeFromMessage,
  summarizeSwarmTranscriptLines,
  SWARM_STEP_ERROR_SETTLE_MS,
  SWARM_STUCK_MS
} from './antigravity-swarm-transcript-summary'
import {
  parseSwarmAnchor,
  parseSwarmMembers,
  parseSwarmPlan,
  sanitizeSwarmView
} from './antigravity-swarm-view-sanitize'
import {
  isAgentScratchRepoRootPath,
  isAgentScratchWorktreePath,
  isAntigravitySwarmWorktreePath
} from '../worktree/visibility/agent-scratch-worktrees'

describe('antigravity swarm mentions, channels, screenshots, and graph edges', () => {
  it('matches word-boundary mentions, case-insensitive copy prefixes, and @all', () => {
    const names = ['coordinator', 'worker-1', 'worker-2', 'core-data']
    expect(
      mentionsOf('Hey @WORKER, check @Core-Data! Ignore foo@worker and @worker-10', names)
    ).toEqual({
      mentions: ['worker-1', 'worker-2', 'core-data'],
      all: false
    })
    expect(mentionsOf('@ALL status update', names)).toEqual({
      mentions: [],
      all: true
    })
    expect(mentionsOf('email user@all.com should not trigger', names)).toEqual({
      mentions: [],
      all: false
    })
  })

  it('parses @#channel mentions and computes historical unread excluding control lines', () => {
    expect(
      channelMentions('Ping @#Backend, @#all, @#here, @#main, foo@#ignored, @#bad_name, @#backend')
    ).toEqual(['backend', 'main'])

    const msgs: RawSwarmBoardLine[] = [
      {
        seq: 1,
        agent: 'coordinator',
        text: 'created',
        control: { op: 'create', channel: 'backend', topic: 'API' }
      },
      { seq: 2, agent: 'alice', channel: 'backend', text: 'before bob subscribed' },
      {
        seq: 3,
        agent: 'coordinator',
        text: 'sub bob',
        control: {
          op: 'subscribe',
          channel: 'backend',
          members: ['bob'],
          prev: { bob: [] },
          next: { bob: ['backend'] }
        }
      },
      { seq: 4, agent: 'alice', channel: 'backend', text: 'visible to bob' },
      { seq: 5, agent: 'alice', channel: 'other', text: 'pings @#backend while active' },
      {
        seq: 6,
        agent: 'coordinator',
        text: 'archived',
        control: { op: 'archive', channel: 'backend' }
      },
      { seq: 7, agent: 'alice', channel: 'other', text: 'pings @#backend after archive' }
    ]
    const registry = buildChannelRegistry(msgs)
    expect(registry).toEqual([
      { name: 'backend', topic: 'API', createdBy: 'coordinator', archived: true }
    ])
    // Bob sees seq 4 (in backend after subscribe) and seq 5 (@#backend while active); control lines 1,3,6 and post-archive 7 do not count.
    expect(visibleUnreadCount('bob', 'worker', ['backend'], msgs, 0, registry)).toBe(2)
    expect(visibleUnreadCount('bob', 'worker', ['backend'], msgs, 4, registry)).toBe(1)
  })

  it('extracts worker-only Screenshot: refs with 80-char caption clamp and 24-frame cap', () => {
    const roster = {
      coordinator: { role: 'coordinator' },
      narrator: { role: 'worker' },
      'monitor-1': { role: 'worker' },
      'ui-worker': { role: 'worker' }
    }
    const longCaption = 'x'.repeat(100)
    const msgs: RawSwarmBoardLine[] = [
      { seq: 1, agent: 'coordinator', text: 'Screenshot: /brain/c/coord.png | ignored brief' },
      { seq: 2, agent: 'narrator', text: 'Screenshot: /brain/c/narr.png | ignored narrator' },
      { seq: 3, agent: 'monitor-1', text: 'Screenshot: /brain/c/mon.png | ignored monitor' },
      {
        seq: 4,
        agent: 'ui-worker',
        text: `  - Screenshot: \`/brain/c/first.png\` | ${longCaption}`
      },
      ...Array.from({ length: 25 }, (_, i) => ({
        seq: 5 + i,
        agent: 'ui-worker',
        text: `Screenshot: /brain/c/frame-${i}.png | frame ${i}`
      }))
    ]
    const frames = extractPostedScreenshots(roster, msgs)
    expect(frames).toHaveLength(24)
    expect(frames[0]).toEqual({ path: '/brain/c/frame-1.png', seq: 6, caption: 'frame 1' })
    expect(frames.at(-1)).toEqual({ path: '/brain/c/frame-24.png', seq: 29, caption: 'frame 24' })

    const single = extractPostedScreenshots(roster, [
      ...msgs.slice(0, 4),
      {
        seq: 40,
        agent: 'ui-worker',
        text: 'Screenshot: `C:\\Users\\alice\\.gemini\\antigravity-cli\\brain\\c\\win.png` | Windows capture'
      }
    ])
    expect(single).toEqual([
      { path: '/brain/c/first.png', seq: 4, caption: 'x'.repeat(80) },
      {
        path: 'C:\\Users\\alice\\.gemini\\antigravity-cli\\brain\\c\\win.png',
        seq: 40,
        caption: 'Windows capture'
      }
    ])
  })

  it('builds @mention interaction edges between coordinator and task workers, excluding role workers', () => {
    const roster = {
      coordinator: { role: 'coordinator' },
      'worker-1': { role: 'worker' },
      narrator: { role: 'narrator' },
      'monitor-1': { role: 'worker' }
    }
    const msgs: RawSwarmBoardLine[] = [
      { seq: 1, agent: 'coordinator', text: '@worker-1 @narrator start' },
      { seq: 2, agent: 'worker-1', text: '@all done' },
      { seq: 3, agent: 'narrator', text: '@coordinator summary' },
      { seq: 4, agent: 'monitor-1', text: '@worker-1 check' }
    ]
    const derived = deriveSwarmBoard(roster, msgs)
    expect(derived.edges).toEqual([
      { from: 'coordinator', to: 'worker-1', count: 1, direct: 1, viaAll: 0 },
      { from: 'worker-1', to: 'coordinator', count: 1, direct: 0, viaAll: 1 }
    ])
  })
})

describe('antigravity swarm metadata parsers and view.json sanitizer', () => {
  it('parses swarm.json anchors, members.json role workers, and plan.json', () => {
    expect(
      parseSwarmAnchor(JSON.stringify({ backend: 'remote-db', swarm_id: 's1', db: 'prod' }))
    ).toEqual({
      backend: 'remote-db',
      swarmId: 's1',
      db: 'prod',
      isLocal: false
    })
    expect(parseSwarmAnchor('x'.repeat(5000))).toBeNull()

    const roster = parseSwarmMembers(
      JSON.stringify({
        title: 'Demo Swarm',
        members: {
          coordinator: { conversation_id: 'conv-coord', role: 'coordinator', model: 'gemini-3' },
          'narrator-2': { conversation_id: 'conv-narr', role: 'worker', phase: 'RUNNING' },
          'worker-1': {
            conversation_id: 'conv-w1',
            role: 'worker',
            desired_model: 'gemini-2.5',
            desired_state: 'KILLED'
          }
        }
      })
    )
    expect(roster?.title).toBe('Demo Swarm')
    expect(roster?.members['narrator-2'].role).toBe('narrator')
    expect(roster?.members['narrator-2'].roleWorker).toBe(true)
    expect(roster?.members['narrator-2'].narratorRank).toBe(2)
    expect(roster?.members['worker-1'].killed).toBe(true)
    expect(roster?.members['worker-1'].model).toBe('gemini-2.5')

    const plan = parseSwarmPlan(
      JSON.stringify({
        goal: { title: 'Ship Swarm', line: 'All surfaces' },
        tasks: { 'worker-1': 'Build engine' },
        threads: [{ id: 't-core', title: 'Core', goal: 'RPC', tasks: ['worker-1'] }]
      })
    )
    expect(plan).toEqual({
      goal: { title: 'Ship Swarm', line: 'All surfaces' },
      tasks: { 'worker-1': 'Build engine' },
      threads: [{ id: 't-core', title: 'Core', goal: 'RPC', tasks: ['worker-1'] }]
    })
  })

  it('sanitizes untrusted view.json with closed enums, verified refs, and allowlisted actions', () => {
    const view = sanitizeSwarmView(
      {
        version: 2,
        as_of_seq: 5,
        headline: 'Progress',
        attention: [
          {
            id: 'BAD ID!!',
            kind: 'injected_kind',
            severity: 'CRITICAL',
            title: 'Fallback item',
            refs: [],
            actions: [
              { type: 'url', target: 'http://docs.google.com/doc' },
              { type: 'url', target: 'https://evil.example.com/phish' },
              { type: 'url', target: 'https://user:pass@docs.google.com/doc' },
              { type: 'file', target: '/etc/passwd' },
              { type: 'board_post', target: 99 }
            ]
          },
          {
            id: 'need-review',
            kind: 'decision',
            severity: 'high',
            title: 'Approve migration',
            refs: [{ seq: 3 }, { seq: 10 }, { member: 'worker-1' }, { member: 'ghost' }],
            actions: [
              { type: 'open_conv', target: 'worker-1' },
              { type: 'board_post', target: '4' },
              { type: 'url', target: 'https://docs.google.com/document/d/1' },
              { type: 'file', target: '/brain/c/report.md' },
              { type: 'file', target: 'C:\\brain\\c\\win-report.md' }
            ]
          }
        ],
        workstreams: [{ id: 'ws-1', title: 'Engine', state: 'BOGUS', owners: ['worker-1'] }]
      },
      {
        head: 5,
        members: [{ name: 'worker-1', conversationId: 'conv-w1' }],
        allowedFiles: new Set(['/brain/c/report.md', 'C:\\brain\\c\\win-report.md'])
      }
    )

    expect(view?.attention).toHaveLength(2)
    // Sorted: decision/high before fyi/low
    expect(view?.attention[0]).toMatchObject({
      id: 'need-review',
      kind: 'decision',
      severity: 'high',
      uncited: false,
      refs: [
        { seq: 3, unverified: false },
        { seq: 10, unverified: true },
        { member: 'worker-1', unverified: false },
        { member: 'ghost', unverified: true }
      ],
      actions: [
        { type: 'open_conv', target: 'worker-1', label: 'Open worker-1' },
        { type: 'board_post', target: 4, label: '#4' },
        { type: 'url', target: 'https://docs.google.com/document/d/1', label: 'docs.google.com' },
        { type: 'file', target: '/brain/c/report.md', label: 'report.md' },
        { type: 'file', target: 'C:\\brain\\c\\win-report.md', label: 'win-report.md' }
      ]
    })
    expect(view?.attention[1]).toMatchObject({
      id: '',
      kind: 'fyi',
      severity: 'low',
      uncited: true,
      actions: []
    })
    expect(view?.workstreams[0].state).toBe('queued')
  })
})

describe('antigravity swarm transcript summary, background commands, and attention', () => {
  it('keeps working while non-daemon background run_command is active and clears on kill/notice/undelivered', () => {
    const startBg = [
      JSON.stringify({
        step_index: 0,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'run_command', args: { toolSummary: '"Run vitest"', IsDaemon: 'false' } },
          { name: 'swarm_wait', args: { since: '1' } }
        ]
      }),
      JSON.stringify({
        step_index: 1,
        type: 'GENERIC',
        status: 'RUNNING',
        content: 'Tool is running as a background task with task id: conv-1/task-9'
      }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'parked' })
    ]

    const active = summarizeSwarmTranscriptLines(startBg, startBg.length, 1000)
    expect(active.idle).toBe(false)
    expect(active.background).toBe(true)
    expect(active.activity).toBe('Run vitest')
    expect(deriveSwarmMemberStatus({ killed: false, wakeMode: 'mentions' }, active)).toBe('working')

    // Cleared by undelivered completion message
    const stopNotice = stopNoticeFromMessage('conv-1/task-9', 'Task id "conv-1/task-9" finished')
    const clearedByUndelivered = summarizeSwarmTranscriptLines(startBg, startBg.length, 1000, [
      stopNotice
    ])
    expect(clearedByUndelivered.idle).toBe(true)
    expect(clearedByUndelivered.background).toBe(false)

    // Cleared by manage_task kill
    const withKill = [
      ...startBg,
      JSON.stringify({
        step_index: 3,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'manage_task', args: { Action: '"kill"', TaskId: '"task-9"' } },
          { name: 'swarm_wait', args: { since: '2' } }
        ]
      }),
      JSON.stringify({ step_index: 4, type: 'GENERIC', status: 'DONE', content: 'killed' }),
      JSON.stringify({ step_index: 5, type: 'GENERIC', status: 'DONE', content: 'parked' })
    ]
    const killedSummary = summarizeSwarmTranscriptLines(withKill, withKill.length, 2000)
    expect(killedSummary.idle).toBe(true)
    expect(killedSummary.background).toBe(false)

    // Daemon commands do NOT keep status working
    const daemonLines = [
      JSON.stringify({
        step_index: 0,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'run_command', args: { toolSummary: '"Dev server"', IsDaemon: 'true' } },
          { name: 'swarm_wait', args: { since: '1' } }
        ]
      }),
      JSON.stringify({
        step_index: 1,
        type: 'GENERIC',
        status: 'RUNNING',
        content: 'background task with task id: conv-1/daemon-1'
      }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', status: 'DONE', content: 'parked' })
    ]
    const daemonSummary = summarizeSwarmTranscriptLines(daemonLines, daemonLines.length, 1000)
    expect(daemonSummary.idle).toBe(true)
    expect(daemonSummary.background).toBe(false)
  })

  it('emits quota, error, stuck, and approval system attention alerts', () => {
    const now = 20 * 60 * 1000
    const quotaSummary = summarizeSwarmTranscriptLines(
      [JSON.stringify({ step_index: 0, type: 'ERROR_MESSAGE', error: '429 RESOURCE_EXHAUSTED' })],
      1,
      now - 1000
    )
    expect(computeSwarmStepFailure(quotaSummary, now)).toEqual({
      kind: 'quota',
      text: '429 RESOURCE_EXHAUSTED'
    })

    const toolErrSummary = summarizeSwarmTranscriptLines(
      [JSON.stringify({ step_index: 0, type: 'GENERIC', status: 'ERROR', error: 'boom' })],
      1,
      now - SWARM_STEP_ERROR_SETTLE_MS + 1000
    )
    expect(computeSwarmStepFailure(toolErrSummary, now)).toBeNull()
    expect(computeSwarmStepFailure(toolErrSummary, now + 2000)).toEqual({
      kind: 'error',
      text: 'boom'
    })

    const approvalSummary = summarizeSwarmTranscriptLines(
      [
        JSON.stringify({
          step_index: 0,
          type: 'PLANNER_RESPONSE',
          tool_calls: [{ name: 'ask_question', args: {} }]
        })
      ],
      1,
      now - 1000
    )
    expect(approvalSummary.approvalPending).toBe(true)

    const alerts = computeSwarmSystemAttention(
      [
        {
          name: 'worker-1',
          conversationId: 'c1',
          role: 'worker',
          killed: false,
          narrator: false,
          roleWorker: false,
          status: 'working',
          failure: { kind: 'quota', text: '429' },
          transcriptMtime: now - 1000,
          replied: false,
          replyAsk: ''
        },
        {
          name: 'worker-2',
          conversationId: 'c2',
          role: 'worker',
          killed: false,
          narrator: false,
          roleWorker: false,
          status: 'working',
          failure: null,
          background: false,
          transcriptMtime: now - SWARM_STUCK_MS - 5000,
          replied: false,
          replyAsk: ''
        },
        {
          name: 'worker-3',
          conversationId: 'c3',
          role: 'worker',
          killed: false,
          narrator: false,
          roleWorker: false,
          status: 'working',
          failure: null,
          approvalPending: true,
          transcriptMtime: now - 1000,
          replied: false,
          replyAsk: ''
        }
      ],
      now
    )
    expect(alerts.map((a) => `${a.member}:${a.kind}`)).toEqual([
      'worker-1:quota',
      'worker-2:stuck',
      'worker-3:approval'
    ])
  })

  it('extracts bounded member transcript entries with backward paging', () => {
    const lines = Array.from({ length: 6 }, (_, i) =>
      JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', content: `step ${i}` })
    )
    const page1 = extractSwarmMemberTranscriptEntries(lines, { limit: 2 })
    expect(page1.totalSteps).toBe(6)
    expect(page1.hasMore).toBe(true)
    expect(page1.entries.map((e) => e.stepIndex)).toEqual([4, 5])

    const page2 = extractSwarmMemberTranscriptEntries(lines, { limit: 2, beforeStep: 4 })
    expect(page2.hasMore).toBe(true)
    expect(page2.entries.map((e) => e.stepIndex)).toEqual([2, 3])
  })

  it('ignores non-scalar tool and background-command arguments without throwing', () => {
    const poisoned = { toString: 0 }
    const lines = [
      JSON.stringify({
        step_index: 0,
        type: 'PLANNER_RESPONSE',
        tool_calls: [
          { name: 'read_file', args: { Path: poisoned } },
          { name: 'run_command', args: { toolSummary: poisoned, IsDaemon: poisoned } },
          { name: 'run_command', args: { toolSummary: '"Daemon bool"', IsDaemon: true } },
          { name: 'run_command', args: { toolSummary: '"Daemon quoted"', IsDaemon: '"true"' } },
          { name: 'manage_task', args: { Action: poisoned, TaskId: poisoned } },
          { name: 'swarm_wait', args: { since: '1' } }
        ]
      }),
      JSON.stringify({ step_index: 1, type: 'GENERIC', status: 'DONE', content: 'ok' }),
      JSON.stringify({
        step_index: 2,
        type: 'GENERIC',
        status: 'RUNNING',
        content: 'background task with task id: conv-1/task-bad'
      }),
      JSON.stringify({
        step_index: 3,
        type: 'GENERIC',
        status: 'RUNNING',
        content: 'background task with task id: conv-1/task-d1'
      }),
      JSON.stringify({
        step_index: 4,
        type: 'GENERIC',
        status: 'RUNNING',
        content: 'background task with task id: conv-1/task-d2'
      }),
      JSON.stringify({ step_index: 5, type: 'GENERIC', status: 'DONE', content: 'ok' }),
      JSON.stringify({ step_index: 6, type: 'GENERIC', status: 'DONE', content: 'parked' })
    ]

    const summary = summarizeSwarmTranscriptLines(lines, lines.length, 3000)
    expect(summary.bgCommands).toEqual([['conv-1/task-bad', 'run_command']])
    expect(summary.activity).toBe('run_command')

    const extracted = extractSwarmMemberTranscriptEntries(lines, { limit: 10 })
    expect(extracted.entries[0]?.toolNames).toContain('read_file')
  })
})

describe('antigravity swarm scratch worktree classification', () => {
  it('classifies Antigravity swarm-* worktrees as scratch across platforms without affecting user workspaces', () => {
    const cliWorktree =
      '/home/alice/.gemini/antigravity-cli/worktrees/c915ed87-1168-4d35-be2a-713cd9d9641f/swarm-core-data-0a1fb089-orca'
    const slotWorktree =
      '/home/alice/.config/Orca/antigravity-session-slots/slot-abc/worktrees/v1/corp/alice/leaf-1/swarm-ui-deadbeef-repo'
    const winWorktree =
      'C:\\Users\\alice\\.gemini\\antigravity-cli\\worktrees\\11111111-2222-3333-4444-555555555555\\swarm-worker-1234-repo'
    const userWorktree = '/home/alice/orca/workspaces/orca/swarm-ui-feature'

    expect(isAntigravitySwarmWorktreePath(cliWorktree)).toBe(true)
    expect(isAntigravitySwarmWorktreePath(slotWorktree)).toBe(true)
    expect(isAntigravitySwarmWorktreePath(winWorktree)).toBe(true)
    expect(isAgentScratchWorktreePath('/home/alice/repo', cliWorktree, [])).toBe(true)
    expect(isAgentScratchRepoRootPath(cliWorktree)).toBe(true)

    expect(isAntigravitySwarmWorktreePath(userWorktree)).toBe(false)
    expect(isAgentScratchWorktreePath('/home/alice/repo', userWorktree, [])).toBe(false)
    expect(isAgentScratchRepoRootPath(userWorktree)).toBe(false)
  })
})
