import { describe, expect, it } from 'vitest'
import { formatBotItemCopyText } from './bot-item-copy-text'
import { makeTestBotItem } from './bot-item.test-fixture'
import type { BotItemEvent } from './bot-items'

const t = (_key: string, fallback: string): string => fallback

describe('formatBotItemCopyText', () => {
  it('formats a minimal item with only its number and title', () => {
    const item = makeTestBotItem(35, { title: 'Show item numbers in lists' })

    expect(formatBotItemCopyText(item, [], t)).toBe('# #35 Show item numbers in lists')
  })

  it('includes description, done means, close note, and comments while skipping non-comment events', () => {
    const item = makeTestBotItem(42, {
      title: 'Ship copy button',
      description: 'Add a copy control to the item header.',
      doneMeans: 'Users can copy item content as Markdown.',
      status: 'done',
      closeNote: 'Merged after checks passed.',
      owner: { botId: 'bot-a', name: 'Release helper' }
    })
    const events: BotItemEvent[] = [
      {
        id: 'e1',
        kind: 'made',
        actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
        data: {},
        at: 1
      },
      {
        id: 'e2',
        kind: 'commented',
        actor: { kind: 'bot', botId: 'bot-a', chatId: 'chat-home' },
        data: {
          text: 'fallback text',
          ask: {
            context: '[Image #1] Ready to merge.',
            questions: [
              {
                prompt: 'Merge it now?',
                options: [{ label: 'Merge it' }, { label: 'Wait' }],
                recommended: 0
              }
            ]
          },
          images: [{ path: '/tmp/img.png', name: 'img.png', bytes: 120 }]
        },
        at: 2
      },
      {
        id: 'e3',
        kind: 'commented',
        actor: { kind: 'owner' },
        data: {
          text: '[Image #1]',
          images: [{ path: '/tmp/only-image.png', name: 'only-image.png', bytes: 80 }]
        },
        at: 3
      },
      {
        id: 'e4',
        kind: 'commented',
        actor: { kind: 'orca', why: 'bot-status' },
        data: { text: 'Status from QA Helper: Smoke suite passed.' },
        at: 4
      },
      {
        id: 'e5',
        kind: 'commented',
        actor: { kind: 'owner' },
        data: { text: 'Merge it', answers: 'e2' },
        at: 5
      },
      {
        id: 'e6',
        kind: 'status',
        actor: { kind: 'owner' },
        data: { from: 'working', to: 'done' },
        at: 6
      }
    ]

    expect(formatBotItemCopyText(item, events, t)).toBe(
      [
        '# #42 Ship copy button',
        'Add a copy control to the item header.',
        'Done means: Users can copy item content as Markdown.',
        'Done: Merged after checks passed.',
        '## Activity',
        [
          '**Release helper**',
          '',
          'Ready to merge.',
          '',
          '[img.png]',
          '',
          'Merge it now?\n   - Merge it (recommended)\n   - Wait'
        ].join('\n'),
        '**You**\n\n[only-image.png]',
        'Status from QA Helper: Smoke suite passed.',
        '**You**\n\nMerge it'
      ].join('\n\n')
    )
  })

  it('orders comments by timestamp without mutating the events, keeping ties in event order', () => {
    const comment = (id: string, at: number): BotItemEvent => ({
      id,
      kind: 'commented',
      actor: { kind: 'orca', why: 'bot-status' },
      data: { text: id },
      at
    })
    const events = [comment('late', 30), comment('early', 10), comment('tie', 30)]

    expect(formatBotItemCopyText(makeTestBotItem(7, { title: 'Clock moved' }), events, t)).toBe(
      ['# #7 Clock moved', '## Activity', 'early', 'late', 'tie'].join('\n\n')
    )
    expect(events.map((event) => event.id)).toEqual(['late', 'early', 'tie'])
  })

  it('names each image of a comment with no words, as Activity does', () => {
    const pasted = 'orca-paste-1700000000000-01234567-89ab-cdef-0123-456789abcdef.png'
    const events: BotItemEvent[] = [
      {
        id: 'e1',
        kind: 'commented',
        actor: { kind: 'owner' },
        data: {
          text: '[Image #1] [Image #2]',
          images: [
            { path: '/tmp/stored-1.png', name: 'dialog.png', bytes: 80 },
            { path: `/tmp/${pasted}`, name: pasted, bytes: 80 }
          ]
        },
        at: 1
      },
      { id: 'e2', kind: 'commented', actor: { kind: 'owner' }, data: { text: ' ' }, at: 2 }
    ]

    expect(formatBotItemCopyText(makeTestBotItem(8, { title: 'Look' }), events, t)).toBe(
      ['# #8 Look', '## Activity', '**You**', '[dialog.png]\n[Pasted image]'].join('\n\n')
    )
  })

  it('names the files and images of a comment once each beside its words, without internal paths', () => {
    const store = '/home/me/agent-session-attachments/01234567-89ab-cdef-0123-456789abcdef'
    const image = { path: `${store}/stored.png`, name: 'dialog.png', bytes: 80 }
    const comment = (id: string, data: Record<string, unknown>, at: number): BotItemEvent => ({
      id,
      kind: 'commented',
      actor: { kind: 'orca', why: 'bot-status' },
      data,
      at
    })
    const prompt = `Is @${store}/spec.pdf final?`
    const events = [
      comment('file', { text: `@${store}/notes.txt` }, 1),
      comment('image', { text: 'The dialog clips [Image #1]', images: [image] }, 2),
      comment(
        'all',
        {
          text: `See [Image #1]\n@"${store}/my notes.txt" @"${store}/my notes.txt" @${image.path} @${store}/orca-paste-1.txt`,
          images: [image]
        },
        3
      ),
      comment(
        'ask',
        {
          text: `Read it.\n\n${prompt}`,
          ask: { context: 'Read it.', questions: [{ prompt, options: [] }] }
        },
        4
      )
    ]

    expect(formatBotItemCopyText(makeTestBotItem(8, { title: 'Look' }), events, t)).toBe(
      [
        '# #8 Look',
        '## Activity',
        '[notes.txt]',
        'The dialog clips',
        '[dialog.png]',
        'See',
        '[dialog.png]\n[my notes.txt]\n[Pasted text]',
        'Read it.',
        'Is [spec.pdf] final?'
      ].join('\n\n')
    )
  })

  it('includes the waiting note only while waiting and omits close notes on open items', () => {
    const waiting = makeTestBotItem(9, {
      title: 'Wait on CI',
      status: 'waiting',
      wait: { text: 'CI checks to finish', at: 10 },
      closeNote: 'Stale note from before reopen'
    })
    expect(formatBotItemCopyText(waiting, [], t)).toBe(
      ['# #9 Wait on CI', 'Waiting on: CI checks to finish'].join('\n\n')
    )

    const canceled = makeTestBotItem(10, {
      title: 'Drop old flag',
      status: 'canceled',
      closeNote: 'No longer needed.',
      wait: { text: 'Old wait reason', at: 10 }
    })
    expect(formatBotItemCopyText(canceled, [], t)).toBe(
      ['# #10 Drop old flag', 'Canceled: No longer needed.'].join('\n\n')
    )
  })
})
