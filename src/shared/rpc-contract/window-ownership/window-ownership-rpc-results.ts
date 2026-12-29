import type {
  ClaimResult,
  WindowOwnershipListResult
} from '../../window-ownership/window-ownership-contracts'

export type WindowOwnershipRpcResults = {
  'window.claim': ClaimResult
  'window.focus': { focused: boolean }
  'window.list': WindowOwnershipListResult
  'window.moveTabs': ClaimResult
  'window.release': ClaimResult
}
