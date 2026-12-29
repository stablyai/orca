import path from 'node:path'
import type { Plugin } from 'vite'
import { pollLoadedModules } from './changed-module-poll.ts'
import type { LabLaunch } from './lab-config.ts'
import { createLabHub, type LabHub } from './lab-hub.ts'

const PANEL_ENTRY = path.resolve('tests/tools/native-chat-lab/panel/lab-panel-entry.tsx')

/**
 * Adds the lab panel to the dev renderer and relays between it and the simulated agents.
 * Agents connect over a local socket; the panel uses Vite's own HMR connection.
 */
export function createLabHubPlugin(launch: LabLaunch): Plugin {
  let hub: LabHub | null = null
  return {
    name: 'orca-native-chat-lab',
    apply: 'serve',
    enforce: 'pre',
    transform(code, id) {
      // Tailwind only scans the renderer; the panel's classes live here.
      return id.split('?')[0]?.endsWith('/assets/renderer.css')
        ? `${code}\n@source '${path.dirname(PANEL_ENTRY).replaceAll('\\', '/')}';\n`
        : undefined
    },
    transformIndexHtml: {
      order: 'pre',
      handler(_html, context) {
        if (!context.filename.replaceAll('\\', '/').endsWith('/renderer/index.html')) {
          return []
        }
        return [
          {
            tag: 'script',
            injectTo: 'head-prepend',
            children: `window.__chatLab = ${JSON.stringify(launch.options).replaceAll('<', '\\u003c')}`
          },
          {
            tag: 'script',
            injectTo: 'body',
            attrs: {
              type: 'module',
              src: `/@fs/${PANEL_ENTRY.replaceAll('\\', '/').replace(/^\//, '')}`
            }
          }
        ]
      }
    },
    configureServer(server) {
      pollLoadedModules(server)
      // Vite calls this again when it restarts itself; the agents stay connected to the same hub.
      hub ??= createLabHub(launch.socketPath, (message) => server.config.logger.error(message))
      hub.serve(server)
    }
  }
}
