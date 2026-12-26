export type BranchSwitchTarget = { kind: 'local' | 'remote' | 'new'; name: string }
export type BranchSwitchCreation = { kind: 'new' } | { kind: 'remote'; startPoint: string }

/**
 * The RPC error code for a branch action the host refused with a wording meant for the person who
 * asked: a switch refused before touching the checkout, or a branch name a create collided on
 * (`BranchSwitchRefusedError`, `BranchSwitchCollisionError`). Clients show the message as-is, and
 * the plugin host relay keys on this code to keep that wording across a paired server.
 */
export const BRANCH_SWITCH_REFUSED_CODE = 'branch_switch_refused'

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
