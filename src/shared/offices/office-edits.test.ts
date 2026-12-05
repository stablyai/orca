import { describe, expect, it } from 'vitest'
import {
  addOffice,
  addOfficePost,
  addOfficePostSession,
  listOfficeSessions,
  removeOffice,
  setOfficeBotMode,
  setOfficeMemberEnabled,
  updateOfficeSettings,
  type OfficeSettings
} from './office-edits'
import { MAX_OFFICE_POSTS, MAX_OFFICES, normalizeOffices, type Office } from './office-record'

const settings: OfficeSettings = {
  name: '  Release   Office ',
  members: [
    { agent: 'claude', enabled: true },
    { agent: 'codex', enabled: false }
  ],
  bot: { mode: 'delegate', agent: 'claude' },
  runsIn: { worktreeId: 'repo::/work', taskGroupId: 'g1' }
}

function oneOffice(): Office[] {
  return addOffice([], { ...settings, id: 'o1', createdAt: 5 })
}

describe('offices', () => {
  it('adds an office with a tidy name and no posts', () => {
    const [office] = oneOffice()
    expect(office).toEqual({
      id: 'o1',
      name: 'Release Office',
      createdAt: 5,
      members: settings.members,
      bot: { mode: 'delegate', agent: 'claude' },
      runsIn: { worktreeId: 'repo::/work', taskGroupId: 'g1' },
      posts: []
    })
  })

  it('refuses an office without a name, a repeated id, or past the cap', () => {
    expect(addOffice([], { ...settings, name: '   ', id: 'o1', createdAt: 1 })).toEqual([])
    const offices = oneOffice()
    expect(addOffice(offices, { ...settings, id: 'o1', createdAt: 1 })).toBe(offices)
    let many: Office[] = []
    for (let i = 0; i < MAX_OFFICES + 2; i++) {
      many = addOffice(many, { ...settings, id: `o${i}`, createdAt: i })
    }
    expect(many).toHaveLength(MAX_OFFICES)
  })

  it('pauses and resumes a member, and changes the bot mode', () => {
    const offices = oneOffice()
    const paused = setOfficeMemberEnabled(offices, 'o1', 'claude', false)
    expect(paused[0].members[0]).toEqual({ agent: 'claude', enabled: false })
    expect(setOfficeMemberEnabled(paused, 'o1', 'claude', false)).toBe(paused)
    expect(setOfficeMemberEnabled(offices, 'o1', 'opencode', true)).toBe(offices)
    expect(setOfficeBotMode(offices, 'o1', 'off')[0].bot).toEqual({ mode: 'off', agent: 'claude' })
  })

  it('keeps posts and their sessions when settings change', () => {
    let offices = addOfficePost(oneOffice(), 'o1', { id: 'p1', text: ' hi ', at: 9 })
    offices = addOfficePostSession(offices, 'o1', 'p1', {
      sessionId: 's1',
      agent: 'claude',
      role: 'member',
      worktreeId: 'repo::/work',
      startedAt: 10
    })
    const renamed = updateOfficeSettings(offices, 'o1', { ...settings, name: 'Lab', runsIn: null })
    expect(renamed[0].name).toBe('Lab')
    expect(renamed[0].runsIn).toBeNull()
    expect(renamed[0].posts[0].text).toBe('hi')
    expect(renamed[0].posts[0].sessions.map((session) => session.sessionId)).toEqual(['s1'])
  })

  it('ignores empty posts, a repeated session, and keeps only the newest posts', () => {
    const offices = oneOffice()
    expect(addOfficePost(offices, 'o1', { id: 'p', text: '  ', at: 1 })).toBe(offices)
    let many = offices
    for (let i = 0; i < MAX_OFFICE_POSTS + 3; i++) {
      many = addOfficePost(many, 'o1', { id: `p${i}`, text: `post ${i}`, at: i })
    }
    expect(many[0].posts).toHaveLength(MAX_OFFICE_POSTS)
    expect(many[0].posts[0].id).toBe('p3')
    const session = {
      sessionId: 's',
      agent: 'codex' as const,
      role: 'member' as const,
      worktreeId: 'w',
      startedAt: 1
    }
    const once = addOfficePostSession(many, 'o1', 'p5', session)
    expect(addOfficePostSession(once, 'o1', 'p5', session)).toBe(once)
  })

  it('lists sessions newest first and removes an office', () => {
    let offices = addOfficePost(oneOffice(), 'o1', { id: 'p1', text: 'a', at: 1 })
    offices = addOfficePost(offices, 'o1', { id: 'p2', text: 'b', at: 2 })
    const base = {
      agent: 'claude' as const,
      role: 'member' as const,
      worktreeId: 'w',
      startedAt: 1
    }
    offices = addOfficePostSession(offices, 'o1', 'p1', { ...base, sessionId: 'old' })
    offices = addOfficePostSession(offices, 'o1', 'p2', { ...base, sessionId: 'new' })
    expect(listOfficeSessions(offices[0]).map((session) => session.sessionId)).toEqual([
      'new',
      'old'
    ])
    expect(removeOffice(offices, 'o1')).toEqual([])
  })

  it('drops unreadable saved offices, members and sessions', () => {
    const saved = normalizeOffices([
      null,
      { id: 'x', name: '' },
      {
        id: 'o1',
        name: 'Ok',
        members: [{ agent: 'claude' }, { agent: 'claude' }, { agent: 'not-an-agent' }],
        bot: { mode: 'shout' },
        runsIn: { worktreeId: '' },
        posts: [{ id: 'p', text: 'hi', sessions: [{ sessionId: 's', agent: 'nope' }] }]
      },
      { id: 'o1', name: 'Duplicate' }
    ])
    expect(saved).toHaveLength(1)
    expect(saved[0].members).toEqual([{ agent: 'claude', enabled: true }])
    expect(saved[0].bot).toEqual({ mode: 'off' })
    expect(saved[0].runsIn).toBeNull()
    expect(saved[0].posts[0].sessions).toEqual([])
  })

  it("keeps the workspace's host with Runs in and each session, and drops an unusable one", () => {
    const session = { sessionId: 's', agent: 'claude', worktreeId: 'repo::/work' }
    const [saved] = normalizeOffices([
      {
        id: 'o1',
        name: 'Ok',
        runsIn: { worktreeId: 'repo::/work', executionHostId: 'ssh:box' },
        posts: [
          {
            id: 'p',
            text: 'hi',
            sessions: [
              { ...session, executionHostId: 'ssh:box' },
              { ...session, sessionId: 't', executionHostId: 42 }
            ]
          }
        ]
      }
    ])
    expect(saved.runsIn).toEqual({ worktreeId: 'repo::/work', executionHostId: 'ssh:box' })
    expect(saved.posts[0].sessions.map((kept) => kept.executionHostId)).toEqual([
      'ssh:box',
      undefined
    ])
  })
})
