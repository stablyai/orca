// Why: the overlay untags a pick once it is saved, so badges keep the element itself to follow it
// through iframe and container scrolls. Expects the bridge script's locals in scope.
export const BROWSER_ANNOTATION_MARKER_TARGETS_SCRIPT = `  const markerTargets =
    globalThis.__orcaBrowserAnnotationTargets ||
    (globalThis.__orcaBrowserAnnotationTargets = new Map());
  const markerAnchors =
    globalThis.__orcaBrowserAnnotationAnchors ||
    (globalThis.__orcaBrowserAnnotationAnchors = new Map());
  const liveTargetIds = new Set(markers.map((marker) => marker.targetId));
  if (selectionId) liveTargetIds.add(selectionId);
  [markerTargets, markerAnchors].forEach((map) =>
    map.forEach((_, id) => {
      if (!liveTargetIds.has(id)) map.delete(id);
    })
  );

  const anchorAttrs = [
    'id', 'data-record-id', 'data-block-id', 'data-node-id', 'data-id',
    'data-row-id', 'data-item-id', 'data-row-key', 'data-key', 'data-line', 'data-testid'
  ];
  const watchAttrs = ['style', 'class', ...anchorAttrs];
  const rebindMs = 150;
  const maxAnchorScan = 300;
  const weak = (node) => (node && typeof WeakRef === 'function' ? new WeakRef(node) : null);
  const sameSet = (a, b) => a.size === b.size && [...a].every((item) => b.has(item));
  const cssEscape = (value) =>
    typeof CSS !== 'undefined' && CSS.escape
      ? CSS.escape(value)
      : value.replace(/["\\\\]/g, '\\\\$&');
  const anchorText = (element) => {
    try {
      return String(element.textContent || '')
        .trimStart().slice(0, 512).replace(/\\s+/g, ' ').trim().slice(0, 120);
    } catch { return ''; }
  };
  const queryAll = (root, selector) => {
    try { return root.querySelectorAll(selector); } catch { return null; }
  };
  const uniqueMatch = (root, selector) => {
    const matches = queryAll(root, selector);
    return matches && matches.length === 1 ? matches[0] : null;
  };
  const liveAnchorRoot = (anchor) => {
    const root = anchor?.rootRef?.deref();
    if (!root || !pickerFrameDom.isConnected(root)) return null;
    const owner = pickerFrameDom.isDocument(root) ? root : pickerFrameDom.ownerDocument(root);
    return pickerFrameDom.framesTo(owner, document) ? root : null;
  };
  // Refuse to keep or rebind an element whose recorded block identity changed in place (reused row).
  const matchesAnchorBlock = (element, anchor) => {
    if (!anchor?.selector) return true;
    try {
      return Boolean(anchor.direct ? element.matches(anchor.selector) : element.closest(anchor.selector));
    } catch { return false; }
  };
  const uniqueAttrSelector = (root, element) => {
    for (const attr of anchorAttrs) {
      const value = element.getAttribute?.(attr);
      if (!value || value.length > 160) continue;
      const selector = '[' + attr + '="' + cssEscape(value) + '"]';
      if (uniqueMatch(root, selector) === element) return selector;
    }
    return null;
  };
  const findExactMatch = (container, anchor, allowContainer) => {
    const candidates = anchor.text ? queryAll(container, anchor.tagSelector) : null;
    if (!candidates || candidates.length > maxAnchorScan) return null;
    let match = null;
    for (const candidate of candidates) {
      if (anchorText(candidate) !== anchor.text) continue;
      // Same-tag wrapper chains share text; take the innermost, reject disjoint duplicates.
      if (match && !match.contains(candidate)) return null;
      match = candidate;
    }
    return match || (allowContainer && anchorText(container) === anchor.text ? container : null);
  };
  const textUniqueIn = (container, element, probe) => {
    const found = findExactMatch(container, probe, false);
    return Boolean(found && (found === element || element.contains(found)));
  };

  // Capture a lightweight identity once when first tracked so reused rows never steal a badge
  // and detached targets inside scroll containers can rebind without retaining detached DOM nodes.
  const captureMarkerAnchor = (id, element) => {
    if (!id || markerAnchors.has(id) || !pickerFrameDom.isConnected(element)) return;
    const root = typeof element.getRootNode === 'function' ? element.getRootNode() : null;
    const queryRoot =
      pickerFrameDom.isDocument(root) || pickerFrameDom.isShadowRoot(root) ? root : null;
    const tag = (element.localName || element.tagName || '').toLowerCase();
    const probe = { tagSelector: tag ? cssEscape(tag) : '*', text: anchorText(element) };
    const doc = pickerFrameDom.ownerDocument(element);
    let selector = null;
    let direct = false;
    for (let node = queryRoot ? element : null, depth = 0; node && depth < (probe.text ? 12 : 1); depth += 1) {
      if (node !== element && (node === doc?.body || node === doc?.documentElement)) break;
      const candidate = uniqueAttrSelector(queryRoot, node);
      if (candidate) {
        direct = node === element;
        if (direct || textUniqueIn(node, element, probe)) selector = candidate;
        break;
      }
      node = pickerFrameDom.parentElement(node);
    }
    const rawParent = direct ? null : pickerFrameDom.parentElement(element);
    const parent = rawParent && probe.text && textUniqueIn(rawParent, element, probe) ? rawParent : null;
    markerAnchors.set(
      id,
      direct || selector || parent
        ? { ...probe, selector, direct, rootRef: weak(queryRoot), parentRef: weak(parent) }
        : null
    );
  };

  const tryRebindMarkerTarget = (id) => {
    const anchor = markerAnchors.get(id);
    if (!anchor) return null;
    const liveParent = anchor.parentRef?.deref();
    let match =
      liveParent && pickerFrameDom.isConnected(liveParent) && matchesAnchorBlock(liveParent, anchor)
        ? findExactMatch(liveParent, anchor, true)
        : null;
    const matchedParent = Boolean(match && match === liveParent);
    if (!match && anchor.selector) {
      const root = liveAnchorRoot(anchor);
      const container = root && uniqueMatch(root, anchor.selector);
      if (container) match = anchor.direct ? container : findExactMatch(container, anchor, false);
    }
    if (!match || !matchesAnchorBlock(match, anchor) || !pickerFrameDom.framesTo(pickerFrameDom.ownerDocument(match), document)) {
      return null;
    }
    markerTargets.set(id, match);
    if (!anchor.direct && !matchedParent) anchor.parentRef = weak(pickerFrameDom.parentElement(match));
    return match;
  };

  const establishesContainingBlock = (style) =>
    [style.transform, style.perspective, style.filter].some((value) => value && value !== 'none') ||
    /paint|layout|strict|content/.test(style.contain || '');

  // Styles are cached for one sync so elements sharing ancestors read each ancestor once.
  const readClipStyle = (styles, view, node) => {
    let style = styles.get(node);
    if (!style) {
      const computed = view.getComputedStyle(node);
      style = {
        position: computed.position,
        boxless: computed.display === 'contents',
        // The top layer paints above every ancestor, so no ancestor overflow clips it.
        topLayer: Element.prototype.matches.call(node, ':modal, :popover-open, :fullscreen'),
        containsFixed: establishesContainingBlock(computed),
        x: Boolean(computed.overflowX) && computed.overflowX !== 'visible',
        y: Boolean(computed.overflowY) && computed.overflowY !== 'visible',
        scrollsX: /auto|scroll/.test(computed.overflowX),
        scrollsY: /auto|scroll/.test(computed.overflowY)
      };
      styles.set(node, style);
    }
    return style;
  };

  // Overflow ancestors on the containing-block chain of the element and of each frame holding it;
  // the root and body clip through the viewport, which positionMarkers already checks.
  const clipAncestors = (element, frames, styles) => {
    const clips = [];
    pickerFrameDom.eachSafe([element, ...frames], (start) => {
      const doc = pickerFrameDom.ownerDocument(start);
      const view = doc && doc.defaultView;
      if (!view) return;
      const startStyle = readClipStyle(styles, view, start);
      if (startStyle.topLayer) return;
      let position = startStyle.position;
      for (let node = pickerFrameDom.parent(start); node; node = pickerFrameDom.parent(node)) {
        if (node === doc.body || node === doc.documentElement) return;
        const style = readClipStyle(styles, view, node);
        // display: contents has no box, so it neither clips nor contains.
        const skipped =
          style.boxless ||
          (position === 'fixed' && !style.containsFixed) ||
          (position === 'absolute' && !style.containsFixed && style.position === 'static');
        if (!skipped) {
          if (style.x || style.y) clips.push({ element: node, ...style });
          position = style.position;
        }
        if (style.topLayer) return;
      }
    });
    return clips;
  };

  // overflow-x: hidden alone computes overflow-y to auto, so the content must overflow too.
  const isScrollable = ({ element, scrollsX, scrollsY }) =>
    (scrollsY && element.scrollHeight > element.clientHeight) ||
    (scrollsX && element.scrollWidth > element.clientWidth);

  const isOverlayMutationOnly = (records) =>
    records.every(
      (r) =>
        r.type === 'childList' &&
        [...r.addedNodes, ...r.removedNodes].every((n) => n.nodeType === 1 && n.hasAttribute?.(hostAttribute))
    );

  // One listener per window, frame and shadow root and one ResizeObserver for every badge,
  // counted so a target is released when its last element stops being watched.
  const createTargetWatch = (refresh) => {
    const boxObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null;
    const onMutation = (records) => {
      if (!isOverlayMutationOnly(records)) refresh();
    };
    const liveObserver = typeof MutationObserver === 'function' ? new MutationObserver(onMutation) : null;
    const rebindObserver = typeof MutationObserver === 'function' ? new MutationObserver(onMutation) : null;
    const boxCounts = new Map();
    const listenerCounts = new Map();
    let watchedRebindScopes = new Set();
    let rebindTimer = 0;
    let lastRebindAt = -rebindMs;
    const countsFor = (type, capture) => {
      const key = type + (capture ? ':capture' : '');
      if (!listenerCounts.has(key)) listenerCounts.set(key, new Map());
      return listenerCounts.get(key);
    };
    const retain = (counts, target, delta, attach, detach) => {
      const count = (counts.get(target) || 0) + delta;
      if (count > 0) counts.set(target, count);
      else counts.delete(target);
      if (delta > 0 && count === 1) attach();
      if (count === 0) detach();
    };
    const entries = new Map();
    const apply = (entry, delta) => {
      pickerFrameDom.eachSafe(entry.boxes, (box) =>
        retain(
          boxCounts,
          box,
          delta,
          () => boxObserver?.observe(box, { box: 'border-box' }),
          () => boxObserver?.unobserve(box)
        )
      );
      pickerFrameDom.eachSafe(entry.listeners, ([target, type, capture]) =>
        retain(
          countsFor(type, capture),
          target,
          delta,
          () => target.addEventListener(type, refresh, capture),
          () => target.removeEventListener(type, refresh, capture)
        )
      );
    };
    const syncLiveObserver = () => {
      if (!liveObserver) return;
      liveObserver.disconnect();
      const observed = new Set();
      entries.forEach((entry, element) => {
        if (!entry.live) return;
        const doc = pickerFrameDom.ownerDocument(element);
        for (let node = element; node && !observed.has(node); node = pickerFrameDom.parent(node)) {
          if (node !== element && (node === doc?.body || node === doc?.documentElement)) break;
          observed.add(node);
          try {
            liveObserver.observe(node, {
              attributes: true,
              attributeFilter: watchAttrs,
              childList: node !== doc?.body && node !== doc?.documentElement
            });
          } catch {}
        }
      });
    };
    return {
      entries,
      rebindReady: () => {
        const now = performance.now();
        const wait = rebindMs - (now - lastRebindAt);
        if (wait <= 0) {
          lastRebindAt = now;
          return true;
        }
        if (!rebindTimer) {
          rebindTimer = setTimeout(() => {
            rebindTimer = 0;
            refresh();
          }, wait + 4);
        }
        return false;
      },
      sync: (elements, rebindScopes = new Set()) => {
        let changed = false;
        entries.forEach((entry, element) => {
          if (elements.has(element)) return;
          apply(entry, -1);
          entries.delete(element);
          changed = true;
        });
        const styles = new Map();
        elements.forEach((element) => {
          if (entries.has(element)) return;
          const isShadow = pickerFrameDom.isShadowRoot(element);
          const isDocRoot = element === pickerFrameDom.ownerDocument(element)?.documentElement;
          const { frames, boxes, listeners } = pickerFrameDom.watchTargets(
            isShadow ? element.host : element,
            document
          );
          if (isShadow) listeners.push([element, 'scroll', true]);
          // Re-measure when a sliding or animated row settles without a new scroll event.
          const scrollTargets = listeners.filter(([, type]) => type === 'scroll').map(([t]) => t);
          scrollTargets.forEach((t) =>
            listeners.push(
              [t, 'transitionend', true],
              [t, 'transitioncancel', true],
              [t, 'animationend', true],
              [t, 'animationcancel', true]
            )
          );
          const clips = isShadow || isDocRoot ? [] : clipAncestors(element, frames, styles);
          // Read while attached: a container removed along with the element no longer measures.
          const innerScroll = frames.length > 0 || clips.some(isScrollable);
          const entry = { boxes, listeners, clips, innerScroll, live: !isShadow && !isDocRoot };
          entries.set(element, entry);
          apply(entry, 1);
          changed = true;
        });
        if (changed) syncLiveObserver();
        if (rebindObserver && !sameSet(watchedRebindScopes, rebindScopes)) {
          rebindObserver.disconnect();
          watchedRebindScopes = new Set(rebindScopes);
          rebindScopes.forEach((scope) => {
            try {
              rebindObserver.observe(scope, { childList: true, subtree: true, attributes: true, attributeFilter: anchorAttrs });
            } catch {}
          });
        }
      },
      stop: () => {
        clearTimeout(rebindTimer);
        rebindTimer = 0;
        liveObserver?.disconnect();
        rebindObserver?.disconnect();
        watchedRebindScopes.clear();
        entries.forEach((entry) => apply(entry, -1));
        entries.clear();
        boxObserver?.disconnect();
      }
    };
  };

  // Each new multi-select pick is searched once; shadow roots are skipped so a pick never walks the DOM.
  const watchMarkerTargets = (state) => {
    const watched = new Set();
    const rebindScopes = new Set();
    state.markers.forEach((marker) => {
      const id = marker.targetId;
      if (!id) return;
      if (marker.kind === 'selection' && !markerTargets.has(id)) {
        let found = findMarked(document, id);
        if (found.length === 0) found = findMarkedInDescendants(document, id, true);
        markerTargets.set(id, found.length === 1 ? found[0] : null);
      }
      const element = markerTargets.get(id);
      if (element) {
        captureMarkerAnchor(id, element);
        watched.add(element);
      } else if (element === false) {
        const root = liveAnchorRoot(markerAnchors.get(id));
        if (root) {
          // Keep iframe/shadow scroll listeners alive while all targets in that scope are detached.
          if (root !== document) {
            const keep = pickerFrameDom.isDocument(root) ? root.documentElement : root;
            if (keep) watched.add(keep);
          }
          // Watch the owning root for late mounts, cleared filters, container replacements, or recycled ids.
          const scope = pickerFrameDom.isDocument(root) ? root.body || root.documentElement : root;
          if (scope) rebindScopes.add(scope);
        }
      }
    });
    state.targetWatch.sync(watched, rebindScopes);
  };

  const clipRect = (rect, clips, pass) => {
    let { left, top, right, bottom } = rect;
    clips.forEach((clip) => {
      if (!pass.clipBoxes.has(clip.element)) {
        pass.clipBoxes.set(
          clip.element,
          pickerFrameDom.rect(clip.element, document, 'edge', pass.boundsCache)
        );
      }
      const box = pass.clipBoxes.get(clip.element);
      if (!box) return;
      if (clip.x) {
        left = Math.max(left, box.left);
        right = Math.min(right, box.right);
      }
      if (clip.y) {
        top = Math.max(top, box.top);
        bottom = Math.min(bottom, box.bottom);
      }
    });
    return right < left || bottom < top ? null : new DOMRect(left, top, right - left, bottom - top);
  };

  // Null hides the badge (scrolled out of its frame or container, or no box); undefined means the
  // element is gone, so the badge falls back to its captured position. That position is stale inside
  // a frame or scroll container, so such a target is stored as false and stays hidden until rebound.
  const readMarkerTarget = (state, marker, pass) => {
    const id = marker.targetId;
    const target = id ? markerTargets.get(id) : null;
    if (target === false) {
      const anchor = markerAnchors.get(id);
      if (anchor) {
        if (pass.rebind === undefined) pass.rebind = state.targetWatch.rebindReady();
        if (pass.rebind) {
          if (tryRebindMarkerTarget(id)) {
            pass.released = true;
            pass.rebound = true;
          } else if (!liveAnchorRoot(anchor)) {
            markerAnchors.set(id, null);
            pass.released = true;
          }
        }
      }
      return null;
    }
    if (!target) return undefined;
    const anchor = markerAnchors.get(id);
    const entry = state.targetWatch.entries.get(target);
    const recycled = pickerFrameDom.isConnected(target) && !matchesAnchorBlock(target, anchor);
    if (!recycled) {
      const rect = pickerFrameDom.rect(target, document, 'visible', pass.boundsCache);
      const clipped = rect && entry ? clipRect(rect, entry.clips, pass) : rect;
      if (clipped) return clipped.width > 0 || clipped.height > 0 ? clipped : null;
      if (
        rect ||
        (pickerFrameDom.isConnected(target) &&
          pickerFrameDom.framesTo(pickerFrameDom.ownerDocument(target), document))
      ) {
        return null;
      }
    }
    // Release a removed, recycled, or navigated element instead of pinning it at a stale rect.
    const hides = recycled || Boolean(entry && (entry.innerScroll || entry.clips.some(isScrollable)));
    markerTargets.set(id, hides ? false : null);
    pass.released = true;
    if (hides && tryRebindMarkerTarget(id)) pass.rebound = true;
    return hides ? null : undefined;
  };

  // Measure every live target before writing styles so a pass forces at most one layout.
  const readMarkerTargets = (state) => {
    const pass = { boundsCache: new Map(), clipBoxes: new Map(), released: false, rebound: false };
    let rects = state.markers.map((marker) => readMarkerTarget(state, marker, pass));
    if (pass.released) {
      watchMarkerTargets(state);
      if (pass.rebound) {
        pass.rebind = false;
        // Re-measure with fresh targetWatch clip entries so remounted blocks clip on the same frame.
        rects = state.markers.map((marker) => readMarkerTarget(state, marker, pass));
      }
    }
    return rects;
  };

`
