/** A page in the built-in browser wants to hand a link to another app (Okta Verify, Zoom, mail). */
export type BrowserExternalAppPrompt = {
  /** The OS handler's display name; null when unknown, e.g. on Linux. */
  appName: string | null
  /** Link scheme without the colon, e.g. `zoommtg`. */
  scheme: string
  /** Origin of the asking page; null for opaque or unparseable pages. */
  origin: string | null
  /** The site the request is credited to and an "Always allow" answer is saved for; null offers no checkbox. */
  rememberSite: string | null
  /** The site already has "Always allow", so the prompt names it without offering the checkbox again. */
  alreadyAllowed?: boolean
  /** Set for a streamed server page: the viewer opens the link on its own computer. */
  url?: string
}

/** `always` also lets the site open this scheme without asking next time. */
export type BrowserExternalAppAnswer = true | 'always'
