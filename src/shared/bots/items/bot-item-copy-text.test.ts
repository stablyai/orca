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

  it('includes description, done means, close note, and comments while skipping non-comment and empty events', () => {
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
          'Merge it now?\n   - Merge it (recommended)\n   - Wait'
        ].join('\n'),
        'Status from QA Helper: Smoke suite passed.',
        '**You**\n\nMerge it'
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
