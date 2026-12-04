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

/** A surviving pipe writer can withhold EOF after the child has already exited. */
export function boundChildOutputAfterExit(child: ChildProcess): void {
  child.once('exit', () => {
    const { stdout, stderr } = child
    const streams = [stdout, stderr]
    const deadline = performance.now() + EXIT_DRAIN_MAX_MS
    let timer: NodeJS.Timeout | undefined
    let confirm: NodeJS.Immediate | undefined
    let atLimit = false
    const paused = (): boolean =>
      streams.some((stream) => stream && !stream.destroyed && stream.isPaused())
    const arm = (): void => {
      if ((atLimit && (timer || confirm)) || paused()) {
        return
      }
      if (confirm) {
        clearImmediate(confirm)
        confirm = undefined
      }
      const remaining = deadline - performance.now()
      if (timer && remaining > EXIT_DRAIN_QUIET_MS) {
        timer.refresh()
        return
      }
      clearTimeout(timer)
      atLimit = remaining <= EXIT_DRAIN_QUIET_MS
      timer = setTimeout(
        () => {
          timer = undefined
          // Give queued pipe reads a poll turn before declaring the output quiet.
          confirm = setImmediate(() => {
            confirm = undefined
            if (paused()) {
              return
            }
            // Safety decisions may consume stdout. A forced close cannot certify those bytes are complete.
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
          })
        },
        Math.min(EXIT_DRAIN_QUIET_MS, remaining)
      )
    }
    for (const stream of streams) {
      stream?.on('data', arm)
      stream?.on('resume', arm)
    }
    child.once('close', () => {
      clearTimeout(timer)
      clearImmediate(confirm)
      for (const stream of streams) {
        stream?.off('data', arm)
        stream?.off('resume', arm)
      }
    })
    arm()
  })
}
