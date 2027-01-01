// Why: the overlay untags a pick once it is saved, so badges keep the element itself to follow it
// through iframe and container scrolls. Expects the bridge script's locals in scope.
export const BROWSER_ANNOTATION_MARKER_TARGETS_SCRIPT = `  const markerTargets =
    globalThis.__orcaBrowserAnnotationTargets ||
    (globalThis.__orcaBrowserAnnotationTargets = new Map());
  const liveTargetIds = new Set(markers.map((marker) => marker.targetId));
  if (selectionId) liveTargetIds.add(selectionId);
  markerTargets.forEach((_, id) => {
    if (!liveTargetIds.has(id)) markerTargets.delete(id);
  });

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

  // One listener per window, frame and shadow root and one ResizeObserver for every badge,
  // counted so a target is released when its last element stops being watched.
  const createTargetWatch = (refresh) => {
    const boxObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(refresh) : null;
    const boxCounts = new Map();
    const listenerCounts = new Map();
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
    return {
      entries,
      sync: (elements) => {
        entries.forEach((entry, element) => {
          if (elements.has(element)) return;
          apply(entry, -1);
          entries.delete(element);
        });
        const styles = new Map();
        elements.forEach((element) => {
          if (entries.has(element)) return;
          const { frames, boxes, listeners } = pickerFrameDom.watchTargets(element, document);
          const clips = clipAncestors(element, frames, styles);
          // Read while attached: a container removed along with the element no longer measures.
          const innerScroll = frames.length > 0 || clips.some(isScrollable);
          const entry = { boxes, listeners, clips, innerScroll };
          entries.set(element, entry);
          apply(entry, 1);
        });
      },
      stop: () => {
        entries.forEach((entry) => apply(entry, -1));
        entries.clear();
        boxObserver?.disconnect();
      }
    };
  };

  // Each new multi-select pick is searched once; shadow roots are skipped so a pick never walks the DOM.
  const watchMarkerTargets = (state) => {
    const watched = new Set();
    state.markers.forEach((marker) => {
      const id = marker.targetId;
      if (!id) return;
      if (marker.kind === 'selection' && !markerTargets.has(id)) {
        let found = findMarked(document, id);
        if (found.length === 0) found = findMarkedInDescendants(document, id, true);
        markerTargets.set(id, found.length === 1 ? found[0] : null);
      }
      const element = markerTargets.get(id);
      if (element) watched.add(element);
    });
    state.targetWatch.sync(watched);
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
  // a frame or scroll container, so such a target is stored as false and stays hidden.
  const readMarkerTarget = (state, marker, pass) => {
    const target = marker.targetId ? markerTargets.get(marker.targetId) : null;
    if (target === false) return null;
    if (!target) return undefined;
    const rect = pickerFrameDom.rect(target, document, 'visible', pass.boundsCache);
    const entry = state.targetWatch.entries.get(target);
    const clipped = rect && entry ? clipRect(rect, entry.clips, pass) : rect;
    if (clipped) return clipped.width > 0 || clipped.height > 0 ? clipped : null;
    if (
      rect ||
      (pickerFrameDom.isConnected(target) &&
        pickerFrameDom.framesTo(pickerFrameDom.ownerDocument(target), document))
    ) {
      return null;
    }
    // Release a removed element (or a navigated frame's document) instead of pinning it.
    const hides = Boolean(entry && (entry.innerScroll || entry.clips.some(isScrollable)));
    markerTargets.set(marker.targetId, hides ? false : null);
    pass.released = true;
    return hides ? null : undefined;
  };

  // Measure every live target before writing styles so a pass forces at most one layout.
  const readMarkerTargets = (state) => {
    const pass = { boundsCache: new Map(), clipBoxes: new Map(), released: false };
    const rects = state.markers.map((marker) => readMarkerTarget(state, marker, pass));
    if (pass.released) watchMarkerTargets(state);
    return rects;
  };

`
