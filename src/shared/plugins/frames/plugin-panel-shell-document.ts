/**
 * Part of the frame shell's IIFE (plugin-panel-shell.ts): an editor's `orca.document`, including
 * `session()`, the document sync every editor otherwise rebuilds. Uses the shell's `call`, `on`,
 * `latest`, `waiting`, `starting` and `helloSeen`.
 *
 * The baseline (`base`, `baseVersion`, `baseContent`) moves only when Orca accepts an edit or sends
 * a document while nothing is unaccepted, so a refused edit leaves a draft that is still dirty
 * (except a conflict without merge, where the outside document replaces it).
 */
export const PLUGIN_FRAME_DOCUMENT_SCRIPT = `
  function start() {
    if (helloSeen && latest) starting.splice(0).forEach(function (resolve) { resolve(latest) })
  }
  // Resolves with the latest document once hello brought theme and locale.
  function whenStarted() {
    return helloSeen && latest ? Promise.resolve(latest) : new Promise(function (resolve) { starting.push(resolve) })
  }
  function applyEdit(edit) {
    var base = edit && edit.baseVersion
    var content = edit && edit.content ? Object.assign({}, edit.content) : null
    // Copied: the caller may reuse its buffer, and get() must keep what Orca accepted.
    if (content && content.bytes instanceof ArrayBuffer) content.bytes = content.bytes.slice(0)
    return call(C.editor.applyEdit, edit).then(function (result) {
      // Accepted edits keep their version, so get() takes the content without a new version.
      if (latest && content && latest.version === base) {
        latest = Object.freeze(Object.assign({}, latest, { content: Object.freeze(content) }))
      }
      return result
    })
  }
  // Once: the editor asked for its document, so plugin shot knows it is wired.
  var documentSubscribed = false
  function markDocumentSubscribed() {
    if (!documentSubscribed) { documentSubscribed = true; post({ kind: 'evt', event: E.editorSubscribed }) }
  }
  var selectionTimer = null
  var queuedSelection = undefined
  var lastSelection = null
  function sameSelection(a, b) {
    return a === b || Boolean(a && b && a.id === b.id && a.label === b.label && a.details === b.details)
  }
  function resetSelection() {
    if (selectionTimer !== null) { clearTimeout(selectionTimer); selectionTimer = null }
    queuedSelection = undefined; lastSelection = null
  }
  function truncateUtf8(text, maxBytes) {
    var out = ''
    var bytes = 0
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i)
      var step = 1
      var charBytes = 1
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        var next = text.charCodeAt(i + 1)
        if (next >= 0xdc00 && next <= 0xdfff) { step = 2; charBytes = 4 } else { charBytes = 3 }
      } else if (code >= 0x800) {
        charBytes = 3
      } else if (code >= 0x80) {
        charBytes = 2
      }
      if (bytes + charBytes > maxBytes) break
      bytes += charBytes
      out += step === 2 ? text.slice(i, i + 2) : text.charAt(i)
      if (step === 2) i++
    }
    return out
  }
  function normalizeSelection(selection) {
    if (selection === null) return null
    if (!selection || typeof selection !== 'object') return undefined
    if (typeof selection.id !== 'string' || typeof selection.label !== 'string') return undefined
    var id = selection.id.trim().slice(0, 128)
    var label = selection.label.trim().slice(0, 120)
    if (!id || !label) return undefined
    if (selection.details !== undefined) {
      if (typeof selection.details !== 'string') return undefined
      var details = truncateUtf8(selection.details.trim().slice(0, 2000), 2048).trim()
      return details ? { id: id, label: label, details: details } : { id: id, label: label }
    }
    return { id: id, label: label }
  }
  function emitSelection(next) {
    lastSelection = next
    post({ kind: 'evt', event: E.editorSelectionChanged, payload: next })
  }
  function scheduleSelectionFlush() {
    selectionTimer = setTimeout(function () {
      selectionTimer = null
      if (queuedSelection === undefined) return
      var pendingSelection = queuedSelection
      queuedSelection = undefined
      if (sameSelection(pendingSelection, lastSelection)) return
      emitSelection(pendingSelection)
      scheduleSelectionFlush()
    }, 50)
  }
  function setSelection(selection) {
    var next = normalizeSelection(selection)
    if (next === undefined) return
    if (selectionTimer !== null) {
      queuedSelection = sameSelection(next, lastSelection) ? undefined : next
      return
    }
    if (sameSelection(next, lastSelection)) return
    emitSelection(next)
    scheduleSelectionFlush()
  }
  if (C.surface === 'editor') {
    on(E.editorSelectionCleared, resetSelection)
    orca.document = Object.freeze({
      get: function () {
        markDocumentSubscribed()
        return latest ? Promise.resolve(latest) : new Promise(function (resolve) { waiting.push(resolve) })
      },
      // Why replay: editors often subscribe after their bundle loads, when the first document is in.
      onDidChange: function (fn) {
        markDocumentSubscribed()
        var subscription = on(E.editorDocument, fn)
        var current = latest
        var live = true
        if (current) Promise.resolve().then(function () { if (live && latest === current) fn(current) })
        return Object.freeze({ dispose: function () { live = false; subscription.dispose() } })
      },
      applyEdit: applyEdit,
      session: documentSession,
      setSelection: setSelection
    })
  }
  function sameContent(a, b) {
    if (!a || !b || a.kind !== b.kind) return false
    if (a.kind === 'text') return a.text === b.text
    if (!(a.bytes instanceof ArrayBuffer) || !(b.bytes instanceof ArrayBuffer)) return false
    if (a.bytes.byteLength !== b.bytes.byteLength) return false
    var x = new Uint8Array(a.bytes), y = new Uint8Array(b.bytes)
    for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false
    return true
  }
  function decodeText(content) {
    if (content.kind !== 'text') throw new TypeError('a bytes document needs session decode and encode')
    return content.text
  }
  function encodeText(value) { return { kind: 'text', text: String(value) } }
  function documentSession(options) {
    var o = options || {}
    var decode = typeof o.decode === 'function' ? o.decode : decodeText
    var encode = typeof o.encode === 'function' ? o.encode : encodeText
    var merge = typeof o.merge === 'function' ? o.merge : null
    // Why 250: the host takes 60 edits per 10 s, and typing must stay under that.
    var debounceMs = typeof o.debounceMs === 'number' && o.debounceMs >= 0 ? o.debounceMs : 250
    markDocumentSubscribed()
    return whenStarted().then(function (first) {
      var doc = first
      var base = decode(first.content)
      var baseContent = first.content
      var baseVersion = first.version
      var value = base
      var dirty = false
      // Bumped by change() only, so a reused object or buffer still counts as a new change.
      var generation = 0
      var sentGeneration = 0
      // Bumped when a conflict drops the draft for the outside document; a waiting flush rejects.
      var discards = 0
      var inFlight = null
      var timer = null
      var disposed = false
      var replaced = new Set()
      function emitReplace(next) {
        Array.from(replaced).forEach(function (fn) {
          try { fn(next) } catch (e) { console.error(e) }
        })
      }
      function clearTimer() { if (timer !== null) { clearTimeout(timer); timer = null } }
      function rebase(next) {
        doc = next
        base = decode(next.content)
        baseContent = next.content
        baseVersion = next.version
        return base
      }
      function refused(error) {
        if (disposed || !error || error.code !== 'conflict' || doc.version === baseVersion) throw error
        var previous = base
        var mine = value
        var outside = rebase(doc)
        // Without merge the outside document wins: an agent's write must never be lost silently.
        if (!merge) {
          value = outside
          dirty = false
          discards += 1
          emitReplace(outside)
          throw error
        }
        value = merge(previous, outside, mine)
        emitReplace(value)
        return send()
      }
      function snapshot(content) {
        return content && content.bytes instanceof ArrayBuffer
          ? { kind: content.kind, bytes: content.bytes.slice(0) }
          : content
      }
      // One edit in flight at a time: every send waits for the last to settle.
      function send() {
        clearTimer()
        if (disposed) return Promise.resolve()
        var sent = value
        var content
        try { content = snapshot(encode(sent)) } catch (e) { return Promise.reject(e) }
        sentGeneration = generation
        var mine = sentGeneration
        var attempt = applyEdit({ baseVersion: baseVersion, content: content }).then(function () {
          // Decoded from the sent snapshot, so a reused value buffer cannot change merge's base.
          base = decode(content)
          baseContent = content
          if (generation === mine) dirty = false
        }, refused)
        inFlight = attempt
        attempt.then(settled, settled)
        function settled() {
          if (inFlight === attempt) inFlight = null
          if (!disposed && dirty && generation !== sentGeneration && timer === null && inFlight === null) {
            send().catch(function () {})
          }
        }
        return attempt
      }
      // Settles once every change so far is accepted, or refused with nothing newer to send.
      function flush() {
        clearTimer()
        if (disposed) return Promise.resolve()
        var current = inFlight || (dirty && !doc.readOnly ? send() : null)
        if (!current) return Promise.resolve()
        var waited = sentGeneration
        var discarded = discards
        // Keeps draining: a change made while this edit was in flight must commit too.
        return current.then(function () {
          return generation !== waited ? flush() : undefined
        }, function (error) {
          if (!disposed && generation !== waited && discards === discarded) return flush()
          throw error
        })
      }
      var documents = on(E.editorDocument, function (next) {
        if (disposed || next.version === doc.version) return
        // A disk change under the tab's unsaved edits: merge it with them and send the result.
        // Nothing moves unless the merge succeeds, so a later edit never acknowledges a failed one.
        if (next.ancestor && merge) {
          var merged
          try {
            merged = merge(decode(next.ancestor), decode(next.content), value)
          } catch (error) {
            console.error(error)
            return
          }
          rebase(next)
          value = merged
          dirty = true
          generation += 1
          emitReplace(value)
          if (!inFlight) send().catch(function () {})
          return
        }
        doc = next
        // Unaccepted work waits for its edit's conflict, where merge runs.
        if (dirty || inFlight) return
        if (sameContent(next.content, baseContent)) { baseVersion = next.version; return }
        value = rebase(next)
        emitReplace(value)
      })
      // Orca drains its held edits during a save, so waiting here fits its deadline.
      var flushes = on(C.editor.flush, function () {
        return disposed || doc.readOnly ? undefined : flush()
      })
      // Orca then hands this session disk changes made under unsaved edits, instead of a banner.
      if (merge) post({ kind: 'evt', event: E.editorMerges, payload: {} })
      return Object.freeze({
        get value() { return value },
        get readOnly() { return doc.readOnly },
        change: function (next) {
          if (disposed || doc.readOnly) return
          value = next
          generation += 1
          dirty = true
          clearTimer()
          timer = setTimeout(function () {
            timer = null
            if (!inFlight) send().catch(function () {})
          }, debounceMs)
        },
        flush: function () { return flush().then(function () {}) },
        onReplace: function (fn) {
          if (typeof fn !== 'function') throw new TypeError('onReplace needs a handler')
          var entry = function (next) { fn(next) }
          replaced.add(entry)
          return Object.freeze({ dispose: function () { replaced.delete(entry) } })
        },
        dispose: function () {
          disposed = true
          clearTimer()
          documents.dispose()
          flushes.dispose()
          replaced.clear()
        }
      })
    })
  }
`
