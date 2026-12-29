import { expect, it } from 'vitest'
import { GitAdmissionScheduler } from './git-admission-scheduler'
import type { GitAdmissionRequest } from './git-admission-state'

it('shares the last Git slot across classes and wakes the highest-priority waiter on release', async () => {
  const scheduler = new GitAdmissionScheduler({ maxConcurrent: 1 })
  const cwd = process.cwd()
  const held = await scheduler.acquire({ cwd, args: ['status'] })
  const order: string[] = []
  async function run(request: GitAdmissionRequest) {
    const grant = await scheduler.acquire(request)
    order.push(request.args[0])
    grant.release()
  }

  const fetch = run({ cwd, args: ['fetch'], tier: 'background' })
  const checkout = run({ cwd, args: ['checkout'], admissionClass: 'checkout', tier: 'interactive' })
  held.release()
  await Promise.all([fetch, checkout])

  expect(order).toEqual(['checkout', 'fetch'])
})
