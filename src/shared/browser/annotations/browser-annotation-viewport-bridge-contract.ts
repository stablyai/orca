import { GRAB_BUDGET, type BrowserGrabRect } from '../element-grab/browser-grab-types'
import { isValidBrowserGrabRect } from './browser-annotation-viewport-report'

export type BrowserAnnotationViewportBridgeMarker = {
  id: string
  index: number
  label?: string
  kind?: 'annotation' | 'selection'
  rectPage: BrowserGrabRect
  rectViewport: BrowserGrabRect
  isFixed: boolean
  /** The pick's capturedAt, which the grab overlay tags on the element while it is selected. */
  targetId?: string
}

export type BrowserSetAnnotationViewportBridgeArgs = {
  browserPageId: string
  enabled: boolean
  emitViewport: boolean
  markers: BrowserAnnotationViewportBridgeMarker[]
  selectionId?: string
  token: string
}

export type BrowserAnnotationViewportBridgeOptions = {
  enabled: boolean
  emitViewport: boolean
  markers: BrowserAnnotationViewportBridgeMarker[]
  selectionId?: string
  token: string
}

export const BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS = 200
export const BROWSER_ANNOTATION_VIEWPORT_BRIDGE_WORLD_ID = 1207
export const BROWSER_ANNOTATION_VIEWPORT_MESSAGE_PREFIX = '__orca_annotation_viewport__:'
// Set by the grab overlay on the element it froze on, so the isolated bridge can measure it.
export const BROWSER_GRAB_SELECTED_ATTRIBUTE = 'data-orca-grab-selected'
// Set by the grab overlay on the element a hover read (C/S) describes, so the preload can match it to its own hit.
export const BROWSER_GRAB_HOVER_ATTRIBUTE = 'data-orca-grab-hover'

export function isValidBrowserAnnotationViewportBridgeToken(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z0-9_-]{16,80}$/.test(value)
}

export function isValidBrowserAnnotationViewportBridgeMarkers(
  value: unknown
): value is BrowserAnnotationViewportBridgeMarker[] {
  return (
    Array.isArray(value) &&
    value.length <= BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS &&
    value.every((marker) => {
      if (!marker || typeof marker !== 'object') {
        return false
      }
      const candidate = marker as Record<string, unknown>
      return (
        typeof candidate.id === 'string' &&
        candidate.id.length > 0 &&
        candidate.id.length <= 140 &&
        Number.isInteger(candidate.index) &&
        (candidate.index as number) >= 0 &&
        (candidate.index as number) < BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS &&
        (candidate.label === undefined ||
          (typeof candidate.label === 'string' &&
            candidate.label.length > 0 &&
            candidate.label.length <= 16)) &&
        (candidate.kind === undefined ||
          candidate.kind === 'annotation' ||
          candidate.kind === 'selection') &&
        typeof candidate.isFixed === 'boolean' &&
        (candidate.targetId === undefined ||
          (typeof candidate.targetId === 'string' &&
            candidate.targetId.length <= GRAB_BUDGET.capturedAtMaxLength)) &&
        isValidBrowserGrabRect(candidate.rectPage) &&
        isValidBrowserGrabRect(candidate.rectViewport)
      )
    })
  )
}

export const GRAB_SELECTED_ELEMENT_LOOKUP_SCRIPT = `  const findMarked = (root, id) =>
    Array.from(root.querySelectorAll('[' + selectedAttribute + ']')).filter(
      (candidate) => candidate.getAttribute(selectedAttribute) === id
    );

  const findMarkedInDescendants = (root, id, framesOnly) => {
    const found = [];
    // Fast path: inspect reachable light-DOM iframes without scanning all DOM nodes.
    const frameDocs = [root];
    const seenDocs = new Set([root]);
    while (frameDocs.length > 0 && found.length < 2) {
      const doc = frameDocs.pop();
      if (doc !== root) {
        found.push(...findMarked(doc, id).slice(0, 2 - found.length));
        if (found.length >= 2) return found;
      }
      for (const frame of doc.querySelectorAll('iframe, frame')) {
        const child = pickerFrameDom.childDocument(frame);
        if (child && !seenDocs.has(child)) {
          seenDocs.add(child);
          frameDocs.push(child);
        }
      }
    }
    if (found.length > 0 || framesOnly) return found;
    // Fallback for targets inside open shadow roots (or iframes nested inside shadow roots).
    const pending = Array.from(seenDocs);
    const seenScopes = new Set(pending);
    while (pending.length > 0 && found.length < 2) {
      const scope = pending.pop();
      const ownerDoc = scope.nodeType === 9 ? scope : pickerFrameDom.ownerDocument(scope) || document;
      const walker = ownerDoc.createTreeWalker(scope, 1);
      for (let el = walker.nextNode(); el && found.length < 2; el = walker.nextNode()) {
        const shadow = pickerFrameDom.shadowRoot(el);
        if (shadow && !seenScopes.has(shadow)) {
          seenScopes.add(shadow);
          found.push(...findMarked(shadow, id).slice(0, 2 - found.length));
          if (found.length >= 2) break;
          pending.push(shadow);
        }
        const child = pickerFrameDom.childDocument(el);
        if (child && !seenScopes.has(child)) {
          seenScopes.add(child);
          found.push(...findMarked(child, id).slice(0, 2 - found.length));
          if (found.length >= 2) break;
          pending.push(child);
        }
      }
    }
    return found;
  };

`
