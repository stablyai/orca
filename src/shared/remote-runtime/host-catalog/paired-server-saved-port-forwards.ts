import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import type { SavedPortForward } from '../ssh/ssh-types'
import { loopbackPortForwardDialHost } from '../../workspace/ports/port-forward-loopback-host'

/** Who made a saved forward: a link click, or a person in the Ports dialog. Absent before this was kept. */
export type PairedSavedPortForwardSource = 'link' | 'manual'

export type PairedSavedPortForward = SavedPortForward & { source?: PairedSavedPortForwardSource }

/** A paired server's forwards, restored when it reconnects. */
export type PairedServerSavedPortForwards = {
  /** Digest of the host key they were made for; another machine paired under the same entry restores none. */
  hostKeyFingerprint: string
  forwards: PairedSavedPortForward[]
  /** Its forwards from link clicks were dropped once, after mirrored WSL networking made them useless. */
  mirroredLinkForwardsDropped?: true
}

const Port = lazyZodSchema(() => z.number().int().min(1).max(65_535))
const SavedForward = lazyZodSchema(() =>
  z.object({
    localPort: Port,
    remoteHost: z.string().max(256),
    remotePort: Port,
    label: z.string().max(256).optional(),
    // An unknown value from a newer build reads as unknown provenance, not a broken forward.
    source: z.enum(['link', 'manual']).optional().catch(undefined)
  })
)
const SavedRecord = lazyZodSchema(() =>
  z.object({
    hostKeyFingerprint: z.string().min(1).max(128),
    forwards: z.array(z.unknown()),
    mirroredLinkForwardsDropped: z.literal(true).optional().catch(undefined)
  })
)

/** Null for a record this build can't read; forwards off the server's loopback are dropped. */
export function readPairedServerSavedPortForwards(
  raw: unknown
): PairedServerSavedPortForwards | null {
  const record = SavedRecord.safeParse(raw)
  if (!record.success) {
    return null
  }
  const forwards: PairedSavedPortForward[] = []
  for (const candidate of record.data.forwards) {
    const forward = SavedForward.safeParse(candidate)
    const remoteHost = forward.success ? loopbackPortForwardDialHost(forward.data.remoteHost) : null
    if (forward.success && remoteHost) {
      const { source, ...rest } = forward.data
      forwards.push({ ...rest, remoteHost, ...(source ? { source } : {}) })
    }
  }
  const { hostKeyFingerprint, mirroredLinkForwardsDropped } = record.data
  return {
    hostKeyFingerprint,
    forwards,
    ...(mirroredLinkForwardsDropped ? { mirroredLinkForwardsDropped } : {})
  }
}
