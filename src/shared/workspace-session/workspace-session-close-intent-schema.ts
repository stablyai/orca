import { z } from 'zod'
import { lazyZodSchema, unwrapLazyZodSchema } from '../schema/lazy-zod-schema'
import { clientHostedBrowserCloseIntentSchema } from './client-hosted-browser-close-intent'
import { pairedTerminalTabCloseIntentSchema } from '../workspace-layout/terminal-surfaces/paired-terminal-tab-close-intent'
import { salvagedOptional, salvagingArray, salvagingRecord } from '../validation/zod-salvage'

/** The session fields holding closes this client owes a runtime environment, keyed by it. */
export const workspaceSessionCloseIntentFieldSchemas = {
  clientHostedBrowserCloseIntentsByEnvironment: lazyZodSchema(() =>
    salvagedOptional(
      'clientHostedBrowserCloseIntentsByEnvironment',
      salvagingRecord(
        z.string().min(1),
        salvagingArray(unwrapLazyZodSchema(clientHostedBrowserCloseIntentSchema))
      )
    )
  ),
  pairedTerminalTabCloseIntentsByEnvironment: lazyZodSchema(() =>
    salvagedOptional(
      'pairedTerminalTabCloseIntentsByEnvironment',
      salvagingRecord(
        z.string().min(1),
        salvagingArray(unwrapLazyZodSchema(pairedTerminalTabCloseIntentSchema))
      )
    )
  )
}
