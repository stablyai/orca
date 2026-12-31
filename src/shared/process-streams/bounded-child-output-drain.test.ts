import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, expect, it, vi } from 'vitest'
import { boundChildOutputAfterExit } from './bounded-child-output-drain'

afterEach(() => {
  vi.useRealTimers()
})

it('closes paused pipes after exit and reports incomplete stdout', async () => {
  vi.useFakeTimers()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stderr })
  const errors: unknown[] = []
  child.on('error', (error) => errors.push(error))
  boundChildOutputAfterExit(child)

  stdout.pause()
  stderr.pause()
  child.emit('exit', 0, null)
  await vi.advanceTimersByTimeAsync(2_999)
  expect(stdout.destroyed).toBe(false)

  await vi.advanceTimersByTimeAsync(10)
  expect(stdout.destroyed).toBe(true)
  expect(stderr.destroyed).toBe(true)
  expect(errors).toEqual([
    expect.objectContaining({ code: 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE' })
  ])
})

it('accepts output that was waiting while the thread was blocked past the deadline', async () => {
  // Only timeouts are fake: advancing them in one go is a blocked thread, with no pipe read in between.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const stdout = new PassThrough()
  const child = Object.assign(new EventEmitter(), { stdout, stderr: new PassThrough() })
  const errors: unknown[] = []
  let output = ''
  child.on('error', (error) => errors.push(error))
  stdout.on('data', (chunk) => (output += chunk))
  boundChildOutputAfterExit(child)

  child.emit('exit', 0, null)
  vi.advanceTimersByTime(4_000)
  stdout.write('late')
  // A pipe can report its end one event-loop turn after its last data.
  setImmediate(() => stdout.end())
  await new Promise((resolve) => stdout.once('close', resolve))

  expect(output).toBe('late')
  expect(errors).toEqual([])
})
