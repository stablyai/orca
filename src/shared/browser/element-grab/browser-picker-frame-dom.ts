/** Used by both the page overlay and the isolated picker. Keep the methods self-contained for injection. */
export class BrowserPickerFrameDom {
  private static isShadowRoot(node: Node | null): node is ShadowRoot {
    return node?.nodeType === 11 && 'host' in node
  }

  private static parent(element: Element): Element | null {
    const slot = element.assignedSlot
    if (slot?.localName === 'slot') {
      return slot
    }
    const parent = element.parentNode
    return this.isShadowRoot(parent) ? parent.host : element.parentElement
  }

  private static isFrame(element: Element): element is HTMLIFrameElement | HTMLFrameElement {
    return (
      element.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      (element.localName === 'iframe' || element.localName === 'frame')
    )
  }

  static childDocument(element: Element): Document | null {
    return this.isFrame(element) ? element.contentDocument : null
  }

  static framesTo(owner: Document, root: Document): Element[] | null {
    const frames: Element[] = []
    for (let current = owner; current !== root;) {
      const frame = current.defaultView?.frameElement
      if (!frame?.isConnected || this.childDocument(frame) !== current) {
        return null
      }
      frames.push(frame)
      current = frame.ownerDocument
    }
    return frames
  }

  private static frameBounds(frame: Element, child: Document) {
    const view = child.defaultView
    const outer = frame.ownerDocument.defaultView
    if (!view?.innerWidth || !view.innerHeight || !outer) {
      return null
    }
    const box = frame.getBoundingClientRect()
    const style = outer.getComputedStyle(frame)
    // A bounding rectangle can map translation and positive scale, including CSS zoom.
    for (let node: Element | null = frame; node; node = this.parent(node)) {
      const computed = node === frame ? style : outer.getComputedStyle(node)
      const transform = computed.transform
      if (transform && transform !== 'none') {
        const matrix = new DOMMatrixReadOnly(transform)
        if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0) {
          return null
        }
      }
      if (
        (computed.rotate && computed.rotate !== 'none' && computed.rotate !== '0deg') ||
        computed.scale?.split(' ').some((value) => Number.parseFloat(value) < 0) ||
        (computed.perspective && computed.perspective !== 'none') ||
        (computed.offsetPath && computed.offsetPath !== 'none')
      ) {
        return null
      }
    }
    const left = Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft)
    const right = Number.parseFloat(style.borderRightWidth) + Number.parseFloat(style.paddingRight)
    const top = Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop)
    const bottom =
      Number.parseFloat(style.borderBottomWidth) + Number.parseFloat(style.paddingBottom)
    const borderBox = style.boxSizing === 'border-box'
    const width = Number.parseFloat(style.width) + (borderBox ? 0 : left + right)
    const height = Number.parseFloat(style.height) + (borderBox ? 0 : top + bottom)
    if (!(width > left + right && height > top + bottom && box.width > 0 && box.height > 0)) {
      return null
    }
    const scaleX = box.width / width
    const scaleY = box.height / height
    const viewportWidth = (width - left - right) * scaleX
    const viewportHeight = (height - top - bottom) * scaleY
    return {
      x: box.x + left * scaleX,
      y: box.y + top * scaleY,
      width: viewportWidth,
      height: viewportHeight,
      scaleX: viewportWidth / view.innerWidth,
      scaleY: viewportHeight / view.innerHeight
    }
  }

  static hit(root: Document, x: number, y: number): Element | null {
    let scope: Document | ShadowRoot = root
    let last: Element | null = null
    for (;;) {
      if (typeof scope.elementFromPoint !== 'function') {
        return last
      }
      const element: Element | null = scope.elementFromPoint(x, y)
      if (!element || element === last) {
        return last
      }
      if (
        scope !== root &&
        (element === element.ownerDocument.body ||
          element === element.ownerDocument.documentElement)
      ) {
        return last
      }
      last = element
      const shadow = element.shadowRoot
      if (this.isShadowRoot(shadow)) {
        scope = shadow
        continue
      }
      const child = this.childDocument(element)
      const bounds = child && this.frameBounds(element, child)
      if (!child || !bounds) {
        return last
      }
      x = (x - bounds.x) / bounds.scaleX
      y = (y - bounds.y) / bounds.scaleY
      scope = child
    }
  }

  static rect(element: Element, root: Document): DOMRect | null {
    if (!element.isConnected) {
      return null
    }
    const frames = this.framesTo(element.ownerDocument, root)
    if (!frames) {
      return null
    }
    let rect = element.getBoundingClientRect()
    let child = element.ownerDocument
    for (const frame of frames) {
      const bounds = this.frameBounds(frame, child)
      if (!bounds) {
        return null
      }
      const left = Math.max(0, rect.left * bounds.scaleX)
      const top = Math.max(0, rect.top * bounds.scaleY)
      const right = Math.min(bounds.width, rect.right * bounds.scaleX)
      const bottom = Math.min(bounds.height, rect.bottom * bounds.scaleY)
      if (right <= left || bottom <= top) {
        return null
      }
      rect = new DOMRect(bounds.x + left, bounds.y + top, right - left, bottom - top)
      child = frame.ownerDocument
    }
    return rect
  }

  static observe(element: Element, root: Document, refresh: () => void): () => void {
    const frames = this.framesTo(element.ownerDocument, root) ?? []
    const scrollTargets = new Set<EventTarget>()
    const windows = new Set<Window>()
    const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null
    for (const node of [element, ...frames]) {
      resize?.observe(node, { box: 'border-box' })
      const { defaultView, documentElement } = node.ownerDocument
      if (defaultView && !windows.has(defaultView)) {
        windows.add(defaultView)
        scrollTargets.add(defaultView)
        resize?.observe(documentElement)
      }
      for (let ancestor: Element | null = node; ancestor; ancestor = this.parent(ancestor)) {
        const parent = ancestor.parentNode
        if (this.isShadowRoot(parent)) {
          scrollTargets.add(parent)
        }
      }
    }
    scrollTargets.forEach((target) => target.addEventListener('scroll', refresh, true))
    windows.forEach((view) => view.addEventListener('resize', refresh))
    frames.forEach((frame) => frame.addEventListener('load', refresh))
    return () => {
      resize?.disconnect()
      scrollTargets.forEach((target) => target.removeEventListener('scroll', refresh, true))
      windows.forEach((view) => view.removeEventListener('resize', refresh))
      frames.forEach((frame) => frame.removeEventListener('load', refresh))
    }
  }
}

export const BROWSER_PICKER_FRAME_DOM_SCRIPT = `const pickerFrameDom = (${BrowserPickerFrameDom.toString()});\n`
