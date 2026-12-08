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
  createWarningDetailsBytes,
  createWarningFields,
  createWarningNote,
  createWarningNotes,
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
    // Same length, one character swapped: still not the bound text.
    const swapped = `${fields.warning?.slice(0, -1)}!`
    expect(swapped).toHaveLength(fields.warning?.length ?? 0)
    expect(readCreateWarningItems({ ...fields, warning: swapped })).toBeNull()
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
    // An older host's text is never re-typed as a note, so no details travel on with it.
    expect(createWarningOf({ warning: 'Older host text.' })).toEqual({
      warning: 'Older host text.',
      items: [],
      complete: false
    })
    const joined = createWarningFields(
      appendCreateWarningNote(createWarningOf({ warning: 'Older host text.' }), 'New.', also)
    )
    expect(joined).toEqual({ warning: 'Older host text. Also New.' })
  })

  it('folds present notes in order with the site joiner and skips absent ones', () => {
    expect(createWarningNotes([undefined, ''])).toBe(NO_CREATE_WARNING)
    const notes = createWarningNotes(['Base is stale.', undefined, 'No upstream.'])
    expect(notes.warning).toBe('Base is stale. No upstream.')
    expect(notes.items).toEqual([
      { kind: 'note', text: 'Base is stale.' },
      { kind: 'note', text: 'No upstream.' }
    ])
    expect(createWarningNotes(['A.', 'B.'], also).warning).toBe('A. Also B.')
  })
})

describe('create warning completeness and budget', () => {
  it('never cuts a note: one over the text budget keeps the whole legacy warning only', () => {
    const long = 'y'.repeat(1025)
    expect(createWarningFields(createWarningNote(long))).toEqual({ warning: long })
    const oldHost = createWarningOf({ warning: long })
    expect(oldHost.complete).toBe(false)
    expect(createWarningFields(noteThenFailure('Fine.')).warningDetails).toBeDefined()
    expect(
      createWarningFields(combineCreateWarnings(oldHost, noteThenFailure('Fine.'), also))
    ).toEqual({ warning: `${long} Also ${noteThenFailure('Fine.').warning}` })
  })

  it('reads no details from an empty, oversized, or unknown item list', () => {
    const warning = 'One. Two.'
    const read = (items: unknown) =>
      readCreateWarningItems({ warning, warningDetails: { boundWarning: warning, items } })
    expect(read([])).toBeNull()
    expect(read(Array.from({ length: 17 }, () => ({ kind: 'note', text: 'n' })))).toBeNull()
    expect(
      read([
        { kind: 'note', text: 'One.' },
        { kind: 'later_kind', text: 'Two.' }
      ])
    ).toBeNull()
    expect(read(Array.from({ length: 16 }, () => ({ kind: 'note', text: 'n' })))).toHaveLength(16)
  })

  it('measures the serialized JSON in UTF-8, escapes and multibyte text included', () => {
    const mixed = createWarningFields(createWarningNote('quote " slash \\ tab \t é € 😀 \u0001'))
    const details = mixed.warningDetails
    expect(details).toBeDefined()
    if (details) {
      expect(createWarningDetailsBytes(details)).toBe(
        Buffer.byteLength(JSON.stringify(details), 'utf8')
      )
    }

    // Raw text is about 4300 bytes, but every quote doubles on the wire, past the 8192 budget.
    const quotes = '"'.repeat(700)
    const escaped = [quotes, quotes, quotes].reduce(
      (acc, note) => appendCreateWarningNote(acc, note, also),
      NO_CREATE_WARNING
    )
    expect(createWarningFields(escaped)).toEqual({ warning: escaped.warning })

    // A 4-byte-per-character note, with the legacy text padded to the budget on the wire and past it.
    const note = '😀'.repeat(1000)
    const pair = (bytes: number) => {
      const base = Buffer.byteLength(
        JSON.stringify({ boundWarning: note, items: [{ kind: 'note', text: note }] }),
        'utf8'
      )
      const warning = `${note}${'a'.repeat(bytes - base)}`
      return { warning, fields: createWarningFields(createWarningNote(warning, note)) }
    }
    const exact = pair(8192).fields
    expect(exact.warningDetails && createWarningDetailsBytes(exact.warningDetails)).toBe(8192)
    expect(readCreateWarningItems(exact)).toEqual([{ kind: 'note', text: note }])
    const over = pair(8193)
    expect(over.fields).toEqual({ warning: over.warning })
    // A reader applies the same budget to details another host sent.
    expect(
      readCreateWarningItems({
        warning: over.warning,
        warningDetails: { boundWarning: over.warning, items: [{ kind: 'note', text: note }] }
      })
    ).toBeNull()
  })

  it('measures the whole received addon, unknown fields included, before dropping them', () => {
    const warning = 'Short.'
    const pad = 'z'.repeat(8200)
    const received = (warningDetails: unknown) => ({ warning, warningDetails })
    const note = { kind: 'note', text: warning }
    const host = {
      kind: 'terminal_start_failed',
      terminal: 'startup',
      cause: { kind: 'unknown', extra: pad },
      detail: ''
    }
    for (const oversized of [
      { boundWarning: warning, items: [note], extra: pad },
      { boundWarning: warning, items: [{ ...note, extra: pad }] },
      { boundWarning: warning, items: [host] }
    ]) {
      expect(readCreateWarningItems(received(oversized))).toBeNull()
      expect(createWarningOf(received(oversized))).toEqual({ warning, items: [], complete: false })
    }

    // The same unknown field, padded to exactly the budget on the wire, then one byte past it.
    const atBytes = (bytes: number) => {
      const base = Buffer.byteLength(
        JSON.stringify({ boundWarning: warning, items: [note], extra: '' }),
        'utf8'
      )
      return received({ boundWarning: warning, items: [note], extra: 'z'.repeat(bytes - base) })
    }
    expect(readCreateWarningItems(atBytes(8192))).toEqual([note])
    expect(readCreateWarningItems(atBytes(8193))).toBeNull()

    // Input that can't be serialized falls back without throwing.
    const cyclic: Record<string, unknown> = { boundWarning: warning, items: [note] }
    cyclic.self = cyclic
    expect(readCreateWarningItems(received(cyclic))).toBeNull()
    expect(
      readCreateWarningItems(received({ boundWarning: warning, items: [note], big: BigInt(1) }))
    ).toBeNull()
  })

  it('reads a live value once, so getters and toJSON can neither throw nor answer twice', () => {
    const warning = 'Short.'
    const note = { kind: 'note', text: warning }
    const throwing = (key: string) =>
      Object.defineProperty(
        { warning, warningDetails: { boundWarning: warning, items: [note] } },
        key,
        {
          get: () => {
            throw new Error('getter')
          }
        }
      )
    for (const key of ['warning', 'warningDetails']) {
      expect(readCreateWarningItems(throwing(key))).toBeNull()
    }
    expect(createWarningOf(throwing('warningDetails'))).toEqual({
      warning,
      items: [],
      complete: false
    })
    const item = Object.defineProperty({ kind: 'note' }, 'text', {
      enumerable: true,
      get: () => {
        throw new Error('getter')
      }
    })
    expect(
      readCreateWarningItems({ warning, warningDetails: { boundWarning: warning, items: [item] } })
    ).toBeNull()

    // What would travel is what is checked: one toJSON answer, measured and validated together.
    let calls = 0
    const shifting = {
      toJSON: () =>
        ++calls === 1
          ? { boundWarning: warning, items: [note], extra: 'z'.repeat(8200) }
          : { boundWarning: warning, items: [note] }
    }
    expect(readCreateWarningItems({ warning, warningDetails: shifting })).toBeNull()
    expect(calls).toBe(1)
    const wire = {
      boundWarning: 'stale',
      items: [],
      toJSON: () => ({ boundWarning: warning, items: [note] })
    }
    expect(readCreateWarningItems({ warning, warningDetails: wire })).toEqual([note])

    // A warning getter that changes between reads still binds the items to the text it gave.
    let reads = 0
    const drifting = {
      get warning() {
        return ++reads === 1 ? warning : 'Other.'
      },
      warningDetails: { boundWarning: warning, items: [note] }
    }
    expect(createWarningOf(drifting)).toEqual({ warning, items: [note], complete: true })
  })
})
