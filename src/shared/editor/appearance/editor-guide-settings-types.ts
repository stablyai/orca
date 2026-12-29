export type EditorBracketGuideMode = 'off' | 'active' | 'all'

/** Lines and colors drawn in file editors; every unset key keeps the rendering Orca had before it existed. */
export type EditorGuideSettings = {
  /** Matching brackets share a color, in file editors, diffs and notebooks. Unset is on. */
  editorBracketPairColors?: boolean
  /** Lines connecting matching brackets. Unset is off. */
  editorBracketPairGuides?: EditorBracketGuideMode
  /** The horizontal part of those lines; drawn only while `editorBracketPairGuides` is on. Unset is active. */
  editorHorizontalBracketGuides?: EditorBracketGuideMode
  /** Whether the pair around the cursor stands out among those lines. Unset is on. */
  editorHighlightActiveBracketPair?: boolean
  /** Unset is on. */
  editorIndentGuides?: boolean
  /** Columns marked with a vertical line. */
  editorRulers?: number[]
}
