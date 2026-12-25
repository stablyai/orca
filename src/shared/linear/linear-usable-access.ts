import { LINEAR_AUTHENTICATION_ERROR } from '../secure-storage/integration-credential-errors'
import type { LinearConnectionStatus } from './workspace-types'

/** False when Linear refused every saved login: `connected` stays true so they can still be tested or removed. */
export function hasUsableLinearAccess({
  connected,
  workspaces = []
}: Partial<Pick<LinearConnectionStatus, 'connected' | 'workspaces'>>): boolean {
  return (
    connected === true &&
    (workspaces.length === 0 ||
      workspaces.some(({ credentialError }) => credentialError !== LINEAR_AUTHENTICATION_ERROR))
  )
}
