import { describe, expect, it } from 'vitest'
import { agentTabIsWorking, cliChatResumeSourceIsBusy } from './agent-handoff-activity'

describe('agent handoff activity', () => {
  it('marks a working terminal pane busy so switching cannot drop its reasoning', () => {
    const statuses = new Map([['tab:leaf', { state: 'working' }]])

    expect(cliChatResumeSourceIsBusy(statuses, 'tab:leaf')).toBe(true)
  })

  it('lets a finished terminal switch, and an unknown pane is not busy', () => {
    const statuses = new Map([
      ['done', { state: 'done' }],
      ['blocked', { state: 'blocked' }]
    ])

    expect(cliChatResumeSourceIsBusy(statuses, 'done')).toBe(false)
    expect(cliChatResumeSourceIsBusy(statuses, 'blocked')).toBe(false)
    expect(cliChatResumeSourceIsBusy(statuses, 'missing')).toBe(false)
  })

  it('marks a working chat tab busy through its pane row', () => {
    const statuses = [
      { tabId: 'other', state: 'working' },
      { tabId: 'chat', state: 'done' },
      { tabId: 'chat', state: 'working' }
    ]

    expect(agentTabIsWorking(statuses, 'chat')).toBe(true)
    expect(agentTabIsWorking(statuses, 'other')).toBe(true)
    expect(agentTabIsWorking(statuses, 'missing')).toBe(false)
  })

  it('ignores non-working chat rows', () => {
    expect(agentTabIsWorking([{ tabId: 'chat', state: 'blocked' }], 'chat')).toBe(false)
  })
})
