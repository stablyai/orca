/** Runs `run` for each item; one that throws is logged and keeps none of the others from theirs. */
export function runEachDespiteErrors<Item>(items: Iterable<Item>, run: (item: Item) => void): void {
  for (const item of Array.from(items)) {
    try {
      run(item)
    } catch (error) {
      console.error('[shared-agents] a listener failed', error)
    }
  }
}
