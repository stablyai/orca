/** The record ID survives paging in the prompt, which can change the visible turn key. */
export function nativeChatTurnExpansion(
  saved: ReadonlySet<string>,
  toggle: (id: string) => void,
  anchors?: ReadonlyMap<string, string>
): [ReadonlySet<string>, (key: string) => void] {
  if (!anchors?.size) {
    return [saved, toggle]
  }
  const keyOf = (id: string) => anchors.get(id) ?? id
  const expanded = saved.size ? new Set([...saved].map(keyOf)) : saved
  return [
    expanded,
    (key) => {
      if (expanded.has(key)) {
        for (const id of saved) {
          if (keyOf(id) === key) {
            toggle(id)
          }
        }
        return
      }
      for (const [id, anchor] of anchors) {
        if (anchor === key) {
          toggle(id)
          return
        }
      }
      toggle(key)
    }
  ]
}
