import { expect, it } from 'vitest'
import {
  generatedBranchPath,
  portableBranchPathWithoutPrefix,
  sanitizeBranchSlug
} from './branch-name-from-work'

it('checks the type again after removing an echoed branch prefix', () => {
  expect(portableBranchPathWithoutPrefix('team-con/login', 'team')).toBeUndefined()
  expect(portableBranchPathWithoutPrefix('team-fix/login', 'team')).toBe('fix/login')
})

it.each(['CON/login', 'fix/LPT9'])(
  'drops generated hierarchy with a device component in %s',
  (raw) => {
    expect(generatedBranchPath(raw, sanitizeBranchSlug(raw))).toBeUndefined()
  }
)
