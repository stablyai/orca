export type TerminalAutoFitSettings = {
  /** Off by default. When true, a narrow pane shrinks its font to show terminalAutoFitMinColumns, down to terminalAutoFitMinFontSize. */
  terminalAutoFitFont?: boolean
  terminalAutoFitMinColumns?: number
  terminalAutoFitMinFontSize?: number
}
