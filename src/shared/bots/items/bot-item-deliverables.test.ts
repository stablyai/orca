import { describe, expect, it } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../agent-session/agent-session-attachments'
import {
  nativeChatFileDeliverableRank,
  nativeChatFileLinkBadge,
  nativeChatFileLinkKind
} from '../../native-chat/file-access/file-link-kind'
import { botItemDeliverables, botItemDeliverablesSlice } from './bot-item-deliverables'
import { botItemLinkChipOrder, botItemLinksByImportance } from './bot-item-link-order'
import { botItemLinkRows } from './bot-item-link-rows'
import type { BotItemEvent, BotItemLinkView } from './bot-items'

const storeFile = (uuid: string, name: string): string =>
  `/data/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}/${uuid}/${name}`

const settledWorker = (i: number): Extract<BotItemLinkView, { kind: 'dispatch' }> => ({
  kind: 'dispatch',
  ref: `ctx_${i}`,
  latest: null,
  title: `Worker ${i}`,
  state: 'completed',
  host: null,
  startedAt: i,
  settledAt: i + 10,
  report: null,
  pr: null
})

describe('nativeChatFileLinkKind', () => {
  it('classifies HTML, PDF, and generic files including location suffixes and URL fragments', () => {
    expect(nativeChatFileLinkKind('deliverables/draft.html')).toBe('html')
    expect(nativeChatFileLinkKind('deliverables/DRAFT.HTM#section-1')).toBe('html')
    expect(nativeChatFileLinkKind('deliverables/draft.html#section.a')).toBe('html')
    expect(nativeChatFileLinkKind('deliverables/report.pdf?download=1')).toBe('pdf')
    expect(nativeChatFileLinkKind('deliverables/report.pdf?v=2#page=3')).toBe('pdf')
    expect(nativeChatFileLinkKind('src/index.ts:12:4')).toBe('file')
    expect(nativeChatFileLinkBadge('html')).toBe('HTML')
    expect(nativeChatFileLinkBadge('pdf')).toBe('PDF')
    expect(nativeChatFileLinkBadge('file')).toBeNull()
    expect(nativeChatFileDeliverableRank('html')).toBeLessThan(nativeChatFileDeliverableRank('pdf'))
    expect(nativeChatFileDeliverableRank('pdf')).toBeLessThan(nativeChatFileDeliverableRank('file'))
  })

  it('preserves literal hashes in file paths while still stripping URL fragments', () => {
    expect(nativeChatFileLinkKind('docs/C#/report.html')).toBe('html')
    expect(nativeChatFileLinkKind('report #2.pdf')).toBe('pdf')
    expect(nativeChatFileLinkKind('docs/C%23/report.html')).toBe('html')
    expect(nativeChatFileLinkKind('docs/C#/report #2.pdf#page=3')).toBe('pdf')
    expect(nativeChatFileLinkKind('docs/C#/report #2.html?view=print#intro')).toBe('html')
    expect(nativeChatFileLinkKind('docs/what?/report.html')).toBe('html')
    expect(nativeChatFileLinkKind('why?.pdf')).toBe('pdf')

    // Resolved and literal filesystem/attachment paths preserve trailing `#` as part of the name.
    expect(nativeChatFileLinkKind('docs/C#/report.html', { pathKind: 'literal' })).toBe('html')
    expect(nativeChatFileLinkKind('report #2.pdf', { pathKind: 'literal' })).toBe('pdf')
    expect(nativeChatFileLinkKind('docs/report.html#backup', { pathKind: 'literal' })).toBe('file')
    expect(nativeChatFileLinkKind('docs/report.html#backup', { pathKind: 'resolved' })).toBe('file')
    expect(nativeChatFileLinkKind('docs/C#/report.html:12:4', { pathKind: 'resolved' })).toBe(
      'html'
    )
  })

  it('keeps deliverable priority for files whose paths contain literal hashes', () => {
    const hashPdf = storeFile('44444444-4444-4444-4444-444444444444', 'report #2.pdf')
    const links: BotItemLinkView[] = [
      { kind: 'file', ref: 'notes/readme.md' },
      { kind: 'file', ref: 'docs/C#/report.html' }
    ]
    const events: BotItemEvent[] = [
      {
        id: 'e-hash',
        kind: 'commented',
        actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        data: { text: `Attached.\n\n@"${hashPdf}"` },
        at: 100
      }
    ]
    expect(botItemDeliverables(links, events).map((entry) => [entry.name, entry.kind])).toEqual([
      ['report.html', 'html'],
      ['readme.md', 'file'],
      ['report #2.pdf', 'pdf']
    ])
  })
})

describe('botItemDeliverables', () => {
  it('orders linked HTML and PDF deliverables ahead of generic files and includes only the latest comment attachments', () => {
    const oldPdf = storeFile('11111111-1111-1111-1111-111111111111', 'old-draft.pdf')
    const latestPdf = storeFile('22222222-2222-2222-2222-222222222222', 'final-print.pdf')
    const latestNotes = storeFile('33333333-3333-3333-3333-333333333333', 'appendix.txt')

    const links: BotItemLinkView[] = [
      settledWorker(1),
      { kind: 'url', ref: 'https://example.com/old-doc' },
      { kind: 'file', ref: 'notes/summary.md' },
      { kind: 'file', ref: 'deliverables/draft-v1.pdf' },
      { kind: 'file', ref: 'deliverables/draft-v1.html' },
      { kind: 'file', ref: 'deliverables/draft-v2.html' }
    ]

    const events: BotItemEvent[] = [
      {
        id: 'e1',
        kind: 'commented',
        actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        data: { text: `Early draft.\n\n@"${oldPdf}"` },
        at: 100
      },
      {
        id: 'e2',
        kind: 'commented',
        actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' },
        data: { text: `Final attachments.\n\n@"${latestNotes}"\n@"${latestPdf}"` },
        at: 200
      },
      {
        id: 'e3',
        kind: 'commented',
        actor: { kind: 'owner' },
        data: { text: 'Looks good!' },
        at: 300
      }
    ]

    expect(botItemDeliverables(links, events)).toEqual([
      {
        key: 'link:deliverables/draft-v2.html',
        source: 'link',
        path: 'deliverables/draft-v2.html',
        name: 'draft-v2.html',
        kind: 'html'
      },
      {
        key: 'link:deliverables/draft-v1.html',
        source: 'link',
        path: 'deliverables/draft-v1.html',
        name: 'draft-v1.html',
        kind: 'html'
      },
      {
        key: 'link:deliverables/draft-v1.pdf',
        source: 'link',
        path: 'deliverables/draft-v1.pdf',
        name: 'draft-v1.pdf',
        kind: 'pdf'
      },
      {
        key: 'link:notes/summary.md',
        source: 'link',
        path: 'notes/summary.md',
        name: 'summary.md',
        kind: 'file'
      },
      {
        key: `attachment:${latestPdf}`,
        source: 'attachment',
        path: latestPdf,
        name: 'final-print.pdf',
        kind: 'pdf'
      },
      {
        key: `attachment:${latestNotes}`,
        source: 'attachment',
        path: latestNotes,
        name: 'appendix.txt',
        kind: 'file'
      }
    ])
  })

  it('promotes linked files ahead of settled workers and old URLs on completed items', () => {
    const links: BotItemLinkView[] = [
      settledWorker(1),
      settledWorker(2),
      { kind: 'url', ref: 'https://example.com/brief' },
      { kind: 'file', ref: 'notes/appendix.md' },
      { kind: 'file', ref: 'deliverables/sample-report.pdf' },
      { kind: 'file', ref: 'deliverables/sample-report.html' }
    ]

    const defaultChips = botItemLinkChipOrder(botItemLinkRows(links))
    expect(defaultChips[0]?.kind).toBe('web')

    const promotedChips = botItemLinkChipOrder(botItemLinkRows(links), { promoteFiles: true })
    expect(promotedChips.slice(0, 3).map((row) => row.key)).toEqual([
      'file:deliverables/sample-report.html',
      'file:deliverables/sample-report.pdf',
      'file:notes/appendix.md'
    ])
    expect(promotedChips.slice(-2).map((row) => row.kind)).toEqual(['worker', 'worker'])

    const promotedMobile = botItemLinksByImportance(links, { promoteFiles: true })
    expect(promotedMobile.slice(0, 3).map((row) => row.key)).toEqual([
      'file:deliverables/sample-report.html',
      'file:deliverables/sample-report.pdf',
      'file:notes/appendix.md'
    ])
  })

  it('bounds the sticky desktop slice when an item has 50 linked deliverables', () => {
    const links: BotItemLinkView[] = Array.from({ length: 50 }, (_, index) => ({
      kind: 'file',
      ref: `deliverables/report-${String(index + 1).padStart(2, '0')}.pdf`
    }))
    const all = botItemDeliverables(links, [])
    expect(all).toHaveLength(50)

    const slice = botItemDeliverablesSlice(all)
    expect(slice?.primary.name).toBe('report-50.pdf')
    expect(slice?.inlineSecondary).toHaveLength(6)
    expect(slice?.secondaryTotal).toBe(49)
    expect(slice?.overflowCount).toBe(43)
  })
})
