// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { isAdmissibleAgentJournalMessageBody } from '../../../agent-session/journal/agent-session-journal-schemas'
import {
  agentSessionMessagePayload,
  structuredAgentSessionSendBody
} from '../../../agent-session/requests/structured-agent-session-send-mutation'
import { queuedMessageWithEdit } from '../queued-messages/queued-message-edit'
import {
  matchNativeChatCitations,
  nativeChatCitationBlocks,
  readNativeChatCitation,
  resolveNativeChatCitationBlocks,
  sentNativeChatCitations,
  type NativeChatCitation
} from './native-chat-citation'

function citation(
  groupId: string,
  snapshot: string,
  anchor: Partial<NativeChatCitation['anchor']> = {}
): NativeChatCitation {
  return {
    groupId,
    sessionId: 'session-1',
    messageId: 'message-1',
    anchor: { block: 0, blocks: 1, lead: snapshot, ...anchor },
    snapshot
  }
}

function quote(snapshot: string): string {
  return snapshot
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
}

describe('matchNativeChatCitations', () => {
  it('pairs each citation with the quote block that still reads as it', () => {
    const text = `Look at this:\n\n${quote('first')}\n\n${quote('second')}\n\nThanks`
    const matches = matchNativeChatCitations(text, [
      citation('a', 'first'),
      citation('b', 'second')
    ])
    expect(matches.map(({ citation: matched }) => matched.groupId)).toEqual(['a', 'b'])
    expect(text.slice(matches[0]!.start)).toBe(`> first\n\n> second\n\nThanks`)
    expect(text.slice(matches[1]!.start)).toBe(`> second\n\nThanks`)
  })

  it('gives repeated words to each group in turn', () => {
    const text = `${quote('same')}\n\n${quote('same')}\n\n${quote('other')}`
    const matches = matchNativeChatCitations(text, [
      citation('a', 'same'),
      citation('b', 'same'),
      citation('c', 'other')
    ])
    expect(matches.map(({ start }) => start)).toEqual([0, 8, 16])
  })

  it('keeps both citations when their quotes swap places', () => {
    const text = `${quote('second')}\n\n${quote('first')}`
    const matches = matchNativeChatCitations(text, [
      citation('a', 'first'),
      citation('b', 'second')
    ])
    expect(matches.map(({ citation: matched }) => matched.groupId)).toEqual(['b', 'a'])
  })

  it('leaves every copy plain unless the text holds exactly one for each citation', () => {
    const text = `${quote('same')}\n\n${quote('same')}`
    expect(matchNativeChatCitations(text, [citation('a', 'same')])).toHaveLength(0)
    expect(
      matchNativeChatCitations(text, [citation('a', 'same'), citation('b', 'same')])
    ).toHaveLength(2)
    // One of two identical quotes is gone: which source the one left belongs to cannot be told.
    expect(
      matchNativeChatCitations(quote('same'), [citation('a', 'same'), citation('b', 'same')])
    ).toHaveLength(0)
  })

  it('drops a citation whose words were edited or removed, keeping the ones after it', () => {
    const text = `${quote('edited away')}\n\n${quote('kept')}`
    const sent = sentNativeChatCitations(text, [citation('a', 'original'), citation('b', 'kept')])
    expect(sent.map(({ groupId }) => groupId)).toEqual(['b'])
  })

  it('reads a quote the same however its lines break and indent', () => {
    const text = '  > one\r\n>   two\r\n>\r\n> three\r\n'
    expect(sentNativeChatCitations(text, [citation('a', 'one\ntwo\n\nthree')])).toHaveLength(1)
  })

  it('counts a lazy continuation line as part of the quote', () => {
    const held = [citation('a', 'first')]
    expect(sentNativeChatCitations('> first\ncontinued', held)).toHaveLength(0)
    expect(sentNativeChatCitations('> first\n\ncontinued', held)).toHaveLength(1)
    expect(sentNativeChatCitations('> first\n# Heading', held)).toHaveLength(1)
  })

  it('never counts a `>` line inside fenced code as a quote', () => {
    const text = ['```md', '> first', '```', '', quote('first')].join('\n')
    const matches = matchNativeChatCitations(text, [citation('a', 'first')])
    expect(matches).toHaveLength(1)
    expect(text.slice(matches[0]!.start)).toBe('> first')
  })

  it('keeps a fence open until a run as long as the one that opened it', () => {
    const text = ['````md', '```', '> first', '````', '', quote('first')].join('\n')
    const matches = matchNativeChatCitations(text, [citation('a', 'first')])
    expect(matches).toHaveLength(1)
    expect(text.slice(matches[0]!.start)).toBe('> first')
  })

  it('finds a quote wherever it sits, by where its `>` is', () => {
    const text = `- item\n  ${quote('nested')}\n\n${quote('top')}`
    const matches = matchNativeChatCitations(text, [citation('a', 'nested'), citation('b', 'top')])
    expect(text.slice(matches[0]!.start)).toBe(`> nested\n\n> top`)
    expect(text.slice(matches[1]!.start)).toBe(`> top`)
  })

  it('sends one citation per group, however often a group is listed', () => {
    const text = quote('once')
    const sent = sentNativeChatCitations(text, [citation('a', 'once'), citation('a', 'once')])
    expect(sent).toHaveLength(1)
  })

  it('sends no more citations than the host accepts', () => {
    const words = Array.from({ length: 40 }, (_, index) => `quote ${index}`)
    const sent = sentNativeChatCitations(
      words.map(quote).join('\n\n'),
      words.map((word, index) => citation(`group-${index}`, word))
    )
    expect(sent).toHaveLength(32)
  })
})

describe('send payload', () => {
  it('stores the citation beside the quote and leaves it out of what the agent receives', () => {
    const body = structuredAgentSessionSendBody(
      `Look at this:\n\n${quote('first')}`,
      [],
      [],
      [citation('a', 'first')]
    )
    expect(body.citations).toEqual([citation('a', 'first')])
    expect(isAdmissibleAgentJournalMessageBody(body)).toBe(true)
    expect(agentSessionMessagePayload(body)).toEqual({
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: `Look at this:\n\n${quote('first')}` }]
    })
  })

  it("keeps a queued card's quote and the one added while editing it", () => {
    const body = structuredAgentSessionSendBody(
      `${quote('first')}\n\n${quote('second')}`,
      [],
      [],
      [citation('a', 'first')]
    )
    const edited = queuedMessageWithEdit(body, {
      text: `${quote('first')}\n\n${quote('second')}\n\nAnd more.`,
      citations: [citation('b', 'second')]
    })
    expect(edited.ok && edited.body.citations?.map(({ groupId }) => groupId)).toEqual(['a', 'b'])
  })

  it('stores a source added for a quote a queued card already holds', () => {
    const body = structuredAgentSessionSendBody(quote('first'), [], [], [])
    const edited = queuedMessageWithEdit(body, {
      text: quote('first'),
      citations: [citation('a', 'first')]
    })
    expect(edited.ok && edited.body.citations?.map(({ groupId }) => groupId)).toEqual(['a'])
  })
})

describe('citation anchors', () => {
  function message(html: string): HTMLElement {
    const source = document.createElement('div')
    source.dataset.nativeChatQuoteSourceSessionId = 'session-1'
    source.dataset.nativeChatQuoteSourceMessageId = 'message-1'
    source.innerHTML = html
    document.body.append(source)
    return source
  }

  function rangeOver(from: Node, to: Node, toOffset = 0): Range {
    const range = document.createRange()
    range.setStart(from, 0)
    range.setEnd(to, toOffset)
    return range
  }

  function paragraphs(...texts: string[]): HTMLElement[] {
    return texts.map((text) => {
      const block = document.createElement('p')
      block.textContent = text
      return block
    })
  }

  it('anchors a selection to the leaf blocks it spans', () => {
    const source = message(
      '<p>first</p><ul><li><p>second</p></li></ul><blockquote><p>third</p></blockquote>'
    )
    const blocks = nativeChatCitationBlocks(source)
    expect(blocks.map((block) => block.textContent)).toEqual(['first', 'second', 'third'])
    const read = readNativeChatCitation(
      rangeOver(blocks[1]!.firstChild!, blocks[2]!.firstChild!, 'third'.length),
      'second third'
    )
    expect(read).toMatchObject({
      sessionId: 'session-1',
      messageId: 'message-1',
      anchor: { block: 1, blocks: 2, lead: 'second third' },
      snapshot: 'second third'
    })
  })

  it('anchors the words a list item holds beside its nested list', () => {
    const source = message(
      '<ul><li><span>parent</span><ul><li><span>child</span></li></ul></li></ul>'
    )
    const blocks = nativeChatCitationBlocks(source)
    expect(blocks.map((block) => block.textContent)).toEqual(['parent', 'child'])
    const parent = blocks[0]!.firstChild!
    expect(
      readNativeChatCitation(rangeOver(parent, parent, 'parent'.length), 'parent')
    ).toMatchObject({ anchor: { block: 0, blocks: 1, lead: 'parent' } })
    const child = blocks[1]!.querySelector('span')!.firstChild!
    expect(readNativeChatCitation(rangeOver(child, child, 'child'.length), 'child')).toMatchObject({
      anchor: { block: 1, blocks: 1, lead: 'child' }
    })
  })

  it('anchors by the selected words when the range begins or ends on a container', () => {
    const source = message('<p>first</p><p>second</p>')
    const blocks = nativeChatCitationBlocks(source)
    const range = document.createRange()
    range.setStart(source, 0)
    range.setEnd(blocks[1]!.firstChild!, 0)
    expect(readNativeChatCitation(range, 'first')).toMatchObject({
      anchor: { block: 0, blocks: 1, lead: 'first' }
    })
  })

  it('names the subagent whose rows hold the passage', () => {
    const source = message('<p>first</p>')
    source.dataset.nativeChatQuoteSourceSubagentId = 'agent-7'
    const read = readNativeChatCitation(
      rangeOver(source.querySelector('p')!.firstChild!, source.querySelector('p')!.firstChild!, 5),
      'first'
    )
    expect(read).toMatchObject({ subagentId: 'agent-7' })
  })

  it('reads no citation from a message that names none', () => {
    const plain = document.createElement('div')
    plain.innerHTML = '<p>plain</p>'
    document.body.append(plain)
    const range = rangeOver(
      plain.querySelector('p')!.firstChild!,
      plain.querySelector('p')!.firstChild!
    )
    expect(readNativeChatCitation(range, 'plain')).toBeNull()
  })

  it('resolves an anchor to its blocks while the ordinal proves itself', () => {
    const blocks = paragraphs('same', 'other', 'same')
    expect(resolveNativeChatCitationBlocks(blocks, { block: 2, blocks: 1, lead: 'same' })).toEqual([
      blocks[2]
    ])
  })

  it('proves a quote taken from part of a paragraph by the words it selected', () => {
    const block = document.createElement('p')
    block.innerHTML = 'Alpha beta<br>gamma'
    expect(
      resolveNativeChatCitationBlocks([block], { block: 0, blocks: 1, lead: 'beta gamma' })
    ).toEqual([block])
    const edited = paragraphs('Alpha zeta gamma')
    expect(
      resolveNativeChatCitationBlocks(edited, { block: 0, blocks: 1, lead: 'beta gamma' })
    ).toBeNull()
  })

  it('proves a quote that spans blocks by the words across them', () => {
    const blocks = paragraphs('second', 'third')
    expect(
      resolveNativeChatCitationBlocks(blocks, { block: 0, blocks: 2, lead: 'second third' })
    ).toEqual(blocks)
  })

  it('falls to the one block still holding the lead, else to none', () => {
    const unique = paragraphs('gone', 'kept')
    expect(resolveNativeChatCitationBlocks(unique, { block: 5, blocks: 1, lead: 'kept' })).toEqual([
      unique[1]
    ])
    const twice = paragraphs('same', 'same')
    expect(resolveNativeChatCitationBlocks(twice, { block: 5, blocks: 1, lead: 'same' })).toBeNull()
  })
})
