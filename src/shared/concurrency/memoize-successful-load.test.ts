import { describe, expect, it, vi } from 'vitest'
import { memoizeSuccessfulLoad } from './memoize-successful-load'

describe('memoizeSuccessfulLoad', () => {
  it('shares one successful load across calls', async () => {
    const load = vi.fn(async () => 'module')
    const get = memoizeSuccessfulLoad(load)

    expect(get.peek()).toBeNull()
    await expect(Promise.all([get(), get()])).resolves.toEqual(['module', 'module'])
    await expect(get()).resolves.toBe('module')
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('loads again after a rejection instead of replaying it', async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('simulated chunk load failure'))
      .mockResolvedValueOnce('module')
    const get = memoizeSuccessfulLoad(load)

    await expect(get()).rejects.toThrow('simulated chunk load failure')
    expect(get.peek()).toBeNull()
    await expect(get()).resolves.toBe('module')
    expect(load).toHaveBeenCalledTimes(2)
  })
})
