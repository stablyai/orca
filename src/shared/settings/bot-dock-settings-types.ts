/** The Bot Dock: bots at a screen edge above other apps. */
export type BotDockSettings = {
  /** Experimental: shows the dock with the state the Bots sidebar shows; off opens no window. */
  experimentalBotDock?: boolean
  /** The screen edge the dock sits at; right when unset. */
  botDockSide?: 'left' | 'right'
}
