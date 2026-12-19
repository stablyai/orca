import { expect, it } from 'vitest'
import { parseSwitchingSettings, switchingUpdate } from './account-switching-file'

it('distinguishes omitted pauses from replacing every provider and rejects unrelated settings', () => {
  expect(switchingUpdate(parseSwitchingSettings({ automaticAccountSwitching: false }))).toEqual({
    automaticAccountSwitching: false
  })
  expect(switchingUpdate(parseSwitchingSettings({ pausedAccounts: {} }))).toEqual({
    pausedAccounts: { claude: [], codex: [], antigravity: [] }
  })
  expect(() =>
    parseSwitchingSettings({ automaticAccountSwitching: true, nestedWorkerMaxDepth: 4 })
  ).toThrow()
  expect(() => parseSwitchingSettings({ pausedAccounts: { claud: ['a'] } })).toThrow()
  expect(() => parseSwitchingSettings({ pausedAccounts: { claude: [''] } })).toThrow()
})
