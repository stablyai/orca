import { ChildProcess } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { boundChildOutputAfterExit } from './bounded-child-output-drain'

afterEach(() => {
  vi.useRealTimers()
})

it('closes paused pipes after exit and reports incomplete stdout', async () => {
  vi.useFakeTimers()
  const child = new ChildProcess()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  child.stdout = stdout
  child.stderr = stderr
  const errors: unknown[] = []
  child.on('error', (error) => errors.push(error))
  boundChildOutputAfterExit(child)

  stdout.pause()
  stderr.pause()
  child.emit('exit', 0, null)
  await vi.advanceTimersByTimeAsync(2_999)
  expect(stdout.destroyed).toBe(false)

  await vi.advanceTimersByTimeAsync(2)
  expect(stdout.destroyed).toBe(true)
  expect(stderr.destroyed).toBe(true)
  expect(errors).toEqual([
    expect.objectContaining({ code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE' })
  ])
})
