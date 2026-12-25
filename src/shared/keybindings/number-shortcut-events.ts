// A main-window surface can claim a configured digit before normal workspace/tab navigation.
// UIEvent.detail carries only the numeric index across the isolated preload world.
export const NUMBER_SHORTCUT_EVENTS = {
  workspace: 'orca:workspace-number-shortcut',
  tab: 'orca:tab-number-shortcut'
} as const

export function withNumberShortcutFallback(
  kind: keyof typeof NUMBER_SHORTCUT_EVENTS,
  fallback: (index: number) => void
): (index: number) => void {
  return (index) => {
    const event = new UIEvent(NUMBER_SHORTCUT_EVENTS[kind], { cancelable: true, detail: index })
    if (window.dispatchEvent(event)) {
      fallback(index)
    }
  }
}
