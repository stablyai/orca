import { describe, expect, it } from 'vitest'
import { normalizeTerminalTitle } from '../title/agent-title-status'
import {
  conversationNameFromLiveTitle,
  getAgentRowConversationName,
  isAgentOnlyTitle
} from './agent-row-conversation-name'

describe('agent-row-conversation-name Qoder CLI CN identity titles', () => {
  it('treats normalized Qoder CLI CN status stamps as agent-only titles', () => {
    const normalizedTitles = [
      normalizeTerminalTitle('\u25c7 Qoder CLI CN | Ready'),
      normalizeTerminalTitle('\u2726 Qoder CLI CN | Working'),
      normalizeTerminalTitle('\u25b2 Qoder CLI CN | Permission')
    ]

    for (const title of normalizedTitles) {
      expect(isAgentOnlyTitle(title, 'qoder-cn')).toBe(true)
      expect(isAgentOnlyTitle(title, 'qoderclicn')).toBe(true)
      expect(conversationNameFromLiveTitle(title, 'qoder-cn', 'qoder cli china', undefined)).toBe(
        null
      )
      expect(getAgentRowConversationName({ title }, 'qoder-cn', false)).toBe(null)
    }
  })

  it('treats Qoder CLI CN identity status suffixes as agent-only titles', () => {
    expect(isAgentOnlyTitle('Qoder CLI CN ready', 'qoder-cn')).toBe(true)
    expect(isAgentOnlyTitle('Qoder CLI CN working', 'qoder-cn')).toBe(true)
    expect(isAgentOnlyTitle('Qoder CLI CN - action required', 'qoder-cn')).toBe(true)
  })

  it('preserves real conversation titles for Qoder CLI CN', () => {
    const title = 'Fix auth middleware'
    expect(isAgentOnlyTitle(title, 'qoder-cn')).toBe(false)
    expect(getAgentRowConversationName({ title }, 'qoder-cn', false)).toBe(title)
  })
})
