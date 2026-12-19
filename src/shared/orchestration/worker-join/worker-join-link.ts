import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { JOIN_LINK_KINDS, type JoinLinkKind } from './worker-join-contract'

/** A join link: `orca://join?code=<base64url JSON>`. It carries the secret, so it is shown once,
 *  kept in a Secret or a 0600 file, and never logged or put on a command line. */
export const JOIN_LINK_MAX_CHARACTERS = 2048

const JOIN_LINK_VERSION = 1

const JoinLinkSchema = lazyZodSchema(() =>
  z
    .object({
      v: z.literal(JOIN_LINK_VERSION),
      kind: z.enum(JOIN_LINK_KINDS),
      coordinator: z
        .object({
          addresses: z.array(z.string().min(1).max(253)).min(1).max(8),
          port: z.number().int().min(1).max(65_535),
          publicKeyB64: z.string().min(40).max(64)
        })
        .strict(),
      tokenId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
      secret: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/)
    })
    .strict()
)

export type WorkerJoinLink = {
  v: typeof JOIN_LINK_VERSION
  kind: JoinLinkKind
  coordinator: { addresses: string[]; port: number; publicKeyB64: string }
  tokenId: string
  secret: string
}

export function encodeWorkerJoinLink(link: Omit<WorkerJoinLink, 'v'>): string {
  const json = JSON.stringify(JoinLinkSchema.parse({ v: JOIN_LINK_VERSION, ...link }))
  const code = Buffer.from(json, 'utf-8').toString('base64url')
  const text = `orca://join?code=${code}`
  if (text.length > JOIN_LINK_MAX_CHARACTERS) {
    throw new Error('Join link exceeds safe size')
  }
  return text
}

/** null for anything that is not a well-formed join link; the error never echoes the input. */
export function decodeWorkerJoinLink(input: string): WorkerJoinLink | null {
  const text = input.trim()
  if (text.length === 0 || text.length > JOIN_LINK_MAX_CHARACTERS) {
    return null
  }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (
    url.protocol !== 'orca:' ||
    url.hostname !== 'join' ||
    (url.pathname !== '' && url.pathname !== '/')
  ) {
    return null
  }
  const code = url.searchParams.get('code')
  if (!code || !/^[A-Za-z0-9_-]+$/.test(code)) {
    return null
  }
  try {
    const parsed = JoinLinkSchema.safeParse(
      JSON.parse(Buffer.from(code, 'base64url').toString('utf-8'))
    )
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
