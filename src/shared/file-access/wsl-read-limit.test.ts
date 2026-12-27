import { expect, it } from 'vitest'
import { createWslReadLimit } from './wsl-read-limit'

it('keeps a cancelled native read in its distro until it settles so another distro can run', async () => {
  const read = createWslReadLimit(2, 1)
  const started = Promise.withResolvers<void>()
  const finished = Promise.withResolvers<void>()
  const owner = new AbortController()
  const nativeRead = () => {
    started.resolve()
    return finished.promise
  }
  const first = read('Ubuntu', nativeRead, owner.signal)
  await started.promise
  owner.abort()
  const order: string[] = []
  const same = read('UBUNTU', async () => order.push('queued'))
  await read('Debian', async () => order.push('other'))
  finished.resolve()
  await Promise.all([first, same])
  expect(order).toEqual(['other', 'queued'])
})
