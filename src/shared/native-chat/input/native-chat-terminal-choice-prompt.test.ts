import { describe, expect, it } from 'vitest'
import { nativeChatCardDismissKey } from './approvals/native-chat-prompt-dismiss-key'
import { parseTerminalChoicePrompt } from './native-chat-terminal-choice-prompt'

// Cells Claude Code 2.1.358 drew in auto mode after three blocked commands.
const ONE_ROW_COMMAND = `
⏺ Recreate the scratch file
  ⎿  2 actions blocked by auto mode · /permissions to review
  ⎿  $ helm upgrade --install csi csi/csi --wait

────────────────────────────────────────────────────────────────────────────────────────────────────
 Bash command
 Recreate the scratch file

╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 helm upgrade --install csi csi/csi --wait
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

 │ Auto mode needs your confirmation for this command.
 │ 3 consecutive actions were blocked. Please review the transcript before continuing.
 │
 │ Latest blocked action: No reason provided
 ⚠ Claude Code will automatically block this request in 1:43, to avoid holding up an unattended
 session


 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don’t ask again for: helm upgrade *
   3. No

 tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`

// The same at 44 columns (reason shortened): the command, the countdown and an option all wrap.
const NARROW = `
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌
 │ helm upgrade --install csi csi/csi
 │  --wait && kubectl apply -f
 │  storage-class.yaml && terraform apply
╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌

 │ Auto mode needs your confirmation
 │ for this command.
 ⚠ Claude Code will automatically block
 this request in 1:43, to avoid holding up
 an unattended session


 Do you want to proceed?
 ❯ 1. Yes
   2. Yes, and don’t ask again for: helm
      upgrade *
   3. No

 tab to amend · esc to cancel`

const RULE = '╌'.repeat(60)

function dialog(command: readonly string[], menu = [' ❯ 1. Yes', '   2. No']): string[] {
  return [
    ' Bash command',
    '',
    RULE,
    ...command.map((row) => ` │ ${row}`.trimEnd()),
    RULE,
    '',
    ' │ Auto mode needs your confirmation for this command.',
    '',
    ' Do you want to proceed?',
    ...menu,
    '',
    ' tab to amend · esc to cancel'
  ]
}

const parse = (rows: readonly string[]) => parseTerminalChoicePrompt(rows.join('\n'))

describe('parseTerminalChoicePrompt', () => {
  it('reads the confirmation Claude asks without a permission hook', () => {
    expect(parseTerminalChoicePrompt(ONE_ROW_COMMAND)).toMatchObject({
      title: 'Do you want to proceed?',
      detail: [
        'helm upgrade --install csi csi/csi --wait',
        '',
        'Auto mode needs your confirmation for this command.',
        '3 consecutive actions were blocked. Please review the transcript before continuing.',
        '',
        'Latest blocked action: No reason provided'
      ].join('\n'),
      options: [
        { label: 'Yes', send: '1' },
        { label: 'Yes, and don’t ask again for: helm upgrade *', send: '2' },
        { label: 'No', send: '3' }
      ]
    })
  })

  it('reads a narrow terminal, where the command, the countdown and an option wrap', () => {
    const card = parseTerminalChoicePrompt(NARROW)
    expect(card?.detail).toBe(
      [
        'helm upgrade --install csi csi/csi',
        ' --wait && kubectl apply -f',
        ' storage-class.yaml && terraform apply',
        '',
        'Auto mode needs your confirmation',
        'for this command.'
      ].join('\n')
    )
    expect(card?.options.map((option) => option.label)).toEqual([
      'Yes',
      'Yes, and don’t ask again for: helm upgrade *',
      'No'
    ])
  })

  it('shows the whole command across blank lines, rule-like lines and any length', () => {
    const steps = Array.from({ length: 30 }, (_, index) => `echo step ${index + 1}`)
    const command = ['rm -rf ~/work', '', RULE, '│ Auto mode', ...steps]
    expect(parse(dialog(command))?.detail).toBe(
      [...command, '', 'Auto mode needs your confirmation for this command.'].join('\n')
    )
  })

  it('tells apart two commands that differ only above a blank line', () => {
    const first = parse(dialog(['rm -rf ~/a', '', 'echo done']))
    const second = parse(dialog(['rm -rf ~/b', '', 'echo done']))
    expect(first?.screenMenu).toBeTruthy()
    expect(second?.screenMenu).toBeTruthy()
    expect(first?.screenMenu).not.toBe(second?.screenMenu)
  })

  it('gives no card once the start of the command has scrolled off', () => {
    const rows = dialog(['rm -rf ~/work', RULE, 'echo done'])
    for (let cut = rows.indexOf(RULE) + 1; cut < rows.length; cut += 1) {
      expect(parse(rows.slice(cut))).toBeNull()
    }
    // Claude's own marker for a dialog taller than the screen.
    expect(parse([...rows.slice(0, -2), ' ↑ 18 more lines', rows.at(-1)!])).toBeNull()
  })

  it("never pairs a question with an earlier dialog's command", () => {
    const later = ['─'.repeat(60), ' Fetch', '', ' Do you want to proceed?']
    const rows = dialog(['rm -rf ~/a', 'echo done'])
    const question = rows.indexOf(' Do you want to proceed?')
    expect(parse([...rows.slice(0, question), ...later, ...rows.slice(question + 1)])).toBeNull()
  })

  it('keeps one dismiss key while the auto-block countdown runs and after it stops', () => {
    const key = (screen: string) => {
      const approval = parseTerminalChoicePrompt(screen)
      return approval && nativeChatCardDismissKey({ kind: 'approval', approval })
    }
    for (const screen of [ONE_ROW_COMMAND, NARROW]) {
      expect(key(screen)).toBeTruthy()
      expect(key(screen.replace('1:43', '1:42'))).toBe(key(screen))
      expect(key(screen.replace(/ ⚠[^]*?session\n/, ''))).toBe(key(screen))
    }
  })

  it('gives no card for the unnumbered menu, whose keys depend on the selected row', () => {
    expect(parse(dialog(['helm upgrade', 'helm status'], [' ❯ No', '   Yes']))).toBeNull()
  })

  it('sends the number printed beside each label when No comes first', () => {
    const noFirst = dialog(['helm upgrade', 'helm status'], [' ❯ 1. No', '   2. Yes'])
    expect(parse(noFirst)?.options).toEqual([
      { label: 'No', send: '1' },
      { label: 'Yes', send: '2' }
    ])
  })

  it('ignores a menu that is not the last thing on screen', () => {
    expect(parse([...dialog(['helm upgrade', 'helm status']), '$ echo done', 'done'])).toBeNull()
  })
})
