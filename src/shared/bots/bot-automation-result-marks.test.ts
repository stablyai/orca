import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../agent-session/journal/agent-session-journal-types'
import {
  AUTOMATION_RESULT_EVIDENCE_LIMIT,
  clearedAutomationResultIds,
  createAutomationResultClearanceLedger
} from './bot-automation-result-marks'
import { automationResultNoteBody } from './bot-automation-result-note'

const note = (
  sequence: number,
  readWith?: string,
  itemId = 'automation-1'
): AgentJournalRenderItem => ({
  itemId,
  sequence,
  revision: 1,
  observedAt: sequence,
  body: automationResultNoteBody({
    automationId: 'automation-a',
    automationName: 'Weekly digest',
    botName: 'Sage',
    runId: 'run-1',
    trigger: 'schedule',
    outcome: 'finished',
    result: 'Digest ready.',
    at: sequence,
    ...(readWith ? { readWith } : {})
  })
})

const divider = (sequence: number): AgentJournalRenderItem => ({
  itemId: `clear-${sequence}`,
  sequence,
  revision: 1,
  observedAt: sequence,
  body: {
    kind: 'status',
    text: 'Cleared',
    contextClear: { operationId: `clear-${sequence}`, afterFence: 0, clearedAt: sequence }
  }
})

const filler = (sequence: number): AgentJournalRenderItem => ({
  itemId: `filler-${sequence}`,
  sequence,
  revision: 1,
  observedAt: sequence,
  body: { kind: 'status', text: `row ${sequence}` }
})

describe('cleared automation results', () => {
  it('marks only unread notes a later committed /clear left out', () => {
    expect(clearedAutomationResultIds([note(1), divider(2)])).toEqual(new Set(['automation-1']))
    expect(clearedAutomationResultIds([note(1, 'msg-1'), divider(2)])).toEqual(new Set())
    // No later clear: the divider is before the note, or absent (a refused /clear lands none).
    expect(clearedAutomationResultIds([divider(1), note(2)])).toEqual(new Set())
    expect(clearedAutomationResultIds([note(1)])).toEqual(new Set())
  })

  it('retains clearance after the source note leaves the retained tail', () => {
    const ledger = createAutomationResultClearanceLedger()
    ledger.observe([note(1)])
    expect(ledger.isCleared('automation-1')).toBe(false)
    // The note trims out; only the divider and newer rows remain in the window.
    ledger.observe([divider(2), filler(3), filler(4)])
    expect(ledger.isCleared('automation-1')).toBe(true)
    expect(ledger.clearedIds()).toEqual(new Set(['automation-1']))
  })

  it('retains the host floor when the divider itself sits past the loaded rows', () => {
    const ledger = createAutomationResultClearanceLedger()
    ledger.observe([note(1)])
    ledger.observe([filler(9)], 5)
    expect(ledger.isCleared('automation-1')).toBe(true)
  })

  it('keeps read results and results without a later committed clear eligible', () => {
    const read = createAutomationResultClearanceLedger()
    read.observe([note(1, 'msg-1')])
    read.observe([divider(2)])
    expect(read.isCleared('automation-1')).toBe(false)

    const uncleared = createAutomationResultClearanceLedger()
    uncleared.observe([note(3)])
    uncleared.observe([divider(2), filler(4)])
    expect(uncleared.isCleared('automation-1')).toBe(false)
  })

  it('bounds retained evidence, evicting the oldest sequences first', () => {
    const ledger = createAutomationResultClearanceLedger()
    const notes = Array.from({ length: AUTOMATION_RESULT_EVIDENCE_LIMIT + 36 }, (_, index) =>
      note(index + 1, undefined, `automation-${index + 1}`)
    )
    ledger.observe(notes)
    expect(ledger.size).toBe(AUTOMATION_RESULT_EVIDENCE_LIMIT)
    expect(ledger.evidenceOf('automation-1')).toBeUndefined()
    expect(ledger.evidenceOf(`automation-${notes.length}`)).toEqual({
      sequence: notes.length,
      read: false
    })
    // A later clear still revokes a retained note; an evicted one is beyond the ledger,
    // whose staged replies carry their own evidence instead.
    ledger.observe([divider(notes.length + 1)])
    expect(ledger.floorSequence()).toBe(notes.length + 1)
    expect(ledger.isCleared(`automation-${notes.length}`)).toBe(true)
    expect(ledger.isCleared('automation-1')).toBe(false)
    expect(ledger.size).toBe(AUTOMATION_RESULT_EVIDENCE_LIMIT)
  })
})
