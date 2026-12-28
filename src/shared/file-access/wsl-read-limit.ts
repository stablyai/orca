import { PrioritySemaphore } from '../concurrency/priority-semaphore'

export function createWslReadLimit(total: number, perDistro: number, localUploads?: number) {
  const wsl = localUploads ? new PrioritySemaphore(total - 1) : undefined
  const reads = new PrioritySemaphore(total)
  const distros = new Map<
    string,
    {
      slots: PrioritySemaphore
      users: number
      starts?: PrioritySemaphore
      background?: PrioritySemaphore
    }
  >()

  async function withSlot<T>(
    distro: string | null | undefined,
    read: () => Promise<T>,
    signal?: AbortSignal,
    reserve?: (yieldDistro: () => void) => Promise<(() => void) | undefined>,
    onGrant?: () => void,
    background = false
  ): Promise<T> {
    const key = distro?.toLowerCase() ?? ''
    const limit = !key && localUploads ? localUploads : perDistro
    const group = distros.get(key) ?? { slots: new PrioritySemaphore(limit), users: 0 }
    distros.set(key, group)
    group.users++
    let releaseBackground: (() => void) | undefined
    let releaseStart: (() => void) | undefined
    let releaseDistro: (() => void) | undefined
    let releaseGate: (() => void) | undefined
    let releaseGlobal: (() => void) | undefined
    try {
      // One background contender per distro leaves space in the FIFO for clicks and drive lookups.
      if (background) {
        group.background ??= new PrioritySemaphore(1)
        releaseBackground = await group.background.acquire(0, signal)
      }
      if (reserve) {
        group.starts ??= new PrioritySemaphore(1)
        releaseStart = await group.starts.acquire(0, signal)
      }
      releaseDistro = await group.slots.acquire(0, signal)
      if (reserve) {
        // A stream may continue while a cold start waits. Neither queue can hold up the other.
        for (;;) {
          releaseGate = await reserve(() => {
            releaseDistro?.()
            releaseDistro = undefined
          })
          if (releaseDistro !== undefined) {
            break
          }
          const slot = group.slots.acquire(0, signal)
          if (!group.slots.pendingCount) {
            releaseDistro = await slot
            break
          }
          releaseGate?.()
          releaseGate = undefined
          releaseDistro = await slot
        }
      } else if (key && wsl) {
        releaseGate = await wsl.acquire(0, signal)
      }
      onGrant?.()
      releaseGlobal = await reads.acquire(0, signal)
      signal?.throwIfAborted()
      onGrant?.()
      return await read()
    } finally {
      releaseGlobal?.()
      releaseGate?.()
      releaseDistro?.()
      releaseStart?.()
      releaseBackground?.()
      if (--group.users === 0) {
        distros.delete(key)
      }
    }
  }

  async function waitForDistro(distro: string, signal?: AbortSignal): Promise<void> {
    const release = await distros.get(distro.toLowerCase())?.slots.acquire(0, signal)
    release?.()
  }

  return Object.assign(withSlot, { waitForDistro })
}

// Both staged and direct file uploads share a host with pastes. Keep one lane for local files.
export function createHostUploadLimit(total: number, perDistro: number, local = total) {
  const hosts = new Map<string, { run: ReturnType<typeof createWslReadLimit>; users: number }>()
  return async function withUploadSlot<T>(
    environmentId: string,
    distro: string | null | undefined,
    upload: () => Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const host = hosts.get(environmentId) ?? {
      run: createWslReadLimit(total, perDistro, local),
      users: 0
    }
    hosts.set(environmentId, host)
    host.users++
    try {
      return await host.run(distro, upload, signal)
    } finally {
      if (--host.users === 0) {
        hosts.delete(environmentId)
      }
    }
  }
}

// Leave one default libuv worker for local files.
export const withWslReadSlot = createWslReadLimit(3, 2)
