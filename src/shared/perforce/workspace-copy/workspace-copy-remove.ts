import { randomBytes } from 'node:crypto'
import { rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { WorkspaceCopyError } from './workspace-copy-errors'
import type { WorkspaceCopyHost } from './workspace-copy-host'
import { withSourceLock } from './workspace-copy-lock'
import { holdWorkspaceScansUnder } from '../perforce-workspace-scan'
import { assertCopyName } from './workspace-copy-names'
import { p4OrThrow } from './workspace-copy-p4'
import {
  endConsentedHoldersAndRecheck,
  isConsentedHolder,
  processesUnder,
  processLabel
} from './workspace-copy-processes'
import {
  planWorkspaceCopyRemoval,
  readChildStreamWork,
  type RemovalPlan
} from './workspace-copy-removal-preview'
import { resolveCopySource } from './workspace-copy-source'
import { renameFileWithWindowsRetryAsync } from '../../file-write/windows-retry-file-operations'
import type {
  WorkspaceCopyRemovalOptions,
  WorkspaceCopyRemovalPreview,
  WorkspaceCopyRemovalResult
} from './workspace-copy-types'

export const REMOVING_PREFIX = '.removing-'
// ~5 s: the copy's terminals and agent sessions were just stopped, and Windows frees their folder only as they exit.
const MOVE_ASIDE_ATTEMPTS = 15

/** Why removal would refuse with these options, or null; callers check it before tearing anything down. */
export function copyRemovalRefusal(
  plan: WorkspaceCopyRemovalPreview,
  options: WorkspaceCopyRemovalOptions
): string | null {
  if (plan.blockers.openFiles && !options.revertOpenFiles) {
    return `${plan.openFiles.count} file(s) are open in ${plan.client}. Shelve or revert them first, or choose to revert them (their edits in the copy are lost).`
  }
  if (plan.blockers.shelves && !options.deleteShelves) {
    const shelved = plan.pendingChanges.filter((c) => c.shelvedFiles > 0).map((c) => c.change)
    return `Changelist(s) ${shelved.join(', ')} in ${plan.client} hold shelved files. Unshelve what you need, then choose to delete the shelves.`
  }
  // Why before anything changes: Perforce refuses `change -d` only after the shelves are already gone.
  const linked = plan.pendingChanges.filter((change) => (change.jobs ?? []).length > 0)
  if (linked.length > 0) {
    const jobs = linked.map((c) => `${c.change} (${(c.jobs ?? []).join(', ')})`).join('; ')
    return `Changelist(s) ${jobs} in ${plan.client} have jobs linked, and Perforce will not delete a changelist with jobs. Unlink them in P4V or with p4 fix -d -c <changelist> <job>, then try again.`
  }
  const closeYourself = (plan.holders ?? []).filter((holder) => holder.canEnd === false)
  if (closeYourself.length > 0) {
    return `${closeYourself.map(processLabel).join(', ')} ha${closeYourself.length === 1 ? 's' : 've'} ${plan.copyRoot} open, and Orca will not end ${closeYourself.length === 1 ? 'it' : 'them'}. Close ${closeYourself.length === 1 ? 'that window' : 'those windows'} yourself and check again.`
  }
  // Why per process: consent covers the programs the user was shown, not ones opened since.
  const unconsented = (plan.holders ?? []).filter(
    (holder) => !isConsentedHolder(holder, options.endHolders)
  )
  if (unconsented.length > 0) {
    return `${unconsented.map(processLabel).join(', ')} still ha${unconsented.length === 1 ? 's' : 've'} ${plan.copyRoot} open. Close ${unconsented.length === 1 ? 'it' : 'them'} and check again, or choose to end ${unconsented.length === 1 ? 'it' : 'them'}.`
  }
  return null
}

/**
 * Moves the folder aside first: Windows refuses to rename a folder a program has files open in, so a
 * held copy is refused before Perforce is touched, and a Perforce failure can put the folder back.
 */
async function moveFolderAside(host: WorkspaceCopyHost, plan: RemovalPlan): Promise<string | null> {
  if (!plan.folderExists) {
    return null
  }
  const aside = join(
    plan.names.copiesDir,
    `${REMOVING_PREFIX}${plan.name}-${randomBytes(4).toString('hex')}`
  )
  try {
    await renameFileWithWindowsRetryAsync(plan.copyRoot, aside, undefined, {
      attempts: MOVE_ASIDE_ATTEMPTS
    })
    return aside
  } catch (error) {
    // Orca's own terminals were stopped before this; any still holding the folder are named too.
    const holders = await processesUnder(host, plan.copyRoot, { includeOrca: true })
    const named =
      holders.length > 0 ? ` Still open in: ${holders.map(processLabel).join(', ')}.` : ''
    const code = error instanceof Error && 'code' in error ? String(error.code) : ''
    throw new WorkspaceCopyError(
      'refused',
      `Could not move ${plan.copyRoot} aside (${code || 'in use'}); a program may have files open in it.${named || ' Look for an editor, Unity, a terminal or an Explorer window open there.'} Close it and try again. Nothing was changed.`
    )
  }
}

async function cleanUpPerforce(
  host: WorkspaceCopyHost,
  plan: RemovalPlan,
  options: WorkspaceCopyRemovalOptions
): Promise<{ deletedChanges: number[]; deletedShelves: number[] }> {
  const { client } = plan
  const cwd = plan.source.root
  const deletedChanges: number[] = []
  const deletedShelves: number[] = []
  if (plan.openFiles.count > 0) {
    // -k keeps the files on disk; they go with the folder.
    await p4OrThrow(host, ['-c', client, 'revert', '-k', `//${client}/...`], cwd)
  }
  for (const change of plan.pendingChanges) {
    if (change.shelvedFiles > 0) {
      if (!options.deleteShelves) {
        continue
      }
      await p4OrThrow(host, ['-c', client, 'shelve', '-d', '-c', String(change.change)], cwd)
      deletedShelves.push(change.change)
    }
    await p4OrThrow(host, ['-c', client, 'change', '-d', String(change.change)], cwd)
    deletedChanges.push(change.change)
  }
  await p4OrThrow(host, ['client', '-d', client], cwd)
  return { deletedChanges, deletedShelves }
}

/**
 * Removes a copy: reverts (with `revertOpenFiles`) and deletes its pending changelists and shelves
 * (with `deleteShelves`), deletes its client, its folder, its marker, and its own stream when nothing
 * was submitted to it.
 */
export async function removeWorkspaceCopy(
  host: WorkspaceCopyHost,
  dir: string,
  name: string,
  options: WorkspaceCopyRemovalOptions = {},
  completion: { awaitFolderDeletion?: boolean } = {}
): Promise<WorkspaceCopyRemovalResult> {
  assertCopyName(name)
  const source = await resolveCopySource(host, dir)
  return withSourceLock(source.root, async () => {
    // Re-read now: the confirmation may be minutes old.
    const plan = await planWorkspaceCopyRemoval(host, source, name)
    const refusal = copyRemovalRefusal(plan, options)
    if (refusal) {
      throw new WorkspaceCopyError('refused', refusal)
    }
    // Why: the Source Control panel's scan runs inside the copy and would keep it open.
    const releaseScans = await holdWorkspaceScansUnder(plan.copyRoot)
    try {
      return await removeHeldCopy(host, plan, options, completion)
    } finally {
      releaseScans()
    }
  })
}

async function removeHeldCopy(
  host: WorkspaceCopyHost,
  plan: RemovalPlan,
  options: WorkspaceCopyRemovalOptions,
  completion: { awaitFolderDeletion?: boolean }
): Promise<WorkspaceCopyRemovalResult> {
  if (plan.folderExists) {
    await refuseRemainingHolders(host, plan, options)
  }
  const aside = await moveFolderAside(host, plan)
  let perforce: { deletedChanges: number[]; deletedShelves: number[] } = {
    deletedChanges: [],
    deletedShelves: []
  }
  if (plan.clientExists) {
    try {
      perforce = await cleanUpPerforce(host, plan, options)
    } catch (error) {
      const restored = aside
        ? await rename(aside, plan.copyRoot).then(
            () => true,
            () => false
          )
        : true
      const where = restored ? 'The folder was left in place.' : `The folder is at ${aside}.`
      const message = error instanceof Error ? error.message : String(error)
      throw new WorkspaceCopyError('perforce', `${message} ${where}`)
    }
  }
  await rm(plan.markerPath, { force: true })
  const { streamDeleted, note } = await disposeChildStream(host, plan)
  if (aside) {
    const deletion = host.removeTree(aside)
    if (completion.awaitFolderDeletion) {
      await deletion
    } else {
      // Leftovers are retried by the next listing.
      deletion.catch(() => {})
    }
  }
  return {
    name: plan.name,
    client: plan.client,
    clientDeleted: plan.clientExists,
    folderDeleted: aside !== null,
    revertedFiles: plan.openFiles.count,
    deletedChanges: perforce.deletedChanges,
    deletedShelves: perforce.deletedShelves,
    streamDeleted,
    note
  }
}

/** Why every time: on macOS and Linux a held folder still moves, so a move is no proof the program let go of it. */
async function refuseRemainingHolders(
  host: WorkspaceCopyHost,
  plan: RemovalPlan,
  options: WorkspaceCopyRemovalOptions
): Promise<void> {
  const consents = options.endHolders ?? []
  const survivors = await endConsentedHoldersAndRecheck(host, plan.copyRoot, consents)
  const newcomers = survivors.filter((holder) => !isConsentedHolder(holder, consents))
  const one = (list: unknown[], single: string, plural: string) =>
    list.length === 1 ? single : plural
  if (newcomers.length > 0) {
    throw new WorkspaceCopyError(
      'refused',
      `${newcomers.map(processLabel).join(', ')} ${one(newcomers, 'has', 'have')} ${plan.copyRoot} open, so it was not deleted. Close ${one(newcomers, 'it', 'them')} and check again, or choose to end ${one(newcomers, 'it', 'them')}.`
    )
  }
  if (survivors.length > 0) {
    throw new WorkspaceCopyError(
      'refused',
      `${survivors.map(processLabel).join(', ')} did not exit, so ${plan.copyRoot} was not deleted. Close ${one(survivors, 'it', 'them')} and try again.`
    )
  }
}

async function disposeChildStream(
  host: WorkspaceCopyHost,
  plan: RemovalPlan
): Promise<{ streamDeleted: boolean; note: string | null }> {
  const child = plan.childStream
  if (!child) {
    return { streamDeleted: false, note: null }
  }
  // Why re-read: the plan's count predates the teardown, and a submit can land meanwhile.
  const work = await readChildStreamWork(host, child.stream, plan.source.root).catch(
    (error: unknown) => (error instanceof Error ? error.message : String(error))
  )
  if (typeof work === 'string') {
    // Why kept: the client is gone already, and the folder still has to be deleted below.
    return {
      streamDeleted: false,
      note: `Kept ${child.stream} because its submitted changes could not be checked: ${work}`
    }
  }
  if (work.submittedChanges === 0 || work.copiedUp) {
    // Why a note, also when p4 throws (a timeout): the client is gone already, the folder still has to be deleted below, and deleting streams can be admin-only.
    const deleted = await host
      .p4(['stream', '-d', child.stream], { cwd: plan.source.root })
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
    if (typeof deleted === 'string') {
      return {
        streamDeleted: false,
        note: `Could not delete the copy's stream ${child.stream}: ${deleted}`
      }
    }
    return deleted.code === 0
      ? { streamDeleted: true, note: null }
      : {
          streamDeleted: false,
          note: `Could not delete the copy's stream ${child.stream}: ${deleted.stderr.trim() || deleted.stdout.trim()}`
        }
  }
  return {
    streamDeleted: false,
    note: `Kept ${child.stream} because ${child.parent ?? 'its parent'} does not have its submitted changes yet. Bring them in with p4 copy -S ${child.stream} from a workspace on that stream (or p4-worktree copy-up), review and submit; delete the stream afterwards.`
  }
}
