import type { BrowserContext } from '@stablyai/playwright-test'
import { reactLoopCode } from '../../../../src/shared/crash-reporting/react-update-depth-attribution'

export function watchReactLoops(context: BrowserContext): Set<string> {
  const loops = new Set<string>()
  const checkLoop = (message: string): void => {
    const code = reactLoopCode(message)
    if (code || message.startsWith('[orca:react-commit-cascade]')) {
      loops.add(message.slice(0, 500))
    }
  }
  context.on('console', (message) => {
    if (message.type() === 'error' && message.page()?.url().startsWith('file:')) {
      checkLoop(message.text())
    }
  })
  context.on('weberror', (event) => {
    if (event.page()?.url().startsWith('file:')) {
      checkLoop(event.error().message)
    }
  })
  return loops
}
