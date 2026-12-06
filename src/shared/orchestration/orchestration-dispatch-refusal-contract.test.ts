import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  injectRejectedRefusal,
  rebuildDispatchRefusal
} from './orchestration-dispatch-refusal-contract'

const platform = process.platform
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
})

describe('rebuildDispatchRefusal', () => {
  it('words the inject rejection with the caller CLI name from the data the server sent', () => {
    Object.defineProperty(process, 'platform', { value: 'darwin' })
    const sent = injectRejectedRefusal('term_1', 'no_agent_detected')
    expect(sent.message).toContain('orca terminal show --terminal term_1 --json')

    Object.defineProperty(process, 'platform', { value: 'linux' })
    vi.stubEnv('ORCA_CLI_COMMAND', 'orca-ide')
    const rebuilt = rebuildDispatchRefusal('inject_rejected', sent.message, sent.data)
    expect(rebuilt?.message).toContain('orca-ide terminal show --terminal term_1 --json')
    expect(rebuilt?.message).toContain('then run orca-ide orchestration worker-start --task')
  })

  it.each([
    ['an unknown code', 'task_busy', { terminal: 'term_1' }],
    ['data without the terminal', 'inject_rejected', { nextSteps: [] }],
    ['no data', 'task_not_found', undefined]
  ])('rebuilds nothing for %s', (_name, code, data) => {
    expect(rebuildDispatchRefusal(code, 'Refused.', data)).toBeUndefined()
  })
})
