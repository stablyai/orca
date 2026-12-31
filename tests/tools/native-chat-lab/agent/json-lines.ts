import { createInterface } from 'node:readline'

export type JsonObject = Record<string, unknown>

export function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function asObject(value: unknown): JsonObject {
  return isObject(value) ? value : {}
}

export function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function writeJsonLine(value: JsonObject): void {
  process.stdout.write(`${JSON.stringify(value)}\n`)
}

/** Orca closes stdin to end the agent, as it does with a real one. */
export function readJsonLines(onLine: (value: JsonObject) => void): void {
  createInterface({ input: process.stdin })
    .on('line', (line) => {
      if (line.trim()) {
        onLine(asObject(JSON.parse(line)))
      }
    })
    .on('close', () => process.exit(0))
}

/** The text parts of a provider's message content. */
export function contentText(content: unknown): string {
  if (typeof content === 'string') {
    return content
  }
  return Array.isArray(content)
    ? content
        .map((part) => asText(asObject(part).text))
        .filter(Boolean)
        .join('\n')
    : ''
}
