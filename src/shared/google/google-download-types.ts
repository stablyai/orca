/** How a download's bytes come back: inside the reply, or held on the host to be read in parts. */
export type GoogleDownloadReply = { data: string } | { downloadId: string; partCount: number }

export type GoogleDownloadPart = { data: string }
