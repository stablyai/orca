import type { Mp4Track } from './mp4-movie-parser'
export function tickLessThan(
  aTick: number,
  aScale: number,
  bTick: number,
  bScale: number
): boolean {
  const left = Math.round(aTick) * bScale
  const right = Math.round(bTick) * aScale
  if (Number.isSafeInteger(left) && Number.isSafeInteger(right)) {
    return left < right
  }
  return BigInt(Math.round(aTick)) * BigInt(bScale) < BigInt(Math.round(bTick)) * BigInt(aScale)
}

export function trackEndSec(track: Mp4Track, end: number): number {
  return end < track.sampleCount
    ? track.sampleDts[end]! / track.timescale
    : (track.sampleDts[end - 1]! + track.sampleDurations[end - 1]!) / track.timescale
}

export function lowerBound(arr: Uint32Array, target: number): number {
  let lo = 0
  let hi = arr.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (arr[mid]! < target) {
      lo = mid + 1
    } else {
      hi = mid
    }
  }
  return lo
}
