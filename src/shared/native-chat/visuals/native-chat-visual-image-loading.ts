// Read a visual's images from the chat's host, page by page, cache them, and inline them as data: URIs, so the sandbox never fetches.

import { buildImageDataUri } from '../../file-preview/image-data-uri'
import { PrioritySemaphore } from '../../concurrency/priority-semaphore'
import type { AgentSessionReadVisualImageResult } from '../../rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES,
  NATIVE_CHAT_VISUAL_IMAGES_MAX_BYTES,
  NATIVE_CHAT_VISUAL_IMAGES_MAX_COUNT,
  composeNativeChatVisualImages,
  findNativeChatVisualImageRefs,
  type NativeChatVisualImageFailure,
  type NativeChatVisualImageLabels,
  type NativeChatVisualImageRead
} from './native-chat-visual-images'

type ImageLoaded = Extract<NativeChatVisualImageRead, { ok: true }>

/** One host call: the RPC result, `unreachable` for no answer, `unsupported` for a host without the method. */
export type NativeChatVisualImageCall = (params: {
  src: string
  literalAmpersands?: true
  knownRevision?: string
  offset?: number
  maxBytes?: number
}) => Promise<
  AgentSessionReadVisualImageResult | { ok: false; error: string } | 'unreachable' | 'unsupported'
>

type ImagePage = Extract<AgentSessionReadVisualImageResult, { base64: string }>

// Anything malformed proves nothing about the file.
function isImagePage(value: unknown): value is ImagePage {
  return (
    typeof value === 'object' &&
    value !== null &&
    'ok' in value &&
    value.ok === true &&
    'revision' in value &&
    typeof value.revision === 'string' &&
    'mimeType' in value &&
    typeof value.mimeType === 'string' &&
    'base64' in value &&
    typeof value.base64 === 'string' &&
    value.base64.length % 4 === 0 &&
    'sizeBytes' in value &&
    Number.isSafeInteger(value.sizeBytes) &&
    'offset' in value &&
    Number.isSafeInteger(value.offset)
  )
}

function decodedLength(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0
  return (base64.length / 4) * 3 - padding
}

const HOST_FAILURES: Readonly<Record<string, NativeChatVisualImageFailure>> = {
  not_found: 'not_found',
  not_an_image: 'not_an_image',
  too_large: 'too_large'
}

// Each reply can be megabytes: a client reads two images at a time across all its visuals.
const imageReads = new PrioritySemaphore(2)

const UNAVAILABLE: NativeChatVisualImageRead = { ok: false, reason: 'unavailable' }
const TOO_LARGE: NativeChatVisualImageRead = { ok: false, reason: 'too_large' }

type ImageOutcome = {
  read: NativeChatVisualImageRead
  /** Bytes that crossed the wire, kept or not. */
  spent: number
  /** No more reads this round: the host lacks the method or stopped answering, or nobody waits. */
  stop?: 'unsupported' | 'lost' | 'abandoned'
}

/**
 * One image, page by page, no larger than `maxBytes`; `cached` lets an unchanged image cost no
 * bytes. Any failure leaves this image unavailable rather than the whole page.
 */
async function readImage(
  call: NativeChatVisualImageCall,
  src: string,
  cached: ImageLoaded | undefined,
  maxBytes: number,
  wanted: () => boolean
): Promise<ImageOutcome> {
  const source: Parameters<NativeChatVisualImageCall>[0] = { src }
  if (src.includes('&amp;')) {
    source.literalAmpersands = true
  }
  let spent = 0
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const known = attempt === 0 ? cached?.revision : undefined
    const first = await call({ ...source, maxBytes, ...(known ? { knownRevision: known } : {}) })
    if (first === 'unsupported' || first === 'unreachable') {
      return { read: UNAVAILABLE, spent, stop: first === 'unsupported' ? 'unsupported' : 'lost' }
    }
    if (typeof first !== 'object' || first === null) {
      return { read: UNAVAILABLE, spent }
    }
    if (!first.ok) {
      return { read: { ok: false, reason: HOST_FAILURES[first.error] ?? 'unavailable' }, spent }
    }
    if ('unchanged' in first) {
      if (cached?.revision === first.revision && cached.bytes <= maxBytes) {
        return { read: cached, spent }
      }
      continue
    }
    if (!isImagePage(first) || first.offset !== 0) {
      return { read: UNAVAILABLE, spent }
    }
    if (first.sizeBytes > maxBytes) {
      return { read: TOO_LARGE, spent }
    }
    const parts = [first.base64]
    let offset = decodedLength(first.base64)
    spent += offset
    while (offset < first.sizeBytes && spent <= maxBytes * 2) {
      if (!wanted()) {
        return { read: UNAVAILABLE, spent, stop: 'abandoned' }
      }
      const next = await call({ ...source, offset, maxBytes })
      if (next === 'unreachable') {
        return { read: UNAVAILABLE, spent, stop: 'lost' }
      }
      spent += isImagePage(next) ? decodedLength(next.base64) : 0
      // The file changed between pages: start over once.
      if (
        !isImagePage(next) ||
        next.revision !== first.revision ||
        next.offset !== offset ||
        !next.base64
      ) {
        break
      }
      parts.push(next.base64)
      offset += decodedLength(next.base64)
    }
    if (offset !== first.sizeBytes) {
      continue
    }
    const uri = buildImageDataUri(first.mimeType, parts.join(''))
    return {
      read: uri ? { ok: true, revision: first.revision, uri, bytes: first.sizeBytes } : TOO_LARGE,
      spent
    }
  }
  return { read: UNAVAILABLE, spent }
}

/** A page's image reads by source; `revision` changes whenever any image does. */
export type NativeChatVisualImages = {
  reads: ReadonlyMap<string, NativeChatVisualImageRead>
  revision: string
}

/** The page with its images filled in from earlier reads; no host call. */
export function composeNativeChatVisualPage(
  html: string,
  images: NativeChatVisualImages,
  labels: NativeChatVisualImageLabels
): string {
  return images.reads.size === 0
    ? html
    : composeNativeChatVisualImages(html, findNativeChatVisualImageRefs(html), images.reads, labels)
}

/**
 * Read every image a page names. One at a time, so the page budget admits each before its bytes
 * move; `previous` reads let unchanged images cost no bytes; stops once nobody `wanted` it.
 */
export async function readNativeChatVisualImages(args: {
  html: string
  call: NativeChatVisualImageCall
  previous: (src: string) => ImageLoaded | undefined
  wanted: () => boolean
  /** The page's image budget when smaller than usual, such as a shared copy's size limit. */
  maxBytes?: number
}): Promise<NativeChatVisualImages | 'abandoned'> {
  const uses = new Map<string, number>()
  for (const { src } of findNativeChatVisualImageRefs(args.html)) {
    uses.set(src, (uses.get(src) ?? 0) + 1)
  }
  const reads = new Map<string, NativeChatVisualImageRead>()
  const revisions: string[] = []
  // Charged per use, since each embeds its own copy, and for bytes fetched then refused.
  let budget = Math.min(NATIVE_CHAT_VISUAL_IMAGES_MAX_BYTES, args.maxBytes ?? Infinity)
  let stopped = false
  for (const [src, count] of [...uses].slice(0, NATIVE_CHAT_VISUAL_IMAGES_MAX_COUNT)) {
    if (!args.wanted()) {
      return 'abandoned'
    }
    const maxBytes = Math.min(NATIVE_CHAT_VISUAL_IMAGE_MAX_BYTES, Math.floor(budget / count))
    let read: NativeChatVisualImageRead = maxBytes > 0 ? UNAVAILABLE : TOO_LARGE
    if (!stopped && maxBytes > 0) {
      const release = await imageReads.acquire(0)
      // The wait for a slot may outlast the last viewer.
      if (!args.wanted()) {
        release()
        return 'abandoned'
      }
      const outcome = await readImage(
        args.call,
        src,
        args.previous(src),
        maxBytes,
        args.wanted
      ).finally(release)
      if (outcome.stop === 'abandoned') {
        return 'abandoned'
      }
      read = outcome.read
      stopped = outcome.stop !== undefined
      budget -= Math.max(outcome.spent, read.ok ? read.bytes * count : 0)
    }
    reads.set(src, read)
    revisions.push(read.ok ? read.revision.slice(0, 12) : read.reason)
  }
  return { reads, revision: revisions.join('.') }
}
