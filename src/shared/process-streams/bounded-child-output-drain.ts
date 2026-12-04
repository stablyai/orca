import type { ChildProcess } from 'node:child_process'

const EXIT_DRAIN_QUIET_MS = 1_000

/** A surviving pipe writer can withhold EOF after the child has already exited. */
export function boundChildOutputAfterExit(child: ChildProcess): void {
  child.once('exit', () => {
    const { stdout, stderr } = child
    const streams = [stdout, stderr]
    let timer: NodeJS.Timeout | undefined
    let confirm: NodeJS.Immediate | undefined
    const paused = (): boolean =>
      streams.some((stream) => stream && !stream.destroyed && stream.isPaused())
    const arm = (): void => {
      if (confirm) {
        clearImmediate(confirm)
        confirm = undefined
      }
      if (timer) {
        timer.refresh()
      } else if (!paused()) {
        timer = setTimeout(() => {
          timer = undefined
          // Give queued pipe reads a poll turn before declaring the output quiet.
          confirm = setImmediate(() => {
            confirm = undefined
            if (!paused()) {
              stdout?.destroy()
              stderr?.destroy()
            }
          })
        }, EXIT_DRAIN_QUIET_MS)
      }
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
