import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../journal/agent-session-journal-types'
import { firstStructuredAgentSessionPrompt } from './structured-agent-session-first-prompt'

const msg = (text: string) =>
  ({
    itemId: 'legacy:antigravity:session:step%3A42',
    revision: 1,
    sequence: 1,
    observedAt: 0,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text }] }
  }) satisfies AgentJournalRenderItem

const LEAD =
  'Please carry out this task from my Orca coordinator by following the brief I pasted below.'
const PREFIX = 'You are working inside Orca, a multi-agent IDE.'
const TASK = 'Fix CSV export for empty rows'

it('names a dispatched worker from its task body, not from preamble boilerplate the 4000-unit cap reaches first', () => {
  // A dispatch whose preamble alone exceeds the cap: the task starts past offset 4000 (issue #77493).
  const filler = 'x'.repeat(4300 - PREFIX.length - LEAD.length)
  const giantDispatch = [LEAD, `${PREFIX}${filler}`, '=== TASK ===', TASK].join('\n')
  expect(firstStructuredAgentSessionPrompt([msg(giantDispatch)])).toBe(TASK)

  // Same dispatch delivered with CRLF endings.
  expect(firstStructuredAgentSessionPrompt([msg(giantDispatch.replaceAll('\n', '\r\n'))])).toBe(
    TASK
  )

  // A dispatch inside the cap is isolated too; the preamble never leaks into the name.
  expect(
    firstStructuredAgentSessionPrompt([msg([LEAD, PREFIX, '=== TASK ===', TASK].join('\n'))])
  ).toBe(TASK)

  // A single-line pasted dispatch isolates at the inline marker, matching the status preview.
  expect(firstStructuredAgentSessionPrompt([msg(`${LEAD} ${PREFIX} === TASK === ${TASK}`)])).toBe(
    TASK
  )

  // The cap still applies after isolation: an oversized task body is truncated, not passed whole.
  const oversized = `Ship ${'y'.repeat(5000)}`
  const name = firstStructuredAgentSessionPrompt([
    msg([LEAD, PREFIX, '=== TASK ===', oversized].join('\n'))
  ])
  expect(name.length).toBe(4000)
  expect(name.startsWith('Ship ')).toBe(true)

  // A quoted "=== TASK ===" inside a multiline ordinary message is not a delimiter.
  const quoted = 'The checklist says === TASK === is done.\nFix the flaky retry test'
  expect(firstStructuredAgentSessionPrompt([msg(quoted)])).toBe(quoted)

  // Ordinary messages keep the whole-text cap.
  const plain = `Plain ${'z'.repeat(4100)}`
  const plainName = firstStructuredAgentSessionPrompt([msg(plain)])
  expect(plainName.length).toBe(4000)
  expect(plainName.startsWith('Plain ')).toBe(true)
})
