// Isomorphic two-phase bot migration coordinator over paired source & destination RPC endpoints.
import { createNonSecureContextUuid } from '../identifiers/non-secure-context-uuid'
import type { BotMoveWorkspaceResolutionInput } from '../rpc-contract/bots-move-params'
import {
  BotMoveUncertainFinalizationError,
  type BotMoveConfirmOutcome,
  type BotMoveRpcEndpoint,
  type BotMoveStageOutcome
} from './bot-migration-rpc-endpoint'

export {
  BotMoveUncertainFinalizationError,
  type BotMoveConfirmOutcome,
  type BotMoveRpcEndpoint,
  type BotMoveStageOutcome
}

async function callWithRetry<T>(fn: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (error) {
      lastError = error
      const msg = error instanceof Error ? error.message : String(error)
      if (
        /already exists|mismatch|unauthorized|refused|traversal|symlink|signed in|same computer|not found|capabilities/i.test(
          msg
        )
      ) {
        throw error
      }
    }
  }
  throw lastError
}

/** Runs preflight -> prepare -> snapshot -> stage -> chunked verified transfer -> verify. */
export async function coordinateBotMoveStage(args: {
  source: BotMoveRpcEndpoint
  destination: BotMoveRpcEndpoint
  botId: string
  destinationInstallationId: string
  destinationComputerName: string
  stopActiveWork?: boolean
  destinationName?: string
  allowIdRemap?: boolean
  workspaceResolutions?: readonly BotMoveWorkspaceResolutionInput[]
  onProgress?: (event: { phase: string; transferred?: number; total?: number }) => void
}): Promise<BotMoveStageOutcome> {
  const { source, destination, botId } = args
  args.onProgress?.({ phase: 'preflight' })
  const preflight = await source.preflight({ botId })
  if (preflight.unsafeHomeEntries.length > 0) {
    throw new Error(preflight.unsafeHomeEntries[0].reason)
  }

  const moveId = createNonSecureContextUuid()
  args.onProgress?.({ phase: 'prepare' })
  const prep = await source.prepare({
    botId,
    moveId,
    destinationInstallationId: args.destinationInstallationId,
    destinationComputerName: args.destinationComputerName,
    ...(args.stopActiveWork ? { stopActiveWork: true } : {})
  })

  if (prep.quiescenceBlockers.length > 0) {
    return {
      kind: 'blocked-active-work',
      blockers: prep.quiescenceBlockers,
      preflight
    }
  }

  try {
    args.onProgress?.({ phase: 'snapshot' })
    const { manifest, manifestDigest } = await source.snapshot({ botId, moveId })

    args.onProgress?.({ phase: 'staging' })
    const staged = await destination.stage({
      manifest,
      manifestDigest,
      ...(args.destinationName ? { destinationName: args.destinationName } : {}),
      ...(args.allowIdRemap ? { allowIdRemap: true } : {}),
      ...(args.workspaceResolutions ? { workspaceResolutions: [...args.workspaceResolutions] } : {})
    })

    const missing = staged.missingChunks
    for (let index = 0; index < missing.length; index++) {
      const chunkId = missing[index]
      args.onProgress?.({ phase: 'transferring', transferred: index, total: missing.length })
      const chunk = await callWithRetry(() => source.readChunk({ botId, moveId, chunkId }))
      await callWithRetry(() =>
        destination.stageChunk({
          transferToken: staged.transferToken,
          moveId,
          chunkId: chunk.chunkId,
          sha256: chunk.sha256,
          dataBase64: chunk.dataBase64
        })
      )
    }

    args.onProgress?.({ phase: 'verifying', transferred: missing.length, total: missing.length })
    const verified = await destination.verify({
      transferToken: staged.transferToken,
      moveId,
      manifestDigest,
      ...(args.workspaceResolutions ? { workspaceResolutions: [...args.workspaceResolutions] } : {})
    })

    return {
      kind: 'staged',
      moveId,
      manifestDigest,
      transferToken: staged.transferToken,
      preflight,
      stageResult: verified
    }
  } catch (error) {
    await Promise.allSettled([
      destination.abort({ moveId, reason: 'Stage aborted after error' }),
      source.abort({ moveId, botId, reason: 'Stage aborted after error' })
    ])
    throw error
  }
}

/** Runs two-phase confirm -> source retire finalize -> destination activate, preserving uncertainty fences on split failures. */
export async function coordinateBotMoveConfirm(args: {
  source: BotMoveRpcEndpoint
  destination: BotMoveRpcEndpoint
  moveId: string
  botId: string
  manifestDigest: string
  transferToken: string
  destinationInstallationId: string
  destinationComputerName: string
  destinationName?: string
  allowIdRemap?: boolean
  workspaceResolutions?: readonly BotMoveWorkspaceResolutionInput[]
  onProgress?: (event: { phase: string }) => void
}): Promise<BotMoveConfirmOutcome> {
  const { source, destination, moveId, manifestDigest, transferToken } = args

  args.onProgress?.({ phase: 'confirming-destination' })
  const receipt = await destination.confirm({
    transferToken,
    moveId,
    manifestDigest,
    ...(args.destinationName ? { destinationName: args.destinationName } : {}),
    ...(args.allowIdRemap ? { allowIdRemap: true } : {}),
    ...(args.workspaceResolutions ? { workspaceResolutions: [...args.workspaceResolutions] } : {})
  })

  let retiredAt: number
  try {
    args.onProgress?.({ phase: 'finalizing-source' })
    const finalized = await source.finalize({
      botId: args.botId,
      moveId,
      manifestDigest,
      destinationBotId: receipt.destinationBotId,
      destinationInstallationId: receipt.destinationInstallationId,
      destinationComputerName: args.destinationComputerName,
      committedAt: receipt.committedAt
    })
    retiredAt = finalized.retiredAt
  } catch (error) {
    throw new BotMoveUncertainFinalizationError(
      `Destination staged commit landed, but finalizing original failed: ${error instanceof Error ? error.message : String(error)}. Both copies stay paused until you finish or restore.`,
      { moveId, stage: 'after-confirm', destinationBotId: receipt.destinationBotId }
    )
  }

  try {
    args.onProgress?.({ phase: 'activating-destination' })
    const activatedReceipt = await destination.activate({
      transferToken,
      moveId,
      manifestDigest,
      sourceRetiredAt: retiredAt
    })
    return {
      kind: 'completed',
      moveId,
      receipt: activatedReceipt,
      retiredAt
    }
  } catch (error) {
    throw new BotMoveUncertainFinalizationError(
      `Source is retired, but activating destination failed: ${error instanceof Error ? error.message : String(error)}. Use Finish move to unlock destination.`,
      { moveId, stage: 'after-finalize', destinationBotId: receipt.destinationBotId }
    )
  }
}

/** Completes an interrupted move whose destination already reached `confirming` or `completed`. */
export async function coordinateBotMoveFinishRecovery(args: {
  source: BotMoveRpcEndpoint
  destination: BotMoveRpcEndpoint
  moveId: string
}): Promise<BotMoveConfirmOutcome> {
  const { source, destination, moveId } = args
  const [srcState, destState] = await Promise.all([
    source.state({ moveId }),
    destination.state({ moveId })
  ])
  const srcEntry = srcState.entries.find((e) => e.role === 'source')
  const destEntry = destState.entries.find((e) => e.role === 'destination')
  if (!destEntry || !destEntry.manifestDigest || !destEntry.destinationBotId) {
    throw new Error(
      'Destination migration record missing; cannot finish move. Restore original instead.'
    )
  }
  const { transferToken } = await destination.reclaimToken({
    moveId,
    sourceInstallationId: destEntry.sourceInstallationId
  })

  const finalized = await source.finalize({
    botId: destEntry.sourceBotId,
    moveId,
    manifestDigest: destEntry.manifestDigest,
    destinationBotId: destEntry.destinationBotId,
    destinationInstallationId: destEntry.destinationInstallationId,
    destinationComputerName: srcEntry?.peerComputerName ?? destEntry.destinationInstallationId,
    committedAt: destEntry.committedAt ?? Date.now()
  })

  const receipt = await destination.activate({
    transferToken,
    moveId,
    manifestDigest: destEntry.manifestDigest,
    sourceRetiredAt: finalized.retiredAt
  })

  return { kind: 'completed', moveId, receipt, retiredAt: finalized.retiredAt }
}

/** Rolls back staged/confirming destination state (if reachable and not completed) and restores source. */
export async function coordinateBotMoveAbortOrRestore(args: {
  source: BotMoveRpcEndpoint
  destination: BotMoveRpcEndpoint | null
  moveId: string
  botId: string
  transferToken?: string
  reason?: string
}): Promise<void> {
  // Abort/verify the source BEFORE discarding destination so a retired source never deletes the sole destination copy.
  await args.source.abort({
    moveId: args.moveId,
    botId: args.botId,
    reason: args.reason ?? 'Owner aborted or restored original'
  })
  if (args.destination) {
    await args.destination.abort({
      moveId: args.moveId,
      ...(args.transferToken ? { transferToken: args.transferToken } : {}),
      reason: args.reason ?? 'Owner aborted or restored original'
    })
  }
}
