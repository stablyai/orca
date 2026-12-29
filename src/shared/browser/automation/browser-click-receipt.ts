export type BrowserClickOutcome = 'delivered' | 'not_delivered' | 'unknown'

/** What Orca keeps about one click. Never page text, typed values or the clicked selector. */
export type BrowserClickReceipt = {
  requestId: string
  outcome: BrowserClickOutcome
  recordedAt: string
  /** Without credentials, query or fragment; null when Orca could not read it. */
  urlBefore: string | null
  urlAfter: string | null
  /** A hint only: null when the page was not compared, and never a reason to click again. */
  pageChanged: boolean | null
}

export type BrowserClickReceiptResult = Omit<BrowserClickReceipt, 'recordedAt'> & {
  /** False when this caller has no receipt under the ID: never received, expired or another caller's. */
  recorded: boolean
  /** The click has not finished in this Orca process. */
  running: boolean
  recordedAt: string | null
  interpretation: string
}

const MAX_ADDRESS_CHARS = 2_000

/** The page's address as a receipt keeps it. Schemes that carry content in the URL keep only the scheme. */
export function receiptPageAddress(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) {
    return null
  }
  const parsed = new URL(url)
  if (parsed.protocol === 'about:') {
    return `about:${parsed.pathname}`.slice(0, MAX_ADDRESS_CHARS)
  }
  if (!['http:', 'https:', 'file:'].includes(parsed.protocol)) {
    return parsed.protocol
  }
  parsed.username = ''
  parsed.password = ''
  parsed.search = ''
  parsed.hash = ''
  return parsed.href.slice(0, MAX_ADDRESS_CHARS)
}

export function describeBrowserClickReceipt(
  receipt: Pick<BrowserClickReceiptResult, 'outcome' | 'recorded' | 'running'>
): string {
  if (receipt.outcome === 'delivered') {
    return 'The click reached the page. Do not click again; read the page to see its effect.'
  }
  if (receipt.outcome === 'not_delivered') {
    return 'No input reached the page. To click, send a new request ID.'
  }
  if (receipt.running) {
    return 'The click is still running. Look it up again in a moment.'
  }
  return receipt.recorded
    ? 'The click may or may not have reached the page. Read the page before deciding whether to click again.'
    : 'This caller has no receipt for the request ID: Orca never received it, or the receipt expired. That does not prove nothing was clicked. Read the page before clicking again.'
}
