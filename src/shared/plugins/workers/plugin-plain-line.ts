// Characters that are invisible or reorder text: controls, bidi controls, zero-width and
// filler characters, variation selectors, tags and interlinear annotation marks.
const HIDDEN_OR_CONTROL_RANGES: readonly (readonly [number, number])[] = [
  [0x00, 0x1f],
  [0x7f, 0x9f],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  [0x200b, 0x200f],
  [0x2028, 0x202e],
  [0x2060, 0x206f],
  [0x2800, 0x2800],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe0fff]
]

const isHiddenOrControl = (char: string): boolean => {
  const code = char.codePointAt(0) ?? 0
  return HIDDEN_OR_CONTROL_RANGES.some(([low, high]) => code >= low && code <= high)
}

/** One line of plain text: no control, bidi or invisible characters. */
export function isPluginPlainLine(text: string): boolean {
  return ![...text].some(isHiddenOrControl)
}
