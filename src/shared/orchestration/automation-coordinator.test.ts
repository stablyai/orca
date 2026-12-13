import { describe, expect, it } from 'vitest'
import { parseLegacyNumericPaneKey, parsePaneKey } from '../workspace-layout/stable-pane-id'
import {
  automationCoordinatorPaneKey,
  isAutomationCoordinatorAddress,
  isMalformedAutomationCoordinatorAddress
} from './automation-coordinator'

describe('automation coordinator address', () => {
  it('accepts automation:<id> with an id that starts with a letter', () => {
    expect(isAutomationCoordinatorAddress('automation:nightly')).toBe(true)
    expect(isAutomationCoordinatorAddress('automation:news_api.repair-1')).toBe(true)
    expect(isAutomationCoordinatorAddress(`automation:a${'b'.repeat(63)}`)).toBe(true)
  })

  it('refuses ids that are empty, too long, digit-led or contain other characters', () => {
    for (const bad of [
      'automation:',
      'automation:1nightly',
      'automation:-x',
      'automation:a b',
      'automation:a:b',
      `automation:a${'b'.repeat(64)}`
    ]) {
      expect(isAutomationCoordinatorAddress(bad)).toBe(false)
      expect(isMalformedAutomationCoordinatorAddress(bad)).toBe(true)
    }
    expect(isMalformedAutomationCoordinatorAddress('term_abc')).toBe(false)
  })

  it('binds by a key that never parses as a stable or legacy pane key', () => {
    // A UUID-shaped id would otherwise share a terminal pane's leaf identity.
    const uuid = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
    for (const address of ['automation:nightly', `automation:${uuid}`]) {
      const key = automationCoordinatorPaneKey(address)
      expect(key).not.toBeNull()
      expect(parsePaneKey(key!)).toBeNull()
      expect(parseLegacyNumericPaneKey(key!)).toBeNull()
    }
    expect(automationCoordinatorPaneKey('term_abc')).toBeNull()
  })
})
