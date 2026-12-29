import type { Readable, Writable } from 'node:stream'
import { StringDecoder } from 'node:string_decoder'
import { createIncrementalNdjsonFramer } from '../json-stream/main-process-ndjson-framer'

export const RUNTIME_IPC_PIPES = '--runtime-ipc-pipes'

export function createRuntimePipeTransport(
  input: Readable,
  output: Writable,
  onWriteError?: (error: Error) => void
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
  input.on('error', close).once('end', () => close())
  let writeFailed = false
  const failWrite = (error: Error): void => {
    if (connected && !writeFailed) {
      writeFailed = true
      queue.length = 0
      const notify = onWriteError ?? close
      notify(error)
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
    onDisconnect(listener: (error?: Error) => void) {
      disconnects.push(listener)
    },
    onMessage(listener: (message: unknown) => void) {
      const decoder = new StringDecoder('utf8')
      const framer = createIncrementalNdjsonFramer(
        (message) => {
          if (connected) {
            listener(message)
          }
        },
        () => close(new Error('Invalid runtime IPC frame')),
        { maxLineBytes: Infinity }
      )
      input.on('data', (chunk: Buffer) => framer.feed(decoder.write(chunk)))
    }
  }
}
