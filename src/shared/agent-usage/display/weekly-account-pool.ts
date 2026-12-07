import { clampUsedPercent, type UsagePercentageDisplay } from './usage-percentage-display'

export const STALE_READING_THRESHOLD_MS = 30 * 60 * 1000

const MINUTE_MS = 60_000
const MIN_SEGMENT_DEG = 0.05

export type AccountPoolMember = {
  id: string
  usedPercent: number
  windowMinutes: number
  resetsAt: number | null
  updatedAt: number
  stale?: boolean
}

export type AccountPoolSegment = {
  id: string
  startDeg: number
  endDeg: number
  stale: boolean
}

export type AccountWindowPool = {
  count: number
  pooledUsedPercent: number
  pooledRemainingPercent: number
  displayedPercent: number
  segments: AccountPoolSegment[]
  meanElapsedShare: number | null
  soonestResetAt: number | null
  meanResetRemainingMs: number | null
  oldestUpdatedAt: number | null
}

export function isReadingStale(updatedAt: number, now: number): boolean {
  return Number.isFinite(updatedAt) && updatedAt > 0 && now - updatedAt > STALE_READING_THRESHOLD_MS
}

/** Equal-weight pool for one window across accounts; segments run contiguously from 12 o'clock. */
export function computeAccountWindowPool(
  members: readonly AccountPoolMember[],
  display: UsagePercentageDisplay,
  now: number
): AccountWindowPool | null {
  const finiteMembers = members.filter((member) => Number.isFinite(member.usedPercent))
  const count = finiteMembers.length
  if (count === 0) {
    return null
  }

  let usedSum = 0
  let elapsedSum = 0
  let elapsedCount = 0
  let resetRemainingSum = 0
  let resetCount = 0
  const resets: number[] = []
  let oldestUpdatedAt: number | null = null
  const segments: AccountPoolSegment[] = []
  let cursorDeg = 0

  for (const member of finiteMembers) {
    const used = clampUsedPercent(member.usedPercent)
    usedSum += used

    const memberDisplayed = display === 'used' ? used : 100 - used
    const sweepDeg = (360 * memberDisplayed) / 100 / count
    if (sweepDeg > MIN_SEGMENT_DEG) {
      segments.push({
        id: member.id,
        startDeg: cursorDeg,
        endDeg: cursorDeg + sweepDeg,
        stale: member.stale ?? isReadingStale(member.updatedAt, now)
      })
    }
    cursorDeg += sweepDeg

    if (member.resetsAt !== null && Number.isFinite(member.resetsAt)) {
      resets.push(member.resetsAt)
      const remainingMs = Math.max(0, member.resetsAt - now)
      resetRemainingSum += remainingMs
      resetCount += 1
      if (member.windowMinutes > 0) {
        const elapsed = Math.max(
          0,
          Math.min(1, 1 - (member.resetsAt - now) / MINUTE_MS / member.windowMinutes)
        )
        elapsedSum += elapsed
        elapsedCount += 1
      }
    }

    if (Number.isFinite(member.updatedAt) && member.updatedAt > 0) {
      oldestUpdatedAt =
        oldestUpdatedAt === null ? member.updatedAt : Math.min(oldestUpdatedAt, member.updatedAt)
    }
  }

  const pooledUsedPercent = usedSum / count
  const pooledRemainingPercent = 100 - pooledUsedPercent
  const displayedPercent = display === 'used' ? pooledUsedPercent : pooledRemainingPercent
  const pendingResets = resets.filter((ts) => ts > now)
  const soonestResetAt =
    resets.length === 0 ? null : Math.min(...(pendingResets.length > 0 ? pendingResets : resets))

  return {
    count,
    pooledUsedPercent,
    pooledRemainingPercent,
    displayedPercent,
    segments,
    meanElapsedShare: elapsedCount > 0 ? elapsedSum / elapsedCount : null,
    soonestResetAt,
    meanResetRemainingMs: resetCount > 0 ? resetRemainingSum / resetCount : null,
    oldestUpdatedAt
  }
}
