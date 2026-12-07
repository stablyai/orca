/** Guest frame → main: an anchor, area, form, or sandboxed iframe host report. */
export const BROWSER_GUEST_NOOPENER_NAVIGATION_CHANNEL = 'browser:guestNoOpenerNavigation'

type Nav = {
  kind: 'link' | 'form'
  url: string
  target: string
  suppressReferrer: boolean
  sandboxed?: boolean
}
export type BrowserGuestNoOpenerNavigation =
  | Nav
  | { kind: 'sandbox'; restricted: boolean; safeOpaque: number }
type FrameRef = {
  readonly frameTreeNodeId: number
  readonly origin: string
  readonly parent: FrameRef | null
  readonly frames: readonly FrameRef[]
}
type NavReq = { url: string; frameName?: string; features?: string; postBody?: unknown }
type FrameEvt = { readonly senderFrame?: FrameRef | null }

const own = (o: unknown, k: string): unknown =>
  typeof o === 'object' && o !== null ? Object.getOwnPropertyDescriptor(o, k)?.value : undefined

const parse = (p: unknown): BrowserGuestNoOpenerNavigation | null => {
  const kind = own(p, 'kind')
  if (kind === 'sandbox') {
    const [r, s] = [own(p, 'restricted'), own(p, 'safeOpaque')]
    return typeof r === 'boolean' && typeof s === 'number' && Number.isInteger(s) && s >= -1
      ? { kind, restricted: r, safeOpaque: s }
      : null
  }
  const [url, t, sr, sb] = ['url', 'target', 'suppressReferrer', 'sandboxed'].map((k) => own(p, k))
  const ok =
    (kind === 'link' || kind === 'form') && typeof url === 'string' && typeof t === 'string'
  return ok && t.trim() && typeof sr === 'boolean' && (sb === undefined || typeof sb === 'boolean')
    ? { kind, url, target: t.trim(), suppressReferrer: sr, sandboxed: sb }
    : null
}

const matches = ({ kind, url, target }: Nav, req: NavReq): boolean => {
  const fn = req.frameName ?? ''
  const blank = target.toLowerCase() === '_blank'
  if (
    req.postBody ||
    req.features?.trim() ||
    !(blank ? !fn || fn.toLowerCase() === '_blank' : fn === target)
  ) {
    return false
  }
  try {
    const [a, b] = [new URL(url), new URL(req.url)]
    return kind === 'link' || url === req.url
      ? url === req.url
      : a.origin === b.origin && a.pathname === b.pathname
  } catch {
    return url === req.url
  }
}

export function createNoOpenerNavigationTracker(
  now: () => number,
  isRecent: (a: number, b: number) => boolean
) {
  let pending: { at: number; report: Nav; frame: FrameRef | null } | null = null
  const hosts = new Map<number, { restricted: boolean; safeOpaque: number }>()
  const readFrame = (ev?: FrameEvt): FrameRef | null => {
    try {
      return ev?.senderFrame ?? null
    } catch {
      return null
    }
  }
  const over = (f: FrameRef) =>
    f.frames.filter((c) => c.origin === 'null').length >
    (hosts.get(f.frameTreeNodeId)?.safeOpaque ?? 0)
  const restr = (f: FrameRef) => hosts.get(f.frameTreeNodeId)?.restricted === true
  return {
    record: (payload: unknown, ev?: FrameEvt): void => {
      const p = payload === null ? null : parse(payload)
      const f = readFrame(ev)
      if (payload === null) {
        if (!ev || pending?.frame?.frameTreeNodeId === f?.frameTreeNodeId) {
          pending = null
        }
      } else if (p?.kind === 'sandbox' && f) {
        const next = { restricted: restr(f) || p.restricted, safeOpaque: p.safeOpaque }
        const id = f.frameTreeNodeId
        void (p.safeOpaque < 0 ? hosts.delete(id) : hosts.set(id, next))
      } else if (p && p.kind !== 'sandbox') {
        pending = { at: now(), report: p, frame: f }
      }
    },
    reset: (): void => void ((pending = null), hosts.clear()),
    consume: (req: NavReq) => {
      const cur = pending
      if (!cur || !isRecent(cur.at, now())) {
        return ((pending = null), null)
      }
      if (!matches(cur.report, req)) {
        return null
      }
      pending = null
      const { suppressReferrer, sandboxed } = cur.report
      return { suppressReferrer, sandboxed: sandboxed === true, frame: cur.frame }
    },
    hasRestrictedSandbox: (main?: FrameRef | null, nav?: FrameRef | null): boolean => {
      try {
        if (nav) {
          for (let f: FrameRef | null = nav; f; f = f.parent) {
            const p = f.parent
            if (p ? restr(p) || (f.origin === 'null' && over(p)) : f.origin === 'null') {
              return true
            }
          }
          return false
        }
        const walk = (f: FrameRef): boolean =>
          (restr(f) && f.frames.length > 0) || over(f) || f.frames.some(walk)
        return Boolean(main && (main.origin === 'null' || walk(main)))
      } catch {
        return true
      }
    }
  }
}

export type NoOpenerNavigationTracker = ReturnType<typeof createNoOpenerNavigationTracker>
