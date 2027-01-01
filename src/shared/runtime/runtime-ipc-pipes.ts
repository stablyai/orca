import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'

export const RUNTIME_IPC_PIPES = '--runtime-ipc-pipes'

export function createRuntimePipeTransport(
  input: Readable,
  output: Writable,
  onWriteError?: (error: Error) => void,
  maxLineChars = Infinity
) {
  const queue: object[] = []
  let connected = true
  const disconnects: ((error?: Error) => void)[] = []
  const close = (error?: Error | null): void => {
    if (connected) {
      connected = false
      queue.length = 0
      for (const listener of disconnects) {
        listener(error ?? undefined)
      }
    }
  }
  input.on('error', close).once('end', close)
  let writeFailed = false
  const failWrite = (error: Error): void => {
    if (connected && !writeFailed) {
      writeFailed = true
      queue.length = 0
      ;(onWriteError ?? close)(error)
    }
  }
  output.on('error', failWrite)
  const next = (): void => {
    queue.shift()
    write()
  }
  const write = (): void => {
    if (!queue.length) {
      return
    }
    try {
      output.write(`${JSON.stringify(queue[0])}\n`, (error) => {
        if (error) {
          failWrite(error)
          return
        }
        // Bun needs a turn to release the previous stdout buffer.
        if (process.versions.bun) {
          setImmediate(next)
        } else {
          next()
        }
      })
    } catch (error) {
      failWrite(error instanceof Error ? error : new Error(String(error)))
    }
  }
  return {
    get connected() {
      return connected
    },
    send(message: object) {
      if (connected && !writeFailed && queue.push(message) === 1) {
        write()
      }
    },
    on(
      ...[event, listener]:
        | ['disconnect', (error?: Error) => void]
        | ['message', (message: unknown, lineChars: number) => void]
    ) {
      if (event === 'disconnect') {
        disconnects.push(listener)
        return
      }
      const decoder = new StringDecoder('utf8')
      const parts: string[] = []
      let lineChars = 0
      input.on('data', (chunk: Buffer) => {
        const text = decoder.write(chunk)
        let start = 0
        while (connected && start < text.length) {
          const end = text.indexOf('\n', start)
          lineChars += (end === -1 ? text.length : end) - start
          if (lineChars > maxLineChars) {
            parts.length = 0
            close(new Error('Runtime IPC frame too long'))
            return
          }
          if (end === -1) {
            parts.push(text.slice(start))
            return
          }
          parts.push(text.slice(start, end))
          const line = parts.join('')
          parts.length = 0
          lineChars = 0
          start = end + 1
          if (/^\s*$/.test(line)) {
            continue
          }
          let message: unknown
          try {
            message = JSON.parse(line)
          } catch {
            close(new Error('Invalid runtime IPC frame'))
            return
          }
          listener(message, line.length)
        }
      })
    }
  }
}
