import { useLayoutEffect, useState } from 'react'
import { labOptions } from './lab-options'

const WIDTH_PROPERTY = '--chat-lab-chat-width'

/** Null fills the window. Orca's panes re-measure themselves, as they do when a window is resized. */
export function useChatWidth(): [number | null, (width: number | null) => void] {
  const [width, setWidth] = useState(labOptions.width)
  useLayoutEffect(() => {
    const { style } = document.documentElement
    if (width === null) {
      style.removeProperty(WIDTH_PROPERTY)
    } else {
      style.setProperty(WIDTH_PROPERTY, `${width}px`)
    }
  }, [width])
  return [width, setWidth]
}
