export type TerminalScreenReaderSettings = {
  /** auto keeps xterm's readable row DOM only while Chromium reports an assistive client; Linux never reports one. */
  terminalScreenReaderMode: 'auto' | 'on' | 'off'
}
