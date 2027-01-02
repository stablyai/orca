/** `pin` proves the range is of the returned `version`; passing that back rejects once the file has changed. */
export type ReadPreviewRange = (args: {
  url: string
  offset: number
  length: number
  version?: string
  pin?: boolean
}) => Promise<{ bytes: Uint8Array; version: string }>
