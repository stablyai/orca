export const NEW_IPYNB_CONTENT = `${JSON.stringify(
  {
    cells: [
      {
        cell_type: 'code',
        id: 'cell-1',
        metadata: {},
        execution_count: null,
        outputs: [],
        source: []
      }
    ],
    metadata: {},
    nbformat: 4,
    nbformat_minor: 5
  },
  null,
  1
)}\n`

/** What a create writes into a new file of this name; the explorer's Undo compares against it. */
export function initialContentForNewFile(name: string): string {
  return name.toLowerCase().endsWith('.ipynb') ? NEW_IPYNB_CONTENT : ''
}
