export type DirEntry = {
  name: string
  isDirectory: boolean
  isSymlink: boolean
  /** Last modified timestamp in epoch milliseconds when available from the host filesystem. */
  mtimeMs?: number
  /** Creation timestamp in epoch milliseconds when available from the host filesystem. */
  birthtimeMs?: number
}
