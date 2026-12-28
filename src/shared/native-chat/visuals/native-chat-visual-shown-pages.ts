// Bounded LRU of visual pages as last shown, with local images resolved and static links extracted.

import {
  extractNativeChatVisualStaticLinks,
  type NativeChatVisualImageLabels
} from './native-chat-visual-images'
import type { NativeChatVisualAudio } from '../../rpc-contract/structured-agent-session/agent-session-visual-params'
import {
  composeNativeChatVisualPage,
  readNativeChatVisualImages,
  type NativeChatVisualImageCall,
  type NativeChatVisualImages
} from './native-chat-visual-image-loading'

type ShownPage<P> = {
  chat: string
  page: P
  images: NativeChatVisualImages
  staticLinks: ReadonlySet<string>
  chars: number
}

/** A page after local image resolution; `hasLocalImages` is true whenever host image refs were resolved. */
export type NativeChatVisualShownPage<P extends { html: string; revision: string }> = P & {
  hasLocalImages: boolean
  hasRetryableImageFailure: boolean
  staticLinks: ReadonlySet<string>
}

// Charged per entry besides its characters, so empty values still count toward the bound.
const ENTRY_CHARS = 1024

type VisualPage = { html: string; revision: string; audio?: NativeChatVisualAudio[] }

export function nativeChatVisualPageChars(page: VisualPage): number {
  return page.html.length + (page.audio?.reduce((sum, clip) => sum + clip.base64.length, 0) ?? 0)
}

/**
 * Pages as last shown, bounded by the characters their HTML, audio and image reads hold (LRU). `chat` keys
 * the host and session, so pages of one chat share image reads; `labels` name placeholders.
 */
export function createNativeChatVisualShownPages<P extends VisualPage>(
  maxChars: number,
  labels: () => NativeChatVisualImageLabels
) {
  const entries = new Map<string, ShownPage<P>>()
  // Who still waits on each shared read, so a read nobody waits for stops fetching images.
  const waiting = new Map<string, number>()
  let chars = 0

  const forget = (key: string): void => {
    const entry = entries.get(key)
    if (entry) {
      entries.delete(key)
      chars -= entry.chars
    }
  }
  const get = (key: string): ShownPage<P> | undefined => {
    const entry = entries.get(key)
    if (entry) {
      entries.delete(key)
      entries.set(key, entry)
    }
    return entry
  }
  const wait = (key: string, delta: number): void => {
    const count = (waiting.get(key) ?? 0) + delta
    if (count > 0) {
      waiting.set(key, count)
    } else {
      waiting.delete(key)
    }
  }

  /** The page with its images filled in, built on first read of `html`, under a revision that changes when any image does. */
  const withImages = ({
    page,
    images,
    staticLinks
  }: ShownPage<P>): NativeChatVisualShownPage<P> => {
    if (images.reads.size === 0) {
      return { ...page, hasLocalImages: false, hasRetryableImageFailure: false, staticLinks }
    }
    let html: string | undefined
    return {
      ...page,
      hasLocalImages: true,
      hasRetryableImageFailure: images.hasRetryableFailure,
      staticLinks,
      revision: `${page.revision}+${images.revision}`,
      get html() {
        html ??= composeNativeChatVisualPage(page.html, images, labels())
        return html
      }
    }
  }

  return {
    forget,
    peek: (key: string): NativeChatVisualShownPage<P> | null => {
      const entry = get(key)
      return entry ? withImages(entry) : null
    },
    /** Count a caller of `read` until it settles or `signal` aborts. */
    join<T>(key: string, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
      // Already gone: never counted, so a read started for nobody stops before its images.
      if (signal?.aborted) {
        return read()
      }
      wait(key, 1)
      let left = false
      const leave = (): void => {
        if (!left) {
          left = true
          signal?.removeEventListener('abort', leave)
          wait(key, -1)
        }
      }
      signal?.addEventListener('abort', leave, { once: true })
      return read().finally(leave)
    },
    /** Read the page's images, reusing this or another page of the chat's earlier reads. */
    async inline(key: string, chat: string, page: P, call: NativeChatVisualImageCall) {
      const images = await readNativeChatVisualImages({
        html: page.html,
        call,
        previous: (src) => {
          const own = entries.get(key)?.images.reads.get(src)
          if (own?.ok) {
            return own
          }
          for (const entry of entries.values()) {
            const read = entry.chat === chat ? entry.images.reads.get(src) : undefined
            if (read?.ok) {
              return read
            }
          }
          return undefined
        },
        wanted: () => waiting.has(key)
      })
      if (images === 'abandoned') {
        return images
      }
      forget(key)
      const staticLinks = extractNativeChatVisualStaticLinks(page.html)
      const entry = {
        chat,
        page,
        images,
        staticLinks,
        chars: ENTRY_CHARS + nativeChatVisualPageChars(page)
      }
      for (const read of images.reads.values()) {
        entry.chars += read.ok ? read.uri.length : 0
      }
      if (entry.chars <= maxChars) {
        entries.set(key, entry)
        chars += entry.chars
        for (const [oldest] of entries) {
          if (chars <= maxChars) {
            break
          }
          forget(oldest)
        }
      }
      return withImages(entry)
    }
  }
}
