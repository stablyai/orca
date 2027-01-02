import { compareFileNames } from '../file-listing/file-name-sort'

export type QuickOpenSearchResult = {
  path: string
  score: number
}

export type QuickOpenRankedResult = QuickOpenSearchResult & {
  depth: number
  inputIndex: number
}

export function retainTopResult(
  heap: QuickOpenRankedResult[],
  path: string,
  score: number,
  inputIndex: number,
  limit: number
): void {
  // A full heap keeps only better scores; skip building a candidate it would drop.
  if (heap.length === limit && score > heap[0].score) {
    return
  }
  const candidate = { path, score, depth: pathDepth(path), inputIndex }
  if (heap.length === limit && compareRankedResult(candidate, heap[0]) >= 0) {
    return
  }
  if (heap.length < limit) {
    heap.push(candidate)
    siftResultUp(heap, heap.length - 1)
    return
  }
  heap[0] = candidate
  siftResultDown(heap)
}

function siftResultUp(heap: QuickOpenRankedResult[], startIndex: number): void {
  let index = startIndex
  while (index > 0) {
    const parentIndex = Math.floor((index - 1) / 2)
    if (compareRankedResult(heap[index], heap[parentIndex]) <= 0) {
      return
    }
    ;[heap[index], heap[parentIndex]] = [heap[parentIndex], heap[index]]
    index = parentIndex
  }
}

function siftResultDown(heap: QuickOpenRankedResult[]): void {
  let index = 0
  while (true) {
    const leftIndex = index * 2 + 1
    if (leftIndex >= heap.length) {
      return
    }
    const rightIndex = leftIndex + 1
    const worseChildIndex =
      rightIndex < heap.length && compareRankedResult(heap[rightIndex], heap[leftIndex]) > 0
        ? rightIndex
        : leftIndex
    if (compareRankedResult(heap[worseChildIndex], heap[index]) <= 0) {
      return
    }
    ;[heap[index], heap[worseChildIndex]] = [heap[worseChildIndex], heap[index]]
    index = worseChildIndex
  }
}

export function finalizeResults(results: QuickOpenRankedResult[]): QuickOpenSearchResult[] {
  return results
    .sort(compareRankedResult)
    .map(({ path, score }): QuickOpenSearchResult => ({ path, score }))
}

// Depth only breaks exact score ties, so `tsconfig` lists ./tsconfig.json before apps/web/tsconfig.json.
function compareRankedResult(a: QuickOpenRankedResult, b: QuickOpenRankedResult): number {
  return (
    a.score - b.score ||
    a.depth - b.depth ||
    compareFileNames(a.path, b.path) ||
    a.inputIndex - b.inputIndex
  )
}

function pathDepth(path: string): number {
  return countOf(path, '/') + countOf(path, '\\')
}

// Hops with indexOf because equal scores are common and this runs for each of them.
function countOf(path: string, separator: string): number {
  let count = 0
  for (let at = path.indexOf(separator); at !== -1; at = path.indexOf(separator, at + 1)) {
    count++
  }
  return count
}
