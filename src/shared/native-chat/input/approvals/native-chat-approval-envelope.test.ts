import { describe, expect, it } from 'vitest'
import {
  buildNativeChatStartupMenuPrompt,
  parseNativeChatApprovalEnvelope,
  parseNativeChatFolderTrustEnvelope,
  parseNativeChatStartupMenuEnvelope,
  STARTUP_MENU_DESCRIPTION_MAX
} from './native-chat-approval-envelope'

describe('native-chat-approval-envelope', () => {
  it('rejects JSON arrays as envelope payloads', () => {
    expect(parseNativeChatFolderTrustEnvelope('{"folderTrust":[]}')).toBeNull()
    expect(parseNativeChatApprovalEnvelope('{"approval":[]}')).toBeNull()
    expect(parseNativeChatStartupMenuEnvelope('{"startupMenu":[]}')).toBeNull()
  })

  it('rejects whitespace-only tool names and drops blank summaries in approval envelopes', () => {
    expect(parseNativeChatApprovalEnvelope('{"approval":{"tool":"   "}}')).toBeNull()
    expect(
      parseNativeChatApprovalEnvelope('{"approval":{"tool":" Bash ","summary":"   "}}')
    ).toEqual({
      tool: 'Bash',
      allowSend: '1',
      denySend: '\x1b'
    })
  })

  it('truncates startup menu descriptions without splitting surrogate pairs and omits blank descriptions', () => {
    const boundaryText = `${'a'.repeat(STARTUP_MENU_DESCRIPTION_MAX - 1)}😀`
    const built = buildNativeChatStartupMenuPrompt({
      description: boundaryText,
      choices: [{ label: 'Continue', send: '\r' }]
    })
    const parsed = parseNativeChatStartupMenuEnvelope(built)
    expect(parsed?.description).toBe('a'.repeat(STARTUP_MENU_DESCRIPTION_MAX - 1))

    const emptyBuilt = buildNativeChatStartupMenuPrompt({
      description: '',
      choices: [{ label: 'Continue', send: '\r' }]
    })
    expect(JSON.parse(emptyBuilt)).toEqual({
      startupMenu: { choices: [{ label: 'Continue', send: '\r' }] }
    })
  })

  it('rejects non-object or blank-label choices in startup menu envelopes', () => {
    expect(
      parseNativeChatStartupMenuEnvelope('{"startupMenu":{"choices":[["bad"]]}}')
    ).toBeNull()
    expect(
      parseNativeChatStartupMenuEnvelope('{"startupMenu":{"choices":[{"label":"   ","send":"\\r"}]}}')
    ).toBeNull()
  })
})
