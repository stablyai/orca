type FrameBounds = {
  x: number
  y: number
  width: number
  height: number
  scaleX: number
  scaleY: number
}
type FrameBoundsCache = Map<Element, FrameBounds | null>
type WatchListener = [target: EventTarget, type: string, capture: boolean]

/** Used by both the page overlay and the isolated picker. Keep this factory self-contained (no class/named-const functions) for injection. */
function createBrowserPickerFrameDom() {
  return {
    isNode(value: unknown): value is Node {
      return typeof value === 'object' && value !== null && 'nodeType' in value
    },
    isElement(value: unknown): value is Element {
      return this.isNode(value) && value.nodeType === 1
    },
    isDocument(value: unknown): value is Document {
      return this.isNode(value) && value.nodeType === 9
    },
    isShadowRoot(value: unknown): value is ShadowRoot {
      return this.isNode(value) && value.nodeType === 11 && 'host' in value
    },
    nativeProp(
      key: 'ownerDocument' | 'isConnected' | 'parentNode' | 'assignedSlot',
      target: Node | null
    ): unknown {
      try {
        if (!target) {
          return undefined
        }
        const proto = (key === 'assignedSlot' ? globalThis.Element : globalThis.Node)?.prototype
        const getter = proto ? Object.getOwnPropertyDescriptor(proto, key)?.get : undefined
        const value: unknown = getter ? getter.call(target) : undefined
        return value !== undefined
          ? value
          : key === 'assignedSlot'
            ? this.isElement(target)
              ? target.assignedSlot
              : undefined
            : target[key]
      } catch {
        return undefined
      }
    },
    eachSafe<T>(items: Iterable<T>, fn: (item: T) => void): void {
      for (const item of items) {
        try {
          fn(item)
        } catch {}
      }
    },
    px(a: string, b?: string): number {
      return Number.parseFloat(a) + (b ? Number.parseFloat(b) : 0)
    },
    ownerDocument(node: Node | null): Document | null {
      const doc = this.nativeProp('ownerDocument', node)
      return this.isDocument(doc) ? doc : null
    },
    isConnected(node: Node | null): boolean {
      return Boolean(this.nativeProp('isConnected', node))
    },
    parentNode(node: Node | null): Node | null {
      const p = this.nativeProp('parentNode', node)
      return this.isNode(p) && typeof p.nodeType === 'number' ? p : null
    },
    parentElement(node: Node | null): Element | null {
      const p = this.parentNode(node)
      return this.isElement(p) ? p : null
    },
    children(el: Element): HTMLCollection {
      // Named form controls can shadow the inherited children getter.
      return Reflect.get(Object.getPrototypeOf(el), 'children', el)
    },
    shadowRoot(el: Element): ShadowRoot | null {
      try {
        return this.isShadowRoot(el.shadowRoot) ? el.shadowRoot : null
      } catch {
        return null
      }
    },
    parent(el: Element): Element | null {
      const slot = this.nativeProp('assignedSlot', el)
      const parent = this.isElement(slot) && slot.localName === 'slot' ? slot : this.parentNode(el)
      const resolved = this.isShadowRoot(parent) ? parent.host : parent
      return this.isElement(resolved) ? resolved : null
    },
    childDocument(element: Element): Document | null {
      try {
        const isFrame =
          element.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
          (element.localName === 'iframe' || element.localName === 'frame')
        const doc = isFrame && 'contentDocument' in element ? element.contentDocument : null
        return this.isDocument(doc) ? doc : null
      } catch {
        return null
      }
    },
    framesTo(owner: Document | null, root: Document): Element[] | null {
      if (!this.isDocument(owner)) {
        return null
      }
      const frames: Element[] = []
      const seen = new Set<Document>()
      try {
        for (let current: Document | null = owner; current !== root;) {
          if (!current || seen.has(current)) {
            return null
          }
          seen.add(current)
          const frame = current.defaultView?.frameElement ?? null
          if (!frame || !this.isConnected(frame) || this.childDocument(frame) !== current) {
            return null
          }
          frames.push(frame)
          current = this.ownerDocument(frame)
        }
        return frames
      } catch {
        return null
      }
    },
    frameBounds(frame: Element, child: Document, cache?: FrameBoundsCache): FrameBounds | null {
      if (cache?.has(frame)) {
        return cache.get(frame) ?? null
      }
      const bounds = this.measureFrame(frame, child)
      cache?.set(frame, bounds)
      return bounds
    },
    measureFrame(frame: Element, child: Document): FrameBounds | null {
      const view = child.defaultView
      const outer = this.ownerDocument(frame)?.defaultView
      if (!view?.innerWidth || !view.innerHeight || !outer) {
        return null
      }
      try {
        const box = frame.getBoundingClientRect()
        const style = outer.getComputedStyle(frame)
        // A bounding rectangle can map translation and positive scale, including CSS zoom.
        const seen = new Set<Element>()
        for (let node: Element | null = frame; node && !seen.has(node); node = this.parent(node)) {
          seen.add(node)
          const computed = node === frame ? style : outer.getComputedStyle(node)
          const transform = computed.transform
          if (transform && transform !== 'none') {
            const m =
              typeof DOMMatrixReadOnly === 'function' ? new DOMMatrixReadOnly(transform) : null
            if (!m?.is2D || m.b || m.c || m.a <= 0 || m.d <= 0) {
              return null
            }
          }
          if (
            (computed.rotate && computed.rotate !== 'none' && computed.rotate !== '0deg') ||
            computed.scale?.split(/\s+/).some((v) => Number.parseFloat(v) <= 0) ||
            (computed.perspective && computed.perspective !== 'none') ||
            (computed.offsetPath && computed.offsetPath !== 'none')
          ) {
            return null
          }
        }
        const left = this.px(style.borderLeftWidth, style.paddingLeft)
        const right = this.px(style.borderRightWidth, style.paddingRight)
        const top = this.px(style.borderTopWidth, style.paddingTop)
        const bottom = this.px(style.borderBottomWidth, style.paddingBottom)
        const width = this.px(style.width) + (style.boxSizing === 'border-box' ? 0 : left + right)
        const height = this.px(style.height) + (style.boxSizing === 'border-box' ? 0 : top + bottom)
        if (!(width > left + right && height > top + bottom && box.width > 0 && box.height > 0)) {
          return null
        }
        const sx = box.width / width
        const sy = box.height / height
        const vw = (width - left - right) * sx
        const vh = (height - top - bottom) * sy
        return {
          x: box.x + left * sx,
          y: box.y + top * sy,
          width: vw,
          height: vh,
          scaleX: vw / view.innerWidth,
          scaleY: vh / view.innerHeight
        }
      } catch {
        return null
      }
    },
    hit(root: Document, x: number, y: number, boundsCache?: FrameBoundsCache): Element | null {
      let scope: Document | ShadowRoot = root
      let last: Element | null = null
      let backgroundHost: Element | null = null
      try {
        for (let depth = 0; depth < 64; depth += 1) {
          if (typeof scope.elementFromPoint !== 'function') {
            return last
          }
          const element = scope.elementFromPoint(x, y)
          if (!element || element === last || element === backgroundHost) {
            return last
          }
          backgroundHost = null
          const doc = this.ownerDocument(element)
          const shadow = this.shadowRoot(element)
          if (scope !== root && doc && (element === doc.body || element === doc.documentElement)) {
            if (!shadow) {
              return last
            }
            backgroundHost = element
            scope = shadow
            continue
          }
          last = element
          if (shadow) {
            scope = shadow
            continue
          }
          const child = this.childDocument(element)
          const bounds = child && this.frameBounds(element, child, boundsCache)
          if (!child || !bounds) {
            return last
          }
          x = (x - bounds.x) / bounds.scaleX
          y = (y - bounds.y) / bounds.scaleY
          scope = child
        }
      } catch {}
      return last
    },
    rect(
      element: Element,
      root: Document,
      clip: 'visible' | 'edge' = 'visible',
      boundsCache?: FrameBoundsCache
    ): DOMRect | null {
      const owner = this.isConnected(element) ? this.ownerDocument(element) : null
      const frames = this.framesTo(owner, root)
      if (!frames || !owner) {
        return null
      }
      try {
        let rect = element.getBoundingClientRect()
        let child = owner
        for (const frame of frames) {
          const bounds = this.frameBounds(frame, child, boundsCache)
          const frameOwner = bounds ? this.ownerDocument(frame) : null
          if (!bounds || !frameOwner) {
            return null
          }
          const left = Math.min(bounds.width, Math.max(0, rect.left * bounds.scaleX))
          const top = Math.min(bounds.height, Math.max(0, rect.top * bounds.scaleY))
          const right = Math.max(0, Math.min(bounds.width, rect.right * bounds.scaleX))
          const bottom = Math.max(0, Math.min(bounds.height, rect.bottom * bounds.scaleY))
          if (clip === 'visible' && (right <= left || bottom <= top)) {
            return null
          }
          rect = new DOMRect(
            bounds.x + left,
            bounds.y + top,
            Math.max(0, right - left),
            Math.max(0, bottom - top)
          )
          child = frameOwner
        }
        return rect
      } catch {
        return null
      }
    },
    // Every box and event (type, capture) that can move the element.
    watchTargets(element: Element, root: Document) {
      const frames = this.framesTo(this.ownerDocument(element), root) ?? []
      const boxes = new Set<Element>([element, ...frames])
      const listeners = frames.map((frame): WatchListener => [frame, 'load', false])
      for (const node of [element, ...frames]) {
        const doc = this.ownerDocument(node)
        // Each node is in its own document, so every window is listened to once.
        if (doc?.defaultView) {
          listeners.push([doc.defaultView, 'scroll', true], [doc.defaultView, 'resize', false])
          this.eachSafe(doc.documentElement ? [doc.documentElement] : [], (el) => boxes.add(el))
        }
        const seen = new Set<Element>()
        for (let anc: Element | null = node; anc && !seen.has(anc); anc = this.parent(anc)) {
          seen.add(anc)
          const parent = this.parentNode(anc)
          if (this.isShadowRoot(parent)) {
            listeners.push([parent, 'scroll', true])
          }
        }
      }
      return { frames, boxes, listeners }
    },
    observe(element: Element, root: Document, refresh: () => void): () => void {
      const { boxes, listeners } = this.watchTargets(element, root)
      const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null
      this.eachSafe(boxes, (n) => resize?.observe(n, { box: 'border-box' }))
      this.eachSafe(listeners, ([t, type, capture]) => t.addEventListener(type, refresh, capture))
      return () => {
        this.eachSafe(resize ? [resize] : [], (r) => r.disconnect())
        this.eachSafe(listeners, ([t, type, capture]) =>
          t.removeEventListener(type, refresh, capture)
        )
      }
    }
  }
}

export const BrowserPickerFrameDom = createBrowserPickerFrameDom()
export const BROWSER_PICKER_FRAME_DOM_SCRIPT = `const pickerFrameDom = (${createBrowserPickerFrameDom.toString()})();\n`
