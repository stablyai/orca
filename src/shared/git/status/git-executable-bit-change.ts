import type { GitExecutableBitChange } from './git-status-types'

export function gitExecutableBitChange(oldMode: string, newMode: string): GitExecutableBitChange {
  if (oldMode === '100644' && newMode === '100755') {
    return { executableBitChange: 'added' }
  }
  if (oldMode === '100755' && newMode === '100644') {
    return { executableBitChange: 'removed' }
  }
  return {}
}
