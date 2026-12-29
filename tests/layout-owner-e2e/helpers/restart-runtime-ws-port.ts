import { createServer } from 'node:net'

/** A free loopback port for the restarted app's runtime WebSocket, kept across its launches. */
export async function reserveRestartRuntimeWsPort(): Promise<number> {
  const server = createServer()
  return new Promise<number>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close()
        reject(new Error('Restart fixture could not reserve a runtime WebSocket port'))
        return
      }
      server.close((error) => (error ? reject(error) : resolve(address.port)))
    })
  })
}
