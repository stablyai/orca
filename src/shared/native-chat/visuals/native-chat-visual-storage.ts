/** Reading web storage throws in a visual's opaque origin and stops its script; the shell keeps items in memory for that load instead. */
export const NATIVE_CHAT_VISUAL_STORAGE_SCRIPT = `(function () {
'use strict'
function memoryStorage() {
  var api = Object.create(window.Storage ? window.Storage.prototype : Object.prototype)
  var items = Object.create(api)
  function has(key) { return Object.prototype.hasOwnProperty.call(items, key) }
  function put(key, value) {
    Object.defineProperty(items, key, { value: String(value), writable: true, enumerable: true, configurable: true })
    return true
  }
  Object.defineProperties(api, {
    length: { get: function () { return Object.keys(items).length } },
    key: { value: function (index) { var key = Object.keys(items)[index >>> 0]; return key === undefined ? null : key } },
    getItem: { value: function (key) { return has(key) ? items[key] : null } },
    setItem: { value: function (key, value) { put(key, value) } },
    removeItem: { value: function (key) { delete items[key] } },
    clear: { value: function () { Object.keys(items).forEach(function (key) { delete items[key] }) } }
  })
  // Stored names never shadow the methods; assigned values become strings, as in native storage.
  return new Proxy(items, {
    get: function (_, key) { return key in api ? api[key] : items[key] },
    set: function (_, key, value) { return put(key, value) },
    defineProperty: function (_, key, descriptor) { return put(key, descriptor.value) }
  })
}
var storageNames = ['localStorage', 'sessionStorage']
for (var s = 0; s < storageNames.length; s++) {
  try { Object.defineProperty(window, storageNames[s], { value: memoryStorage(), writable: true, enumerable: true, configurable: true }) } catch (_) {}
}
})();
`
