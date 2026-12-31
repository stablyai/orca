import type { GitStatusEntry } from './status/git-status-types'

export type BranchSwitchTarget = { kind: 'local' | 'remote' | 'new'; name: string }
export type BranchSwitchCreation = { kind: 'new' } | { kind: 'remote'; startPoint: string }

// Git may restore a missing working-tree file on checkout. Leave those deletions and special paths alone.
export function blocksBranchSwitch(entry: GitStatusEntry): boolean {
  return Boolean(
    entry.submodule ||
    entry.submoduleRoot ||
    entry.conflictKind ||
    (entry.area === 'unstaged' && entry.status === 'deleted') ||
    entry.path.startsWith('.orca/browser-downloads/')
  )
}

export function isBranchNameValid(name: string): boolean {
  return (
    name.length > 0 &&
    name !== '@' &&
    name !== 'HEAD' &&
    !name.startsWith('-') &&
    !name.startsWith('/') &&
    !name.endsWith('/') &&
    !name.endsWith('.') &&
    !/[\x20~^:?*[\\]/.test(name) &&
    !Array.from(name).some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127
    ) &&
    !name.includes('..') &&
    !name.includes('@{') &&
    // Why: Orca trims branch names it reads; check each part, as a remote target has a prefix.
    !name
      .split('/')
      .some(
        (part) => !part || part !== part.trim() || part.startsWith('.') || part.endsWith('.lock')
      )
  )
}
