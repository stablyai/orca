import { LOCAL_EXECUTION_HOST_ID } from '../../execution-host/execution-host'

/** A key for maps of bots across hosts: the same id on two hosts is two bots. */
export function botHostKey(hostId: string | undefined, id: string): string {
  return `${hostId ?? LOCAL_EXECUTION_HOST_ID}\u0000${id}`
}
