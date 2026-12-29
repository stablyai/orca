import { stat } from 'node:fs/promises'
import type { ViteDevServer } from 'vite'

const POLL_MS = 1500

/**
 * Reports saved files that the system's file events miss: macOS drops them when the machine is
 * busy, and hot reload is the point of the lab. Only looks at repository files the page has loaded.
 */
export function pollLoadedModules(server: ViteDevServer): void {
  const seen = new Map<string, number>()
  const { moduleGraph } = server.environments.client
  const poll = async (): Promise<void> => {
    const files = [...moduleGraph.fileToModulesMap.keys()].filter(
      (file) => !file.includes('/node_modules/')
    )
    await Promise.all(
      files.map(async (file) => {
        const modified = (await stat(file).catch(() => null))?.mtimeMs
        if (modified === undefined) {
          return
        }
        const before = seen.get(file)
        seen.set(file, modified)
        if (before !== undefined && before !== modified) {
          server.watcher.emit('change', file)
        }
      })
    )
  }
  let closed = false
  let timer = setTimeout(async function next() {
    await poll()
    if (!closed) {
      timer = setTimeout(next, POLL_MS)
    }
  }, POLL_MS)
  server.httpServer?.once('close', () => {
    closed = true
    clearTimeout(timer)
  })
}
