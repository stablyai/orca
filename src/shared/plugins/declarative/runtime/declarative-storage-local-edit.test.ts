import { expect, it, vi } from 'vitest'
import { atom, read, set } from './declarative-atoms'
import { createDeclarativePersistence } from './declarative-storage-sync'

it('keeps pending local edits across storage refreshes until their writes are flushed', async () => {
  vi.useFakeTimers()
  const key = 'local-edit.todos'
  const todos = atom<unknown>(key, [], { persist: 'storage' })
  const listeners = new Set<(change: { key: string }) => void>()
  let stored: unknown = ['saved']
  let nextRead: Promise<unknown> | undefined
  const errors: unknown[] = []
  const persistence = createDeclarativePersistence({
    bridge: {
      storage: {
        get: async () => nextRead ?? stored,
        set: async (_key, value) => {
          stored = value
        },
        delete: async () => {
          stored = null
        },
        keys: async () => [key],
        onDidChange: (listener) => {
          listeners.add(listener)
          return {
            dispose: () => {
              listeners.delete(listener)
            }
          }
        }
      }
    },
    post: () => {},
    report: (error) => {
      errors.push(error)
    }
  })
  try {
    await persistence.loaded()
    const refresh = Promise.withResolvers<unknown>()
    nextRead = refresh.promise
    stored = ['worker update']
    for (const listener of listeners) {
      listener({ key })
    }
    set(todos, ['my newer edit'])
    refresh.resolve(['worker update'])
    await persistence.loaded()

    expect(read(todos)).toEqual(['my newer edit'])
    persistence.flush()
    expect(stored).toEqual(['my newer edit'])

    const laterRefresh = Promise.withResolvers<unknown>()
    nextRead = laterRefresh.promise
    set(todos, ['my next edit'])
    stored = ['another worker update']
    for (const listener of listeners) {
      listener({ key })
    }
    laterRefresh.resolve(['another worker update'])
    await persistence.loaded()

    expect(read(todos)).toEqual(['my next edit'])
    persistence.flush()
    expect(stored).toEqual(['my next edit'])

    nextRead = undefined
    stored = ['later worker update']
    for (const listener of listeners) {
      listener({ key })
    }
    await persistence.loaded()
    expect(read(todos)).toEqual(['later worker update'])
    expect(errors).toEqual([])

    set(todos, 1n)
    persistence.flush()
    expect(errors).toHaveLength(1)
    expect(stored).toEqual(['later worker update'])
    stored = ['recovered worker value']
    for (const listener of listeners) {
      listener({ key })
    }
    await persistence.loaded()
    expect(read(todos)).toEqual(['recovered worker value'])
  } finally {
    persistence.flush()
    persistence.dispose()
    vi.useRealTimers()
  }
})
