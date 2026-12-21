import { readFile } from 'node:fs/promises'
import { runProcess } from '@orca/process-host'
import { runPsInProcess } from '../../process-observation/darwin/libproc-process-table'
import type { AgentProcessIdentity, AgentProcessVerdict } from './agent-process-presence'

export type AgentProcessObservation =
  | {
      verdict: 'live'
      startTime: string
      zombie: boolean
      stopped?: boolean
      /** Its process group is its terminal's foreground group; absent where the host gives no groups. */
      foreground?: boolean
    }
  | { verdict: 'unverifiable' | 'exited' }

function isMissing(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && (error.code === 'ESRCH' || error.code === 'ENOENT')
  )
}

/** pgrp against its terminal's foreground group (tpgid): equal when the job, whichever of its processes, is in front. */
function inForegroundGroup(
  pgrp: string | undefined,
  tpgid: string | undefined
): { foreground?: boolean } {
  const group = Number(pgrp)
  const front = Number(tpgid)
  return Number.isSafeInteger(group) && Number.isSafeInteger(front) && group > 0
    ? { foreground: group === front }
    : {}
}

export async function readAgentProcess(pid: number): Promise<AgentProcessObservation> {
  try {
    if (process.platform === 'linux') {
      const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch((error) => {
        if (isMissing(error)) {
          return null
        }
        throw error
      })
      if (stat === null) {
        return { verdict: 'exited' }
      }
      const fields = stat
        .slice(stat.lastIndexOf(')') + 2)
        .trim()
        .split(/\s+/)
      const boot = (
        await readFile('/proc/sys/kernel/random/boot_id', 'utf8').catch(() => '')
      ).trim()
      if (!/^\d+$/.test(fields[19] ?? '') || !boot) {
        return { verdict: 'unverifiable' }
      }
      return {
        verdict: 'live',
        startTime: `${boot}:${fields[19]}`,
        zombie: fields[0] === 'Z',
        stopped: fields[0] === 'T' || fields[0] === 't',
        ...inForegroundGroup(fields[2], fields[5])
      }
    }
    if (process.platform === 'darwin') {
      const args = ['-p', String(pid), '-o', 'stat=,pgid=,tpgid=,lstart=']
      // Pin the hook capture's zone/locale so local-time lstart strings compare.
      const env = { ...process.env, TZ: 'UTC0', LC_ALL: 'C', LANG: 'C' }
      const result =
        (await runPsInProcess(args, { env, timeoutMs: 1000, maxOutputBytes: 4096 })) ??
        (await runProcess({
          program: '/bin/ps',
          args,
          env,
          timeoutMs: 1000,
          maxOutputBytes: 4096
        }))
      if (!result.timedOut && result.code === 0) {
        const match = /^\s*(\S+)\s+(-?\d+)\s+(-?\d+)\s+(.+?)\s*$/.exec(result.stdout)
        if (match) {
          return {
            verdict: 'live',
            startTime: match[4],
            zombie: match[1].startsWith('Z'),
            stopped: match[1].startsWith('T'),
            ...inForegroundGroup(match[2], match[3])
          }
        }
      }
      try {
        process.kill(pid, 0)
      } catch (error) {
        if (isMissing(error)) {
          return { verdict: 'exited' }
        }
      }
    }
  } catch {
    return { verdict: 'unverifiable' }
  }
  // Windows identities are read by the host's own reader (readHostAgentProcess in main).
  return { verdict: 'unverifiable' }
}

export async function probeAgentProcessPresence(
  identity: AgentProcessIdentity | undefined,
  read: (pid: number) => Promise<AgentProcessObservation> = readAgentProcess,
  platform: NodeJS.Platform = process.platform,
  onSuspensionObserved?: (suspended: boolean) => void
): Promise<AgentProcessVerdict> {
  if (!identity || identity.platform !== platform) {
    return 'unverifiable'
  }
  const observed = await read(identity.pid).catch(() => ({ verdict: 'unverifiable' as const }))
  if (observed.verdict !== 'live') {
    return observed.verdict
  }
  if (observed.zombie || observed.startTime !== identity.startTime) {
    return 'exited'
  }
  onSuspensionObserved?.(observed.stopped === true)
  // Ctrl-Z suspension proves existence but not active terminal ownership.
  return observed.stopped ? 'unverifiable' : 'live'
}
