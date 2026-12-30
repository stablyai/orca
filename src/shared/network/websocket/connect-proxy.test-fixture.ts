import { createServer as createHttpServer, type IncomingMessage, type Server } from 'node:http'
import { connect as netConnect, type Server as NetServer, type Socket } from 'node:net'

export function listeningPort(server: NetServer): number {
  const address = server.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Expected TCP server address')
  }
  return address.port
}

type RecordedConnect = {
  url: string
  host: string | undefined
  proxyAuthorization: string | undefined
}

export async function startConnectProxy(options: {
  forwardPort?: number
  rejectStatus?: number
  hang?: boolean
  // Answers CONNECT only after this long (a slow proxy).
  delayMs?: number
}): Promise<{
  port: number
  connects: RecordedConnect[]
  firstConnect: Promise<void>
  clientSocketCloses: Promise<void>[]
  close: () => Promise<void>
}> {
  const connects: RecordedConnect[] = []
  const clientSocketCloses: Promise<void>[] = []
  const openSockets = new Set<Socket>()
  let resolveFirstConnect: (() => void) | null = null
  const firstConnect = new Promise<void>((resolve) => {
    resolveFirstConnect = resolve
  })
  const server: Server = createHttpServer((_req, res) => {
    res.writeHead(405)
    res.end()
  })

  server.on('connect', (req: IncomingMessage, clientSocket: Socket, head: Buffer) => {
    openSockets.add(clientSocket)
    clientSocketCloses.push(
      new Promise<void>((resolve) => {
        clientSocket.once('close', () => {
          openSockets.delete(clientSocket)
          resolve()
        })
      })
    )
    connects.push({
      url: req.url ?? '',
      host: req.headers.host,
      proxyAuthorization:
        typeof req.headers['proxy-authorization'] === 'string'
          ? req.headers['proxy-authorization']
          : undefined
    })
    resolveFirstConnect?.()
    resolveFirstConnect = null

    if (options.hang) {
      // http.Server uses allowHalfOpen=true; resume + destroy on FIN so clientSocketCloses observes client teardown.
      clientSocket.once('end', () => clientSocket.destroy())
      clientSocket.resume()
      return
    }
    if (options.rejectStatus) {
      clientSocket.write(`HTTP/1.1 ${options.rejectStatus} Proxy Rejected\r\n\r\n`)
      clientSocket.end()
      return
    }

    const upstream = netConnect(options.forwardPort!, '127.0.0.1', async () => {
      if (options.delayMs !== undefined) {
        // ast-grep-ignore: test-no-real-time-wait -- the fake proxy itself is slow; tests await the connection, not this delay.
        await new Promise((resolve) => setTimeout(resolve, options.delayMs))
        if (clientSocket.destroyed) {
          upstream.destroy()
          return
        }
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) {
        upstream.write(head)
      }
      upstream.pipe(clientSocket)
      clientSocket.pipe(upstream)
    })
    openSockets.add(upstream)
    const cleanup = (): void => {
      openSockets.delete(upstream)
      clientSocket.destroy()
      upstream.destroy()
    }
    upstream.on('error', cleanup)
    clientSocket.on('error', cleanup)
    upstream.once('close', () => openSockets.delete(upstream))
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: listeningPort(server),
    connects,
    firstConnect,
    clientSocketCloses,
    close: async () => {
      for (const socket of openSockets) {
        socket.destroy()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
