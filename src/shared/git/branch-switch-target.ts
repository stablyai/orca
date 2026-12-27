export type BranchSwitchTarget = { kind: 'local' | 'remote' | 'new'; name: string }
export type BranchSwitchCreation = { kind: 'new' } | { kind: 'remote'; startPoint: string }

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
