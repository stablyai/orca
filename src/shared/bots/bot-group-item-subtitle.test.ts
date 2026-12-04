import { describe, expect, it } from 'vitest'
import { formatGroupItemSubtitle, type GroupItemSubtitleLabels } from './bot-group-item-subtitle'

const labels: GroupItemSubtitleLabels = {
  homeChat: 'Home Chat',
  chatFallback: 'Chat',
  fromSender: (sender) => `from ${sender}`
}

describe('formatGroupItemSubtitle', () => {
  it('shows only the owner name when the item belongs to the group itself', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'frontend-dev',
        itemTitle: 'Polish sidebar spacing',
        chat: { kind: 'chat', title: 'Release crew' },
        outsideGroup: false,
        labels
      })
    ).toEqual({ text: 'frontend-dev', tooltip: null })
  })

  it('shows owner and Home Chat when created in the bot home chat', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'backend-dev',
        itemTitle: 'Fix relay reconnect backoff',
        chat: { kind: 'home', title: null },
        outsideGroup: true,
        labels
      })
    ).toEqual({ text: 'backend-dev · Home Chat', tooltip: null })
  })

  it('collapses handoff chat titles that repeat the item title and preserves full title in tooltip', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'frontend-dev',
        itemTitle: 'Fix PR #68 sidebar layout',
        chat: { kind: 'chat', title: 'lead: Fix PR #68 sidebar layout' },
        outsideGroup: true,
        labels
      })
    ).toEqual({
      text: 'frontend-dev · from lead',
      tooltip: 'frontend-dev · lead: Fix PR #68 sidebar layout'
    })
  })

  it('collapses truncated handoff chat titles that match the item title prefix', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'frontend-dev',
        itemTitle: 'Implement 3 local Orca UX improvement PR branches',
        chat: { kind: 'chat', title: 'lead: Implement 3 local Orca UX improvement...' },
        outsideGroup: true,
        labels
      })
    ).toEqual({
      text: 'frontend-dev · from lead',
      tooltip: 'frontend-dev · lead: Implement 3 local Orca UX improvement...'
    })
  })

  it('keeps distinct sender-prefixed chat titles when they add context beyond the item title', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'frontend-reviewer',
        itemTitle: 'Verify muted unread contrast',
        chat: { kind: 'chat', title: 'lead: Wave 2 UI audit' },
        outsideGroup: true,
        labels
      })
    ).toEqual({
      text: 'frontend-reviewer · lead: Wave 2 UI audit',
      tooltip: 'frontend-reviewer · lead: Wave 2 UI audit'
    })
  })

  it('does not treat URLs or colons without trailing space as sender prefixes', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'ops',
        itemTitle: 'https://example.com/status',
        chat: { kind: 'chat', title: 'https://example.com/status' },
        outsideGroup: true,
        labels
      })
    ).toEqual({
      text: 'ops · https://example.com/status',
      tooltip: 'ops · https://example.com/status'
    })
  })

  it('falls back to chat label when outside-group chat title is missing', () => {
    expect(
      formatGroupItemSubtitle({
        ownerName: 'lead',
        itemTitle: 'Review release checklist',
        chat: { kind: 'thread', title: '   ' },
        outsideGroup: true,
        labels
      })
    ).toEqual({ text: 'lead · Chat', tooltip: null })
  })
})
