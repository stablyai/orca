import { describe, expect, it } from 'vitest'
import { isAgentLaunchResult } from '../../agent-launch/contracts/agent-launch-intent'
import {
  TerminalHostCapError,
  readTerminalHostCapRefusal
} from '../../terminal/pty/lifecycle/terminal-host-cap-refusal'
import {
  NO_CREATE_WARNING,
  appendCreateWarning,
  appendCreateWarningNote,
  combineCreateWarnings,
  createWarningFields,
  type CreateWarningItem
} from './create-warning-details'
import { createWarningOf, readCreateWarningItems } from './create-warning-details-schema'

const also = (current: string | undefined, next: string): string =>
  current ? `${current} Also ${next}` : next

const hostCapFailure: CreateWarningItem = {
  kind: 'terminal_start_failed',
  terminal: 'startup',
  cause: { kind: 'terminal_host_cap', inUse: 256, limit: 256 },
  detail: 'The host is already running as many terminals as Orca allows.',
  agent: 'claude'
}

function noteThenFailure(note: string) {
  return appendCreateWarning(
    appendCreateWarningNote(NO_CREATE_WARNING, note, also),
    `failed to create the startup terminal for /repo/wt: ${new TerminalHostCapError(256, 256).message}`,
    hostCapFailure,
    also
  )
}

describe('create warning details', () => {
  it('binds the typed items to the exact legacy warning and nothing else', () => {
    const fields = createWarningFields(noteThenFailure('Copied 2 of 3 include paths.'))

    expect(fields.warning).toBe(
      'Copied 2 of 3 include paths. Also failed to create the startup terminal for /repo/wt: The host is already running as many terminals as Orca allows. Close a terminal you no longer need, then try again. (256 of 256 terminals in use)'
    )
    expect(fields.warningDetails?.boundWarning).toBe(fields.warning)
    expect(readCreateWarningItems(fields)).toEqual([
      { kind: 'note', text: 'Copied 2 of 3 include paths.' },
      hostCapFailure
    ])
    expect(readCreateWarningItems({ ...fields, warning: `${fields.warning}.` })).toBeNull()
    // String readers of the legacy warning keep working.
    expect(readTerminalHostCapRefusal(fields.warning)).toEqual({
      code: 'terminal_host_cap',
      inUse: 256,
      limit: 256
    })
  })

  it('omits the whole addon over budget, so clients read the unchanged legacy warning', () => {
    const longNote = 'x'.repeat(9000)
    const overBytes = createWarningFields(noteThenFailure(longNote))
    expect(overBytes.warningDetails).toBeUndefined()
    expect(overBytes.warning?.startsWith(`${longNote} Also failed`)).toBe(true)
    expect(readCreateWarningItems(overBytes)).toBeNull()

    const seventeen = Array.from({ length: 17 }, (_, index) => `Note ${index}.`).reduce(
      (acc, note) => appendCreateWarningNote(acc, note, also),
      NO_CREATE_WARNING
    )
    expect(createWarningFields(seventeen)).toEqual({ warning: seventeen.warning })
  })

  it('degrades malformed parts to the legacy path or a weaker claim, never throwing', () => {
    const valid = createWarningFields(noteThenFailure('Note.'))
    const withItems = (items: unknown[]) => ({
      warning: valid.warning,
      warningDetails: { boundWarning: valid.warning, items }
    })

    expect(readCreateWarningItems(withItems([{ kind: 'future_kind' }]))).toBeNull()
    expect(readCreateWarningItems(withItems([{ kind: 'note', text: 'y'.repeat(1025) }]))).toBeNull()
    expect(readCreateWarningItems({ warning: '', warningDetails: valid.warningDetails })).toBeNull()
    expect(
      readCreateWarningItems({
        ...valid,
        warningDetails: { boundWarning: valid.warning, items: 'x' }
      })
    ).toBeNull()
    expect(
      readCreateWarningItems(
        withItems([
          {
            kind: 'terminal_start_failed',
            terminal: 'startup',
            cause: { kind: 'wsl_distro_hold', distro: 'has space', state: 'stopped' },
            detail: '',
            agent: 'Claude Code',
            unconfirmed: 'yes'
          }
        ])
      )
    ).toEqual([
      { kind: 'terminal_start_failed', terminal: 'startup', cause: { kind: 'unknown' }, detail: '' }
    ])
  })

  it('survives an agent.launch replay row, and odd details never gate replay', () => {
    const placed = createWarningFields(noteThenFailure('Note.'))
    const combined = createWarningFields(
      combineCreateWarnings(
        createWarningOf(placed),
        appendCreateWarningNote(
          NO_CREATE_WARNING,
          'Opened the terminal in the workspace root.',
          also
        ),
        also
      )
    )
    const row = {
      outcome: { kind: 'terminal', handle: 'term_1' },
      worktreeId: 'repo::/repo/wt',
      receipt: {
        mode: 'terminal',
        preferred: 'terminal',
        reason: 'requested',
        detail: 'Requested.'
      },
      ...combined
    }
    const replayed: unknown = JSON.parse(JSON.stringify(row))

    expect(isAgentLaunchResult(replayed)).toBe(true)
    expect(readCreateWarningItems(replayed)?.map((item) => item.kind)).toEqual([
      'note',
      'terminal_start_failed',
      'note'
    ])
    expect(isAgentLaunchResult({ ...row, warningDetails: 42 })).toBe(true)
    expect(createWarningOf({ warning: 'Older host text.' }).items).toEqual([
      { kind: 'note', text: 'Older host text.' }
    ])
  })
})
