/** The record ID survives paging in the prompt, which can change the visible turn key. */
export function nativeChatTurnExpansion(
  saved: ReadonlySet<string>,
  toggle: (id: string) => void,
  anchors?: ReadonlyMap<string, string>
): [ReadonlySet<string>, (key: string) => void] {
  if (!anchors?.size) {
    return [saved, toggle]
  }
  const expanded = saved.size ? new Set([...saved].map((id) => anchors.get(id) ?? id)) : saved
  return [
    expanded,
    (key) => {
      if (!saved.has(key)) {
        for (const [id, anchor] of anchors) {
          if (anchor === key && (!expanded.has(key) || saved.has(id))) {
            toggle(id)
            return
          }
        }
      }
      toggle(key)
    }
  ]
}
