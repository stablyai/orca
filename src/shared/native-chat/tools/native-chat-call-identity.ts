// A tool call's identity beyond its provider id, which some providers reuse: the id with a
// fixed-size fingerprint of the call's whole input.

import type { NativeChatBlock, NativeChatMessage } from '../native-chat-types'

/** A call's provider id, when it has a usable one; an unnamed or blank call can't be followed. */
export function nativeChatNamedCallId(block: NativeChatBlock): string | undefined {
  return block.type === 'tool-call' && block.callId !== undefined && block.callId.trim() !== ''
    ? block.callId
    : undefined
}

/** A 32-bit FNV-1a-style hash over `text`, from `seed` with multiplier `prime`. */
function hash32(text: string, seed: number, prime: number): number {
  let hash = seed
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, prime)
  }
  return hash >>> 0
}

/** A fixed-size fingerprint of a call's whole serialized input (its length and two independent
 *  hashes), so long or deeply nested inputs that share a preview still differ. */
export function nativeChatCallInputFingerprint(input: unknown): string {
  let text: string
  try {
    text = JSON.stringify(input) ?? String(input)
  } catch {
    text = String(input)
  }
  const first = hash32(text, 0x811c9dc5, 0x01000193).toString(16).padStart(8, '0')
  const second = hash32(text, 0x9747b28c, 0x5bd1e995).toString(16).padStart(8, '0')
  return `${text.length.toString(36)}.${first}${second}`
}

/** A named call's identity: its provider id with its input fingerprint, as collision-safe JSON. */
export function nativeChatCallIdentity(block: NativeChatBlock): string | undefined {
  const callId = nativeChatNamedCallId(block)
  return callId === undefined || block.type !== 'tool-call'
    ? undefined
    : JSON.stringify([callId, nativeChatCallInputFingerprint(block.input)])
}

/** The identities of a row's named calls, repeats kept (a row can hold two calls under one id). */
export function nativeChatCallIdentities(message: NativeChatMessage): string[] {
  return message.blocks.flatMap((block) => {
    const identity = nativeChatCallIdentity(block)
    return identity === undefined ? [] : [identity]
  })
}
