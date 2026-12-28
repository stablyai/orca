import { describe, expect, it } from 'vitest'
import {
  queuedMessageEditableText,
  queuedMessageWithEdit
} from './native-chat/input/queued-messages/queued-message-edit'
import { queuedMessageCardContent } from './agent-session/view/structured-agent-session-queued-cards'
import { deriveNativeChatRowContent } from './native-chat/transcript/row-content/native-chat-row-content'
import {
  conversationReferenceToken,
  conversationReferenceUri,
  parseConversationReferenceUri,
  splitConversationReferences,
  withConversationReferenceInstructions,
  withoutConversationReferenceInstructions
} from './conversation-reference'

const uri = conversationReferenceUri('12345678-1234-4234-8234-123456789abc', 'runtime:build-host')

describe('conversation reference text', () => {
  it('keeps the read instructions off queue cards and drafts across additions, edits and removal', () => {
    const example = '<orca-conversation-references>my example</orca-conversation-references>'
    const token = `[Meeting](${uri})`
    let body: Parameters<typeof queuedMessageWithEdit>[0] = {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: example }]
    }
    for (const text of [
      `${example} ${token}`,
      `${token} changed ${example}`,
      `${token} changed ${example}`,
      example
    ]) {
      const edited = queuedMessageWithEdit(body, { text, images: [] })
      if (!edited.ok) {
        throw new Error(edited.reason)
      }
      body = edited.body
      const block = body.blocks[0]
      if (block?.type !== 'text') {
        throw new Error('Missing queued message')
      }
      expect(block.text.split('orca conversation read')).toHaveLength(text === example ? 1 : 2)
      expect(queuedMessageEditableText(body)).toBe(text)
      expect(queuedMessageCardContent(body, 'claude').text).toBe(text)
    }
    expect(body.blocks).toEqual([{ type: 'text', text: example }])
  })

  it('preserves escaped titles, surrounding text, and multiple references', () => {
    const reference = { uri, title: 'Review [draft] \\ changes', agent: 'claude' }
    const token = conversationReferenceToken(reference)
    const parts = splitConversationReferences(`Compare ${token} with ${token}.`)
    expect(parts).toEqual([
      'Compare ',
      { ...reference, agent: '' },
      ' with ',
      { ...reference, agent: '' },
      '.'
    ])
    expect(parseConversationReferenceUri(uri)).toEqual({
      id: '12345678-1234-4234-8234-123456789abc',
      hostId: 'runtime:build-host'
    })
  })

  it('keeps malformed links literal and refuses paths or credentials', () => {
    expect(
      parseConversationReferenceUri('orca-conversation://reference/../../secret?host=local')
    ).toBeNull()
    expect(
      parseConversationReferenceUri(uri.replace('reference/', 'someone@reference/'))
    ).toBeNull()
    expect(
      splitConversationReferences('[bad](orca-conversation://reference/no-id?host=local)')
    ).toEqual(['[bad](orca-conversation://reference/no-id?host=local)'])
  })

  it('adds agent reading instructions only to messages with references and hides them again', () => {
    const prompt = `Use ${conversationReferenceToken({ uri, title: 'Earlier work', agent: 'codex' })}`
    const sent = withConversationReferenceInstructions(prompt)
    expect(sent).toContain('orca conversation read')
    expect(sent).toContain('orca conversation search')
    expect(withoutConversationReferenceInstructions(sent)).toBe(prompt)
    expect(deriveNativeChatRowContent([{ type: 'text', text: sent }]).markdown).toBe(prompt)
    expect(withConversationReferenceInstructions(sent)).toBe(sent)
    expect(withConversationReferenceInstructions('ordinary message')).toBe('ordinary message')
  })

  it('preserves user-authored <orca-conversation-references> blocks with and without references', () => {
    const userBlock =
      'Example block:\n\n<orca-conversation-references>\nuser-written example\n</orca-conversation-references>'
    expect(withConversationReferenceInstructions(userBlock)).toBe(userBlock)
    expect(withoutConversationReferenceInstructions(userBlock)).toBe(userBlock)
    expect(deriveNativeChatRowContent([{ type: 'text', text: userBlock }]).markdown).toBe(userBlock)

    const token = conversationReferenceToken({ uri, title: 'Earlier work', agent: 'codex' })
    const combined = `Check ${token} and explain:\n\n<orca-conversation-references>\nuser-written example\n</orca-conversation-references>`
    const sent = withConversationReferenceInstructions(combined)
    expect(sent).not.toBe(combined)
    expect(withoutConversationReferenceInstructions(sent)).toBe(combined)
    expect(deriveNativeChatRowContent([{ type: 'text', text: sent }]).markdown).toBe(combined)
  })

  it('scans unmatched brackets in linear time without backtracking', () => {
    const unmatched = '['.repeat(32_000)
    const escapedBrackets = '\\['.repeat(16_000)
    const token = conversationReferenceToken({ uri, title: 'ok', agent: 'claude' })
    const start = performance.now()
    expect(splitConversationReferences(unmatched)).toEqual([unmatched])
    expect(splitConversationReferences(escapedBrackets)).toEqual([escapedBrackets])
    expect(splitConversationReferences(`${unmatched}${token}`)).toEqual([
      unmatched,
      { uri, title: 'ok', agent: '' }
    ])
    expect(performance.now() - start).toBeLessThan(200)
  })

  it('scans repeated malformed reference markers in linear time and still parses trailing valid links', () => {
    const repeatedMarkers = '](orca-conversation://reference/'.repeat(8000)
    const token = conversationReferenceToken({ uri, title: 'Valid tail', agent: 'claude' })
    const start = performance.now()
    expect(splitConversationReferences(repeatedMarkers)).toEqual([repeatedMarkers])
    expect(splitConversationReferences(`${repeatedMarkers}${token}`)).toEqual([
      repeatedMarkers,
      { uri, title: 'Valid tail', agent: '' }
    ])
    expect(
      splitConversationReferences(
        `[bad](orca-conversation://reference/not-a-uuid?host=local) ${token}`
      )
    ).toEqual([
      '[bad](orca-conversation://reference/not-a-uuid?host=local) ',
      { uri, title: 'Valid tail', agent: '' }
    ])
    expect(performance.now() - start).toBeLessThan(200)
  })
})
