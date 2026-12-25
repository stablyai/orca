import { describe, expect, it } from 'vitest'
import type { BotItemLinkView } from './bot-items'
import { englishTranslate } from '../../i18n/english-translate'
import { itemAutomationRowLabel } from '../../automations/automation-wait-label'
import { BOT_ITEM_LINK_ROWS, botItemLinkPage, botItemLinkRows } from './bot-item-link-rows'
import { botItemLinkChipOrder } from './bot-item-link-order'

const others: BotItemLinkView[] = [
  { kind: 'pr', ref: 'stablyai/orca#48061', pr: null },
  { kind: 'url', ref: 'https://github.com/stablyai/orca/issues/52000' },
  { kind: 'url', ref: 'https://acme.slack.com/archives/C1/p1700000000000100' },
  {
    kind: 'dispatch',
    ref: 'ctx_1',
    latest: null,
    title: 'Fix resize',
    state: 'completed',
    host: null,
    startedAt: 1,
    settledAt: 2,
    report: null,
    pr: null
  }
]

// Ended links as any host stores them: a bare id whose automation is gone, so no name and not active.
const ended = Array.from({ length: 18 }, (_, i): BotItemLinkView => ({
  kind: 'automation',
  ref: `gone-${i}`,
  name: null,
  active: false
}))
const live: BotItemLinkView = {
  kind: 'automation',
  ref: 'live',
  name: 'PR stablyai/orca#48061',
  active: true,
  on: [{ source: 'github', event: 'ci_finished', subject: 'stablyai/orca#48061' }]
}

describe('automation link rows', () => {
  it('lists only live automations; ended ones leave the chips, list and count', () => {
    const links = [...others, ...ended, live]
    const rows = botItemLinkRows(links)
    expect(rows.filter((row) => row.kind === 'automation')).toEqual([
      {
        kind: 'automation',
        key: 'automation:live',
        ref: 'live',
        name: 'PR stablyai/orca#48061',
        on: [{ source: 'github', event: 'ci_finished', subject: 'stablyai/orca#48061' }]
      }
    ])
    const row = rows.find((entry) => entry.kind === 'automation')
    expect(row?.kind === 'automation' && itemAutomationRowLabel(row, englishTranslate)).toBe(
      'Watching PR #48061'
    )
    // An older host sends no triggers: the stored name, as before.
    expect(itemAutomationRowLabel({ name: 'PR stablyai/orca#48061' }, englishTranslate)).toBe(
      'PR stablyai/orca#48061'
    )
    expect(botItemLinkChipOrder(botItemLinkPage(links, BOT_ITEM_LINK_ROWS).rows)).toHaveLength(
      others.length + 1
    )
    expect(botItemLinkRows([...others, ...ended])).toHaveLength(others.length)
  })

  it('leaves PR, issue, thread and worker rows exactly as they are', () => {
    const rows = botItemLinkRows([...others, ...ended, live]).filter(
      (row) => row.kind !== 'automation'
    )
    expect(rows.map((row) => [row.kind, row.key])).toEqual([
      ['worker', 'dispatch:ctx_1'],
      ['github', 'url:https://github.com/stablyai/orca/issues/52000'],
      ['github', 'pr:stablyai/orca#48061'],
      ['web', 'url:https://acme.slack.com/archives/C1/p1700000000000100']
    ])
    expect(rows).toEqual(botItemLinkRows(others))
  })
})
