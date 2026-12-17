// Focus may move while the key stays down, and a fresh press can happen outside the editor.
export function createNativeChatSubmitHold() {
  let held: 'Control' | 'Meta' | undefined

  function clear(): void {
    if (!held) {
      return
    }
    held = undefined
    window.removeEventListener('keyup', release, true)
    window.removeEventListener('keydown', release, true)
  }

  function release(event: KeyboardEvent): void {
    if (event.key === held && !event.repeat) {
      clear()
    }
  }

  return {
    mark(key: 'Control' | 'Meta') {
      held = key
      window.addEventListener('keyup', release, true)
      window.addEventListener('keydown', release, true)
    },
    active: () => held !== undefined,
    clear
  }
}
