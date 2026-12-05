// Why: page-named form controls (e.g. <form name="host">) shadow DOM properties in the page's
// world, so each value is type-checked before the walk follows it.
export const COMPOSED_TREE_SCRIPT = `  function composedParent(element) {
    var slot = element.assignedSlot;
    if (slot && slot.localName === 'slot') return slot;
    var parent = element.parentNode;
    if (parent && parent.nodeType === 11) return parent.host || null;
    return parent && parent.nodeType === 1 ? parent : null;
  }

  // Cross-origin frames throw or hide their document, so they stay opaque.
  function sameOriginFrameDocument(element) {
    if (element.localName !== 'iframe' && element.localName !== 'frame') return null;
    try {
      var doc = element.contentDocument;
      return doc && doc.nodeType === 9 ? doc : null;
    } catch (e) {
      return null;
    }
  }

  // The frames from a node's document up to this one, innermost first; null unless each is connected and really hosts it.
  function frameChain(node) {
    var frames = [];
    var doc = node.ownerDocument;
    while (doc !== document) {
      var view = doc && doc.nodeType === 9 ? doc.defaultView : null;
      var frame = view ? view.frameElement : null;
      if (!frame || frame.nodeType !== 1 || !frame.isConnected || sameOriginFrameDocument(frame) !== doc) return null;
      frames.push(frame);
      doc = frame.ownerDocument;
    }
    return frames;
  }

  // Where a frame's viewport starts in its parent's viewport. getComputedStyle resolves against the element's own document.
  function frameContentOffset(frame) {
    var rect = frame.getBoundingClientRect();
    var style = getComputedStyle(frame);
    return {
      x: rect.left + (parseFloat(style.borderLeftWidth) || 0) + (parseFloat(style.paddingLeft) || 0),
      y: rect.top + (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.paddingTop) || 0)
    };
  }

  function topViewportRect(element) {
    var frames = frameChain(element);
    if (!frames) return null;
    var rect = element.getBoundingClientRect();
    var x = rect.x;
    var y = rect.y;
    for (var i = 0; i < frames.length; i++) {
      var offset = frameContentOffset(frames[i]);
      x += offset.x;
      y += offset.y;
    }
    return { x: x, y: y, width: rect.width, height: rect.height, left: x, top: y, right: x + rect.width, bottom: y + rect.height };
  }

  // Hit testing stops at shadow hosts and frames; open roots and same-origin frame documents are entered.
  // A frame's own html or body is its background unless it hosts an open shadow root with a hit inside.
  function deepElementFromPoint(x, y) {
    var el = document.elementFromPoint(x, y);
    try {
      while (el) {
        var inner = null;
        var shadow = el.shadowRoot;
        if (shadow && shadow.nodeType === 11) {
          inner = shadow.elementFromPoint(x, y);
        } else {
          var doc = sameOriginFrameDocument(el);
          if (!doc) break;
          var offset = frameContentOffset(el);
          x -= offset.x;
          y -= offset.y;
          inner = doc.elementFromPoint(x, y);
          if (inner && (inner.localName === 'html' || inner.localName === 'body')) {
            var bgShadow = inner.shadowRoot;
            var shadowHit = bgShadow && bgShadow.nodeType === 11 ? bgShadow.elementFromPoint(x, y) : null;
            if (!shadowHit || shadowHit === inner) break;
            inner = shadowHit;
          }
        }
        if (!inner || inner === el) break;
        el = inner;
      }
    } catch (e) {}
    return el;
  }

  // Ancestor same-origin frame windows above the target, for frame viewport resize listeners.
  function frameWindowsAbove(element) {
    var windows = [];
    var frames = frameChain(element) || [];
    for (var i = 0; i < frames.length; i++) {
      if (frames[i].contentWindow) windows.push(frames[i].contentWindow);
    }
    return windows;
  }

  // Scroll events don't leave a shadow root or a frame's window, so trackers listen on each one above the target.
  function scrollRootsAbove(element) {
    var roots = [];
    var frames = frameChain(element) || [];
    var node = element;
    for (var i = 0; node; i++) {
      for (; node; node = composedParent(node)) {
        var parent = node.parentNode;
        if (parent && parent.nodeType === 11 && parent.host) roots.push(parent);
      }
      if (i < frames.length) {
        if (frames[i].contentWindow) roots.push(frames[i].contentWindow);
        node = frames[i];
      }
    }
    return roots;
  }
`
