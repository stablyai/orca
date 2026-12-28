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
      `[Saved](${uri}&at=4&from=2) edited`,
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
    expect(parseConversationReferenceUri([uri, '&host=local'].join(''))).toBeNull()
    expect(parseConversationReferenceUri([uri, '&cite=0'].join(''))).toBeNull()
    expect(parseConversationReferenceUri([uri, '&next=https://example.com'].join(''))).toBeNull()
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
    const example = [
      prompt,
      '<orca-conversation-references>\nuser-written example\n</orca-conversation-references>'
    ].join('\n\n')
    expect(
      withoutConversationReferenceInstructions(withConversationReferenceInstructions(example))
    ).toBe(example)
    expect(withConversationReferenceInstructions([sent, sent.slice(prompt.length)].join(''))).toBe(
      sent
    )
    expect(withConversationReferenceInstructions('ordinary message')).toBe('ordinary message')
  })
})
