// Collects and asserts zero renderer layout cache oracle failures during switch-on E2E runs.

import { appendFileSync } from 'node:fs'
import type { Page } from '@stablyai/playwright-test'

const ORACLE_PREFIX = '[layout-cache-oracle]'

export type PageOracleWatcher = {
  errors: string[]
  assertClean: () => Promise<void>
}

function recordOracleErrors(errors: readonly string[]): void {
  const logPath = process.env.ORCA_LAYOUT_CACHE_ORACLE_LOG
  if (!logPath) {
    return
  }
  for (const message of errors) {
    try {
      appendFileSync(
        logPath,
        `${JSON.stringify({ check: 'renderer-e2e', message, at: Date.now() })}\n`
      )
    } catch {
      // Never mask the test failure.
    }
  }
}

export async function runWithOracleCleanCheck(
  watcher: PageOracleWatcher | undefined,
  cleanup: () => Promise<void>
): Promise<void> {
  let oracleError: unknown
  try {
    await watcher?.assertClean()
  } catch (error) {
    oracleError = error
  }
  await cleanup()
  if (oracleError) {
    throw oracleError
  }
}

export function watchPageForLayoutCacheOracle(page: Page): PageOracleWatcher {
  const errors: string[] = []
  page.on('pageerror', (error) => {
    const text = error.stack || error.message || String(error)
    if (text.includes(ORACLE_PREFIX)) {
      errors.push(text)
    }
  })
  return {
    errors,
    assertClean: async () => {
      if (!page.isClosed()) {
        try {
          const recorded = await page.evaluate(() => window.__orcaLayoutCacheOracleErrors ?? [])
          for (const entry of recorded) {
            if (!errors.some((seen) => seen.includes(entry))) {
              errors.push(entry)
            }
          }
        } catch {
          // Page may already be navigating or closing; pageerror listener still captured throws.
        }
      }
      if (errors.length > 0) {
        recordOracleErrors(errors)
        throw new Error(`Layout cache oracle failed in renderer:\n${errors.join('\n\n')}`)
      }
    }
  }
}
