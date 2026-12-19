import type { GitBlameCommit } from './git-blame-types'

const RECORD_HEADER = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+) (\d+)$/

type ParsedBlame = { commits: GitBlameCommit[]; ranges: number[] }

/** Parse `git blame --incremental`; commit headers appear only on a commit's first record. */
export function parseGitBlameIncremental(output: string): ParsedBlame {
  const commits: GitBlameCommit[] = []
  const commitIndexByOid = new Map<string, number>()
  const records: [start: number, count: number, commitIndex: number][] = []
  let current: GitBlameCommit | undefined
  let currentIndex = 0
  let currentStart = 0
  let currentCount = 0

  let offset = 0
  while (offset < output.length) {
    const newline = output.indexOf('\n', offset)
    const end = newline < 0 ? output.length : newline
    const line = output.slice(offset, end)
    offset = end + 1
    if (!current) {
      const header = RECORD_HEADER.exec(line)
      if (!header) {
        continue
      }
      const oid = header[1]
      const index = commitIndexByOid.get(oid)
      currentIndex = index ?? commits.length
      current =
        index === undefined
          ? { oid, author: '', authorEmail: '', authorTime: 0, summary: '' }
          : commits[index]
      if (index === undefined) {
        commitIndexByOid.set(oid, commits.length)
        commits.push(current)
      }
      currentStart = Number(header[2])
      currentCount = Number(header[3])
      continue
    }
    if (line.startsWith('filename ') || line === 'filename') {
      records.push([currentStart, currentCount, currentIndex])
      current = undefined
    } else if (line.startsWith('author ') || line === 'author') {
      current.author = line.slice('author '.length)
    } else if (line.startsWith('author-mail ') || line === 'author-mail') {
      current.authorEmail = line.slice('author-mail '.length).replace(/^<|>$/g, '')
    } else if (line.startsWith('author-time ') || line === 'author-time') {
      current.authorTime = Number(line.slice('author-time '.length)) * 1000
    } else if (line.startsWith('summary ') || line === 'summary') {
      current.summary = line.slice('summary '.length)
    }
  }

  records.sort((a, b) => a[0] - b[0])
  const ranges = new Array<number>(records.length * 3)
  for (let i = 0; i < records.length; i++) {
    const record = records[i]
    ranges[i * 3] = record[0]
    ranges[i * 3 + 1] = record[1]
    ranges[i * 3 + 2] = record[2]
  }
  return { commits, ranges }
}
