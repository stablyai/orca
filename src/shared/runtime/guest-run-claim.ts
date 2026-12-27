import { open, symlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import process from 'node:process'
import { GUEST_RUN_BEGAN_SUFFIX, GUEST_RUN_CLAIM_ENV } from './guest-program'

let claim: string | undefined

/** Takes the claim out of the environment, which the CLIs a task starts inherit. */
export function takeGuestRunClaim(): void {
  claim = process.env[GUEST_RUN_CLAIM_ENV]
  delete process.env[GUEST_RUN_CLAIM_ENV]
}

/** Tells the host, whose pipe may be gone, that this run may have changed something. False: it isn't on disk, so the run must change nothing and exit as refused. */
export async function markGuestRunBegan(): Promise<boolean> {
  const mark = claim
  claim = undefined
  if (!mark) {
    return true
  }
  try {
    await symlink('1', `${mark}${GUEST_RUN_BEGAN_SUFFIX}`)
    const folder = await open(dirname(mark), 'r')
    await folder.sync().finally(() => folder.close())
    return true
  } catch {
    return false
  }
}
