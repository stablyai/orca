import { describe, expect, it } from 'vitest'
import type {
  AgentJournalApprovalItem,
  AgentJournalPromptOption
} from '../../../agent-session/journal/agent-session-journal-types'
import { chatApprovalFromJournal } from '../native-chat-interactive-prompt'
import { nativeChatReceiptAnswers } from '../questions/native-chat-resolution-receipt'
import {
  approvalJournalDescription,
  approvalJournalOptionLabel,
  approvalJournalTitle,
  type NativeChatApprovalJournalSay
} from './native-chat-approval-journal-copy'

const say: NativeChatApprovalJournalSay = (id, values) =>
  values ? `<${id}:${values.value0}>` : `<${id}>`

function approval(overrides: Partial<AgentJournalApprovalItem> = {}): AgentJournalApprovalItem {
  return {
    kind: 'approval',
    title: 'Run a command?',
    detail: null,
    options: [],
    resolution: { state: 'pending', selectedOptionId: null, resolvedBy: null, resolvedAt: null },
    ...overrides
  }
}

const label = (option: AgentJournalPromptOption): string => approvalJournalOptionLabel(option, say)

describe('approvalJournalOptionLabel', () => {
  it.each([
    ['Claude', { id: 'allow', intent: 'allow_once', label: 'Allow' }, '<allow>'],
    [
      'Claude',
      { id: 'allowForSession', intent: 'allow_always', label: 'Allow for this session' },
      '<allowForSession>'
    ],
    ['Claude', { id: 'deny', intent: 'reject_once', label: 'Deny' }, '<deny>'],
    ['Claude plan', { id: 'allow', intent: 'allow_once', label: 'Approve plan' }, '<approvePlan>'],
    [
      'Claude plan',
      { id: 'deny', intent: 'reject_once', label: 'Keep planning' },
      '<keepPlanning>'
    ],
    ['Codex', { id: 'accept', intent: 'allow_once', label: 'Allow' }, '<allow>'],
    [
      'Codex',
      { id: 'acceptForSession', intent: 'allow_always', label: 'Allow for this session' },
      '<allowForSession>'
    ],
    ['Codex', { id: 'decline', intent: 'reject_once', label: 'Deny' }, '<deny>'],
    ['Codex', { id: 'cancel', label: 'Stop' }, '<stop>'],
    ['Codex MCP', { id: 'cancel', intent: 'reject_once', label: 'Deny' }, '<deny>'],
    ['Pi confirm', { id: 'yes', intent: 'allow_once', label: 'Yes' }, '<yes>'],
    ['Pi confirm', { id: 'no', intent: 'reject_once', label: 'No' }, '<no>']
  ] as const)('says the %s option %o', (_producer, option, expected) => {
    expect(label(option)).toBe(expected)
  })

  it.each([
    { id: 'allow', intent: 'allow_once', label: 'Allow once' },
    { id: 'o1', intent: 'allow_once', label: 'Allow' },
    { id: 'o1', label: 'Yes' },
    { id: 'cancel', intent: 'reject_once', label: 'Stop' },
    { id: 'deny', label: 'Deny' }
  ] as const)('keeps an agent-authored option %o as written', (option) => {
    expect(label(option)).toBe(option.label)
  })
})

describe('approvalJournalTitle', () => {
  it('says Orca titles and interpolates the tool', () => {
    expect(approvalJournalTitle(approval({ title: 'Allow Bash?', toolName: 'Bash' }), say)).toBe(
      '<title:Bash>'
    )
    for (const [title, id] of [
      ['Apply file changes?', 'applyFileChangesTitle'],
      ['Run a command?', 'runCommandTitle'],
      ['Approve this action?', 'approveActionTitle'],
      ['Allow this tool call?', 'allowToolCallTitle']
    ]) {
      expect(approvalJournalTitle(approval({ title }), say)).toBe(`<${id}>`)
    }
    const plan = approval({ title: 'Review proposed plan', subject: { kind: 'plan', text: 'x' } })
    expect(approvalJournalTitle(plan, say)).toBe('<planReviewTitle>')
  })

  it('keeps titles Orca did not write', () => {
    for (const body of [
      approval({ title: 'Allow Bash?' }),
      approval({ title: 'Allow Bash?', toolName: 'Read' }),
      approval({ title: 'Review proposed plan' }),
      approval({ title: 'May I run the tests?' })
    ]) {
      expect(approvalJournalTitle(body, say)).toBe(body.title)
    }
  })
})

describe('approvalJournalDescription', () => {
  it('interpolates the write root only on a file-change prompt', () => {
    const description = 'Write access: /repo/src'
    expect(
      approvalJournalDescription(approval({ title: 'Apply file changes?', description }), say)
    ).toBe('<writeAccess:/repo/src>')
    expect(approvalJournalDescription(approval({ description }), say)).toBe(description)
  })
})

describe('reader projections', () => {
  const codex = approval({
    title: 'Apply file changes?',
    description: 'Write access: C:\\$&\\repo',
    options: [
      { id: 'accept', intent: 'allow_once', label: 'Allow' },
      { id: 'cancel', label: 'Stop' },
      { id: 'later', label: 'Ask me later' }
    ]
  })

  it('reads the stored English unchanged by default', () => {
    const card = chatApprovalFromJournal(codex)
    expect(card.title).toBe(codex.title)
    expect(card.description).toBe(codex.description)
    expect(card.options.map((option) => option.label)).toEqual(['Allow', 'Stop', 'Ask me later'])
  })

  it("says Orca's copy in the reader's words", () => {
    const card = chatApprovalFromJournal(codex, say)
    expect(card.title).toBe('<applyFileChangesTitle>')
    expect(card.description).toBe('<writeAccess:C:\\$&\\repo>')
    expect(card.options.map((option) => option.label)).toEqual([
      '<allow>',
      '<stop>',
      'Ask me later'
    ])
  })

  it('answers a plan receipt in English by default and translated with a reader say', () => {
    const plan = approval({
      title: 'Review proposed plan',
      subject: { kind: 'plan', text: 'x' },
      options: [
        { id: 'allow', intent: 'allow_once', label: 'Approve plan' },
        { id: 'deny', intent: 'reject_once', label: 'Keep planning' }
      ],
      resolution: {
        state: 'resolved',
        selectedOptionId: 'deny',
        feedback: 'Split step 2',
        resolvedBy: 'desktop-renderer',
        resolvedAt: 1
      }
    })
    expect(nativeChatReceiptAnswers(plan)[0]?.answer).toBe('Keep planning · Split step 2')
    expect(nativeChatReceiptAnswers(plan, say)[0]?.answer).toBe('<keepPlanning> · Split step 2')
  })
})
