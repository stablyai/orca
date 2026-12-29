import { describe, expect, it } from 'vitest'
import { findKeybindingConflicts, formatKeybindingChords, formatKeybindingList } from './formatting'
import { keybindingContinuationFromInput } from './input'
import {
  normalizeKeybinding,
  normalizeKeybindingArrayForAction,
  normalizeKeybindingArrayWithOptions
} from './normalization'
import { isKeybindingSequence, parseKeybinding, parseKeybindingSequence } from './parser'
import { omitRivalKeybindingOverrides, settleKeybindingConflicts } from './profile-defaults'
import { KeybindingSequenceMatcher, collectActiveKeybindingSequences } from './sequence-matcher'
import type { KeybindingFileDiagnostic, KeybindingOverrides } from './types'

describe('multi-key keybinding sequence parsing and normalization', () => {
  it('parses and canonicalizes multi-chord sequences while preserving single-chord behavior', () => {
    expect(normalizeKeybinding('ctrl+x h')).toEqual({ ok: true, value: 'Ctrl+X H' })
    expect(normalizeKeybinding('Ctrl+X W N')).toEqual({ ok: true, value: 'Ctrl+X W N' })
    expect(normalizeKeybinding('Mod+K Mod+S')).toEqual({ ok: true, value: 'Mod+K Mod+S' })
    expect(isKeybindingSequence('Ctrl+X H')).toBe(true)
    expect(isKeybindingSequence('Mod+K')).toBe(false)
    expect(parseKeybinding('Ctrl+X H')).toBeNull()
    expect(parseKeybindingSequence('Ctrl+X W N')).toHaveLength(3)
    expect(normalizeKeybindingArrayWithOptions(['Ctrl+X H, Ctrl+X W N'])).toEqual([
      'Ctrl+X H',
      'Ctrl+X W N'
    ])
  })

  it('rejects invalid sequence shapes (bare start, Escape continuation, DoubleTap, > 6 steps)', () => {
    expect(normalizeKeybinding('H W')).toMatchObject({ ok: false, errorCode: 'modifierRequired' })
    expect(normalizeKeybinding('Ctrl+X Escape')).toMatchObject({
      ok: false,
      errorCode: 'sequenceEscapeReserved'
    })
    expect(normalizeKeybinding('DoubleTap+Shift H')).toMatchObject({
      ok: false,
      errorCode: 'invalidFormat'
    })
    expect(normalizeKeybinding('Ctrl+X A B C D E F')).toMatchObject({
      ok: false,
      errorCode: 'sequenceTooLong'
    })
    expect(normalizeKeybindingArrayWithOptions(['Ctrl+X', 'Ctrl+X H'])).toMatchObject({
      ok: false,
      errorCode: 'selfPrefixConflict'
    })
    expect(
      normalizeKeybindingArrayForAction('terminal.switchInputSource', ['Ctrl+X H'])
    ).toMatchObject({
      ok: false,
      errorCode: 'sequenceUnsupported'
    })
    expect(
      normalizeKeybindingArrayForAction(
        'sidebar.sleepingWorkspaces.toggle',
        ['Mod+X', 'Ctrl+X H'],
        'linux'
      )
    ).toMatchObject({
      ok: false,
      errorCode: 'selfPrefixConflict'
    })
    expect(
      normalizeKeybindingArrayForAction(
        'sidebar.sleepingWorkspaces.toggle',
        ['Mod+X', 'Ctrl+X H'],
        'darwin'
      )
    ).toEqual(['Mod+X', 'Ctrl+X H'])
    expect(
      normalizeKeybindingArrayForAction(
        'sidebar.sleepingWorkspaces.toggle',
        ['Mod+X', 'Cmd+X H'],
        'darwin'
      )
    ).toMatchObject({
      ok: false,
      errorCode: 'selfPrefixConflict'
    })
  })

  it('preserves spaced DoubleTap bindings and captures bare accented continuations', () => {
    expect(normalizeKeybinding('DoubleTap + Shift')).toEqual({
      ok: true,
      value: 'DoubleTap+Shift'
    })
    expect(keybindingContinuationFromInput({ key: 'é', code: 'Digit2' }, 'darwin')).toEqual({
      ok: true,
      value: 'É'
    })
  })

  it('formats sequences cleanly across platforms', () => {
    expect(formatKeybindingChords('Ctrl+X W N', 'darwin')).toEqual([['⌃', 'X'], ['W'], ['N']])
    expect(formatKeybindingList(['Ctrl+X W N'], 'darwin')).toBe('⌃X W N')
    expect(formatKeybindingList(['Ctrl+X W N'], 'linux')).toBe('Ctrl+X W N')
  })
})

describe('prefix-aware conflict detection', () => {
  it('allows sibling sequences sharing a prefix while flagging strict prefix conflicts', () => {
    const siblings: KeybindingOverrides = {
      'workspace.create': ['Ctrl+X W N'],
      'workspace.rename': ['Ctrl+X W R'],
      'sidebar.left.toggle': ['Ctrl+X H']
    }
    expect(findKeybindingConflicts('darwin', siblings)).toEqual([])

    const prefixCollision: KeybindingOverrides = {
      'workspace.create': ['Ctrl+X W N'],
      'workspace.rename': ['Ctrl+X W']
    }
    const conflicts = findKeybindingConflicts('darwin', prefixCollision)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0]?.actionIds).toEqual(
      expect.arrayContaining(['workspace.create', 'workspace.rename'])
    )

    const singleVsSequence: KeybindingOverrides = {
      'workspace.create': ['Ctrl+X'],
      'workspace.rename': ['Ctrl+X R']
    }
    const singleConflicts = findKeybindingConflicts('darwin', singleVsSequence)
    expect(singleConflicts).toHaveLength(1)
    expect(singleConflicts[0]?.actionIds).toEqual(
      expect.arrayContaining(['workspace.create', 'workspace.rename'])
    )
  })

  it('keeps sibling sequences separate when settling a conflict against a built-in prefix default', () => {
    const overrides: KeybindingOverrides = {
      'workspace.create': ['Ctrl+K N'],
      'workspace.rename': ['Ctrl+K R']
    }
    const diagnostics: KeybindingFileDiagnostic[] = []
    const retained = omitRivalKeybindingOverrides('linux', overrides, diagnostics, [])
    expect(diagnostics).toEqual([])
    expect(retained).toEqual(overrides)

    const conflicts = findKeybindingConflicts('linux', retained)
    const { ignored, yielded } = settleKeybindingConflicts('linux', conflicts, retained)
    expect(ignored.size).toBe(0)
    expect(yielded['worktree.palette']).toEqual([])
  })
})

describe('KeybindingSequenceMatcher state machine', () => {
  const overrides: KeybindingOverrides = {
    'workspace.create': ['Ctrl+X W N'],
    'workspace.rename': ['Ctrl+X W R'],
    'sidebar.left.toggle': ['Ctrl+X H']
  }

  it('does not admit rejected siblings or replacement bindings into a pending shortcut', () => {
    const matcher = new KeybindingSequenceMatcher()
    const initial = collectActiveKeybindingSequences({
      platform: 'linux',
      overrides: { 'editor.save': ['Ctrl+F12 S'] }
    })
    const changed = collectActiveKeybindingSequences({
      platform: 'linux',
      overrides: {
        'editor.save': ['Ctrl+F12 R'],
        'sidebar.sleepingWorkspaces.toggle': ['Ctrl+F12 H']
      }
    })
    for (const key of ['h', 'r', 's']) {
      expect(matcher.step({ key: 'F12', control: true }, initial, 'linux', 'app').type).toBe(
        'pending'
      )
      expect(matcher.step({ key }, changed, 'linux', 'app').type).toBe('cancelled')
    }
  })

  it('tracks multi-step sequences, produces which-key hints, and ignores bare modifiers', () => {
    const matcher = new KeybindingSequenceMatcher()
    const entries = collectActiveKeybindingSequences({
      platform: 'darwin',
      overrides,
      matchOptions: { context: 'app' }
    })

    const step1 = matcher.step({ key: 'x', code: 'KeyX', control: true }, entries, 'darwin', 'app')
    expect(step1.type).toBe('pending')
    if (step1.type === 'pending') {
      expect(step1.snapshot.prefixChords).toEqual(['Ctrl+X'])
      expect(step1.snapshot.hints).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ kind: 'action', chord: 'H', actionId: 'sidebar.left.toggle' }),
          expect.objectContaining({ kind: 'prefix', chord: 'W', count: 2 })
        ])
      )
    }

    // Holding Shift while deciding the next key must not cancel the pending sequence.
    expect(
      matcher.step({ key: 'Shift', code: 'ShiftLeft', shift: true }, entries, 'darwin', 'app')
    ).toEqual({ type: 'ignore-modifier' })
    expect(matcher.isPending()).toBe(true)

    const step2 = matcher.step({ key: 'w', code: 'KeyW' }, entries, 'darwin', 'app')
    expect(step2.type).toBe('pending')
    if (step2.type === 'pending') {
      expect(step2.snapshot.prefixChords).toEqual(['Ctrl+X', 'W'])
      expect(step2.snapshot.hints.map((h) => h.chord)).toEqual(['N', 'R'])
    }

    const step3 = matcher.step({ key: 'n', code: 'KeyN' }, entries, 'darwin', 'app')
    expect(step3).toEqual({
      type: 'matched',
      actionId: 'workspace.create',
      binding: 'Ctrl+X W N'
    })
    expect(matcher.isPending()).toBe(false)
  })

  it('cancels on Escape and passes repeated prefix through to terminal PTY', () => {
    const matcher = new KeybindingSequenceMatcher()
    const entries = collectActiveKeybindingSequences({
      platform: 'darwin',
      overrides,
      matchOptions: { context: 'terminal', terminalShortcutPolicy: 'orca-first' }
    })

    const first = matcher.step(
      { key: 'x', code: 'KeyX', control: true },
      entries,
      'darwin',
      'terminal'
    )
    expect(first.type).toBe('pending')
    if (first.type === 'pending') {
      expect(first.snapshot.canPassthroughPrefix).toBe(true)
    }

    // Pressing the prefix again in terminal context passes it through to the PTY.
    expect(
      matcher.step({ key: 'x', code: 'KeyX', control: true }, entries, 'darwin', 'terminal')
    ).toEqual({ type: 'cancelled', passthroughToTerminal: true })
    expect(matcher.isPending()).toBe(false)

    // Escape cancels without passing through.
    matcher.step({ key: 'x', code: 'KeyX', control: true }, entries, 'darwin', 'terminal')
    expect(matcher.step({ key: 'Escape', code: 'Escape' }, entries, 'darwin', 'terminal')).toEqual({
      type: 'cancelled',
      passthroughToTerminal: false
    })
  })
})
