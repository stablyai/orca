import { describe, expect, it, vi } from 'vitest'
import { getDefaultUIState } from '../orca-profiles/constants'
import {
  PRE_NORMALIZED_UI_KEYS,
  salvageLoadedUiMap,
  sanitizeLoadedUiState,
  validateDesktopUiUpdate
} from './desktop-ui-update-schema'

describe('validateDesktopUiUpdate right sidebar per-workspace fields', () => {
  it('admits the opt-in switch as a boolean', () => {
    expect(validateDesktopUiUpdate({ rightSidebarStatePerWorkspace: true })).toEqual({
      rightSidebarStatePerWorkspace: true
    })
    expect(validateDesktopUiUpdate({ rightSidebarStatePerWorkspace: false })).toEqual({
      rightSidebarStatePerWorkspace: false
    })
    expect(() => validateDesktopUiUpdate({ rightSidebarStatePerWorkspace: 'yes' })).toThrow(
      /rightSidebarStatePerWorkspace/
    )
  })

  it('admits well-formed per-workspace entries', () => {
    const map = {
      'wt-a': { open: true, tab: 'source-control', width: 420 },
      'wt-b': { open: false }
    }
    expect(validateDesktopUiUpdate({ rightSidebarStateByWorktree: map })).toEqual({
      rightSidebarStateByWorktree: map
    })
  })

  it('rejects malformed maps and entries', () => {
    expect(() => validateDesktopUiUpdate({ rightSidebarStateByWorktree: [] })).toThrow(
      /rightSidebarStateByWorktree/
    )
    expect(() =>
      validateDesktopUiUpdate({ rightSidebarStateByWorktree: { 'wt-a': { tab: 'vault' } } })
    ).toThrow(/rightSidebarStateByWorktree/)
    expect(() =>
      validateDesktopUiUpdate({
        rightSidebarStateByWorktree: { 'wt-a': { open: true, tab: 'nope' } }
      })
    ).toThrow(/rightSidebarStateByWorktree/)
    expect(() =>
      validateDesktopUiUpdate({
        rightSidebarStateByWorktree: { 'wt-a': { open: true, width: 0 } }
      })
    ).toThrow(/rightSidebarStateByWorktree/)
    expect(() =>
      validateDesktopUiUpdate({
        rightSidebarStateByWorktree: { 'wt-a': { open: true, extra: 1 } }
      })
    ).toThrow(/rightSidebarStateByWorktree/)
  })
})

describe('salvageLoadedUiMap rightSidebarStateByWorktree', () => {
  it('keeps healthy entries, drops bad ones and reports the repair', () => {
    const onRepair = vi.fn()
    const raw = JSON.parse(
      '{"wt-a":{"open":true,"tab":"vault","width":300},"wt-b":{"open":"yes"},"wt-c":"bad","__proto__":{"open":true}}'
    )
    expect(salvageLoadedUiMap('rightSidebarStateByWorktree', raw, onRepair)).toEqual({
      'wt-a': { open: true, tab: 'vault', width: 300 }
    })
    expect(onRepair).toHaveBeenCalled()
  })

  it('leaves a healthy map untouched and missing input empty', () => {
    const onRepair = vi.fn()
    const healthy = { 'wt-a': { open: false, tab: 'vault' } }
    expect(salvageLoadedUiMap('rightSidebarStateByWorktree', healthy, onRepair)).toEqual(healthy)
    expect(salvageLoadedUiMap('rightSidebarStateByWorktree', undefined, onRepair)).toEqual({})
    expect(onRepair).not.toHaveBeenCalled()
  })
})

describe('sanitizeLoadedUiState right sidebar per-workspace fields', () => {
  it('treats the map as pre-normalized and repairs a non-boolean switch', () => {
    expect(PRE_NORMALIZED_UI_KEYS.has('rightSidebarStateByWorktree')).toBe(true)
    const defaults = getDefaultUIState()
    const loaded = {
      ...defaults,
      rightSidebarStatePerWorkspace: 'yes' as unknown as boolean
    }
    const result = sanitizeLoadedUiState(loaded, defaults)
    expect(result.repaired).toBe(true)
    expect(result.ui.rightSidebarStatePerWorkspace).toBeUndefined()
  })

  it('keeps a boolean switch as loaded', () => {
    const defaults = getDefaultUIState()
    const loaded = { ...defaults, rightSidebarStatePerWorkspace: true }
    const result = sanitizeLoadedUiState(loaded, defaults)
    expect(result.repaired).toBe(false)
    expect(result.ui.rightSidebarStatePerWorkspace).toBe(true)
  })
})
