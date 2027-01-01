import type { ChildProcess } from 'node:child_process'

const EXIT_DRAIN_QUIET_MS = 1_000
const EXIT_DRAIN_MAX_MS = 3_000
const INCOMPLETE_STDOUT = 'ERR_ORCA_CHILD_STDOUT_DRAIN_INCOMPLETE'

export function isIncompleteChildOutput(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === INCOMPLETE_STDOUT
  )
}

// Keep in step with worker-thread-bounded-output-drain.ts, a copy that stays out of this module's bundle chunk.
/** A surviving pipe writer can withhold EOF after the child has already exited. */
export function boundChildOutputAfterExit(
  child: Pick<ChildProcess, 'stdout' | 'stderr'> & {
    once(event: 'exit' | 'close', listener: () => void): void
    emit(event: 'error', error: Error): void
  }
): void {
  child.once('exit', () => {
    const { stdout, stderr } = child
    const streams = [stdout, stderr]
    let timer: NodeJS.Timeout | undefined
    let confirm: NodeJS.Immediate | undefined
    let finalClose: NodeJS.Immediate | undefined
    const paused = (): boolean =>
      streams.some((stream) => stream && !stream.destroyed && stream.isPaused())
    const clearDrain = (): void => {
      clearTimeout(deadline)
      clearTimeout(timer)
      clearImmediate(confirm)
      clearImmediate(finalClose)
      for (const stream of streams) {
        stream?.off('data', arm)
        stream?.off('resume', arm)
      }
    }
    const closeOutput = (): void => {
      clearDrain()
      // A forced close cannot certify that stdout is complete, including when backpressured.
      if (stdout && !stdout.readableEnded) {
        child.emit(
          'error',
          Object.assign(new Error('Git stdout did not finish after exit.'), {
            code: INCOMPLETE_STDOUT
          })
        )
      }
      stdout?.destroy()
      stderr?.destroy()
    }
    const arm = (): void => {
      if (paused()) {
        return
      }
      if (confirm) {
        clearImmediate(confirm)
        confirm = undefined
      }
      if (timer) {
        timer.refresh()
        return
      }
      timer = setTimeout(() => {
        timer = undefined
        // Give queued pipe reads a poll turn before declaring the output quiet.
        confirm = setImmediate(() => {
          confirm = undefined
          if (!paused()) {
            closeOutput()
          }
        })
      }, EXIT_DRAIN_QUIET_MS)
    }
    const deadline = setTimeout(() => {
      // Other work may have blocked this thread past the deadline; poll once for held-back data and once for its EOF.
      finalClose = setImmediate(() => {
        finalClose = setImmediate(closeOutput)
      })
    }, EXIT_DRAIN_MAX_MS)
    for (const stream of streams) {
      stream?.on('data', arm)
      stream?.on('resume', arm)
    }
    child.once('close', clearDrain)
    arm()
  })
}
