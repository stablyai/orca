import { useLayoutEffect, useState } from 'react'
import { labOptions } from './lab-options'

const WIDTH_PROPERTY = '--chat-lab-chat-width'

export function applyChatWidth(width: number | null): void {
  const { style } = document.documentElement
  if (width === null) {
    style.removeProperty(WIDTH_PROPERTY)
  } else {
    style.setProperty(WIDTH_PROPERTY, `${width}px`)
  }
}

/** Null fills the window. Orca's panes re-measure themselves, as they do when a window is resized. */
export function useChatWidth(): [number | null, (width: number | null) => void] {
  const [width, setWidth] = useState(labOptions.width)
  useLayoutEffect(() => applyChatWidth(width), [width])
  return [width, setWidth]
}
