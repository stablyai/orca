import { once } from 'node:events'
import { createServer } from 'node:net'

/** For a server that must come back on the same port; one started once can listen on port 0. */
export async function freeLoopbackPort(): Promise<number> {
  const probe = createServer().listen(0, '127.0.0.1')
  await once(probe, 'listening')
  const address = probe.address()
  probe.close()
  await once(probe, 'close')
  if (!address || typeof address === 'string') {
    throw new Error('The system gave no loopback port')
  }
  return address.port
}
