import { visit } from 'jsonc-parser'

/** Each key that an object in `json` gives twice: parsing keeps the last without a word. */
export function repeatedJsonKeys(json: string): string[] {
  const repeated: string[] = []
  const objects: Set<string>[] = []
  visit(json, {
    onObjectBegin: () => {
      objects.push(new Set())
    },
    onObjectProperty: (key) => {
      const keys = objects.at(-1)!
      if (keys.has(key)) {
        repeated.push(key)
      }
      keys.add(key)
    },
    onObjectEnd: () => {
      objects.pop()
    }
  })
  return repeated
}
