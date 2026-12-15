import type { BrowserGrabRect } from '../element-grab/browser-grab-types'
import { isValidBrowserGrabRect } from './browser-annotation-viewport-report'

export type BrowserAnnotationViewportBridgeMarker = {
  id: string
  targetId?: string
  index: number
  label?: string
  kind?: 'annotation' | 'selection'
  rectPage: BrowserGrabRect
  rectViewport: BrowserGrabRect
  isFixed: boolean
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
      const candidate: Record<string, unknown> = marker
      return (
        typeof candidate.id === 'string' &&
        candidate.id.length > 0 &&
        candidate.id.length <= 140 &&
        (candidate.targetId === undefined ||
          (typeof candidate.targetId === 'string' &&
            candidate.targetId.length > 0 &&
            candidate.targetId.length <= 140)) &&
        typeof candidate.index === 'number' &&
        Number.isInteger(candidate.index) &&
        candidate.index >= 0 &&
        candidate.index < BROWSER_ANNOTATION_VIEWPORT_BRIDGE_MAX_MARKERS &&
        (candidate.label === undefined ||
          (typeof candidate.label === 'string' &&
            candidate.label.length > 0 &&
            candidate.label.length <= 16)) &&
        (candidate.kind === undefined ||
          candidate.kind === 'annotation' ||
          candidate.kind === 'selection') &&
        typeof candidate.isFixed === 'boolean' &&
        isValidBrowserGrabRect(candidate.rectPage) &&
        isValidBrowserGrabRect(candidate.rectViewport)
      )
    })
  )
}

export const GRAB_SELECTED_ELEMENT_LOOKUP_SCRIPT = `  const findMarked = (root, wantedId = selectionId) =>
    Array.from(root.querySelectorAll('[' + selectedAttribute + ']')).filter(
      (candidate) => candidate.getAttribute(selectedAttribute) === wantedId
    );

  const findMarkedInDescendants = (root, wantedId = selectionId) => {
    const found = [];
    // Fast path: inspect reachable light-DOM iframes without scanning all DOM nodes.
    const frameDocs = [root];
    const seenDocs = new Set([root]);
    while (frameDocs.length > 0 && found.length < 2) {
      const doc = frameDocs.pop();
      if (doc !== root) {
        found.push(...findMarked(doc, wantedId).slice(0, 2 - found.length));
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
    if (found.length > 0) return found;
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
          found.push(...findMarked(shadow, wantedId).slice(0, 2 - found.length));
          if (found.length >= 2) break;
          pending.push(shadow);
        }
        const child = pickerFrameDom.childDocument(el);
        if (child && !seenScopes.has(child)) {
          seenScopes.add(child);
          found.push(...findMarked(child, wantedId).slice(0, 2 - found.length));
          if (found.length >= 2) break;
          pending.push(child);
        }
      }
    }
    return found;
  };

`

// Picks outlive the overlay when a tab is inactive. Keep only bounded, document-local references.
export const GRAB_ANNOTATION_TARGET_TRACKING_SCRIPT = `  const capturedKey = '__orcaBrowserAnnotationTargets';
  const maxCapturedTargets = 200;

  const readCapturedTarget = (id) => {
    const captured = globalThis[capturedKey];
    const entry = captured?.get(id);
    if (!entry) return null;
    const el = typeof WeakRef === 'function' && entry instanceof WeakRef ? entry.deref() : entry;
    if (el && pickerFrameDom.isConnected(el)) return el;
    captured.delete(id);
    return null;
  };

  const rememberCapturedTarget = (id, element) => {
    const captured = globalThis[capturedKey] ??= new Map();
    if (readCapturedTarget(id) === element) return;
    captured.delete(id);
    captured.set(id, typeof WeakRef === 'function' ? new WeakRef(element) : element);
    if (captured.size > maxCapturedTargets) captured.delete(captured.keys().next().value);
  };

  const resolveMarkerTarget = (state, targetId) => {
    const captured = readCapturedTarget(targetId);
    if (captured || state.searchedMarkerTargets.has(targetId)) return captured;
    state.searchedMarkerTargets.add(targetId);
    let found = findMarked(document, targetId);
    if (!found.length) found = findMarkedInDescendants(document, targetId);
    if (found.length !== 1) return null;
    rememberCapturedTarget(targetId, found[0]);
    return found[0];
  };

  const clearMarkerWatchers = (state) => {
    for (const stop of state.stopWatchingMarkers.values()) stop();
    state.stopWatchingMarkers.clear();
    state.markerTargets.clear();
    state.searchedMarkerTargets.clear();
  };

  const syncMarkerTargets = (state) => {
    state.markerTargets.clear();
    const activeIds = new Set();
    const liveTargets = new Set();
    for (const marker of state.markers) {
      if (!marker.targetId) continue;
      activeIds.add(marker.targetId);
      const el = resolveMarkerTarget(state, marker.targetId);
      if (!el) continue;
      state.markerTargets.set(marker.id, el);
      liveTargets.add(el);
      if (!state.stopWatchingMarkers.has(el)) {
        state.stopWatchingMarkers.set(el, pickerFrameDom.observe(el, document, () => state.requestUpdate()));
      }
    }
    for (const [el, stop] of state.stopWatchingMarkers) {
      if (liveTargets.has(el)) continue;
      stop();
      state.stopWatchingMarkers.delete(el);
    }
    for (const id of state.searchedMarkerTargets) {
      if (!activeIds.has(id)) state.searchedMarkerTargets.delete(id);
    }
  };
`
