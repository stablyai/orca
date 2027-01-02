import type { LinearErrorCode } from './agent-access'
import type { LinearWorkspaceError } from './workspace-types'

// Why: a read must never report `linear_write_failed`.
export function linearWorkspaceErrorCode(type: LinearWorkspaceError['type']): LinearErrorCode {
  switch (type) {
    case 'auth':
      return 'linear_auth_expired'
    case 'rate_limited':
      return 'linear_rate_limited'
    case 'network':
      return 'linear_network_error'
    case 'unknown':
      return 'linear_partial'
  }
}
