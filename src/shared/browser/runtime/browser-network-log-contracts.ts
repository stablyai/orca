export type BrowserNetworkEntry = {
  url: string
  method: string
  // Absent while a request is pending or after it failed.
  status?: number
  mimeType?: string
  size?: number
  timestamp?: number
  /**
   * Only when asked for, and only from a desktop host, which masks all but a few non-secret values.
   * Absent means the headers were not captured, not that none were sent.
   */
  requestHeaders?: Record<string, string>
  /**
   * True: the headers the network stack sent, cookies included, so a missing name was not sent.
   * False: the list may lack headers that were sent. It holds only headers the page set, was cut short,
   * or the request has no response status (pending, failed or blocked).
   */
  requestHeadersComplete?: boolean
}

export type BrowserNetworkLogResult = { entries: BrowserNetworkEntry[]; truncated: boolean }
