// Bounded LRU of visual pages as last shown, with local images resolved and static links extracted.

import {
  extractNativeChatVisualStaticLinks,
  type NativeChatVisualImageLabels
} from './native-chat-visual-images'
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
  lastUsedAt: number
}

/** A page after local image resolution; `hasLocalImages` is true whenever host image refs were resolved. */
type NativeChatVisualShownPage<P extends { html: string; revision: string }> = P & {
  hasLocalImages: boolean
  hasRetryableImageFailure: boolean
  staticLinks: ReadonlySet<string>
}

// Charged per entry besides its characters, so empty values still count toward the bound.
const ENTRY_CHARS = 1024

function createIdleEntrySweeper<P>(
  entries: Map<string, ShownPage<P>>,
  waiting: ReadonlyMap<string, number>,
  forget: (key: string) => void,
  idleTtlMs: number | undefined
): { schedule: () => void; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const sweep = (): void => {
    timer = null
    if (idleTtlMs === undefined) {
      return
    }
    const now = Date.now()
    let nextDelayMs: number | undefined
    for (const [key, entry] of entries) {
      if (waiting.has(key)) {
        continue
      }
      const ageMs = now - entry.lastUsedAt
      if (ageMs >= idleTtlMs) {
        forget(key)
      } else {
        const remaining = Math.max(1_000, idleTtlMs - ageMs)
        nextDelayMs = nextDelayMs === undefined ? remaining : Math.min(nextDelayMs, remaining)
      }
    }
    if (nextDelayMs !== undefined) {
      timer = setTimeout(sweep, nextDelayMs)
    }
  }
  return {
    clear,
    schedule: () => {
      if (idleTtlMs !== undefined && timer === null && entries.size > 0) {
        timer = setTimeout(sweep, idleTtlMs)
      }
    }
  }
}

/**
 * Pages as last shown, bounded by the characters their HTML and image reads hold (LRU). `chat` keys
 * the host and session, so pages of one chat share image reads; `labels` name placeholders.
 */
export function createNativeChatVisualShownPages<P extends { html: string; revision: string }>(
  maxChars: number,
  labels: () => NativeChatVisualImageLabels,
  idleTtlMs?: number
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
      if (entries.size === 0) {
        idleSweeper.clear()
      }
    }
  }
  const idleSweeper = createIdleEntrySweeper(entries, waiting, forget, idleTtlMs)
  const get = (key: string): ShownPage<P> | undefined => {
    const entry = entries.get(key)
    if (entry) {
      entry.lastUsedAt = Date.now()
      entries.delete(key)
      entries.set(key, entry)
      idleSweeper.schedule()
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
        chars: ENTRY_CHARS + page.html.length,
        lastUsedAt: Date.now()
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
        idleSweeper.schedule()
      }
      return withImages(entry)
    }
  }
}
