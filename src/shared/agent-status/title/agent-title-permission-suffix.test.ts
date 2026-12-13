import { describe, expect, it } from 'vitest'
import { detectAgentStatusFromTitle } from './agent-title-status'

describe('detectAgentStatusFromTitle permission keywords', () => {
  it.each([
    'claude - action required',
    'Claude Code - action required',
    'copilot.exe - action required',
    'tmux | claude - action required',
    'Droid - action required',
    'Hermes - action required',
    'Devin - action required',
    'ZCode - action required',
    'copilot waiting',
    'codex permission',
    'aider [waiting]'
  ])('reads the status label %s as permission', (title) => {
    expect(detectAgentStatusFromTitle(title)).toBe('permission')
  })

  // Task text and shell command lines are free text; a keyword inside them is not a prompt.
  it.each([
    'aider - fix waiting state',
    'aider --message "fix the waiting spinner"',
    'codex - fix permission bug',
    'Droid - fix permission dialog',
    'hermes - waiting list page',
    'claude - Permission model refactor',
    'copilot -p "add waiting state"'
  ])('does not read the task title %s as permission', (title) => {
    expect(detectAgentStatusFromTitle(title)).not.toBe('permission')
  })
})
