import type { PerforceOperationResult } from './perforce-types'
import { rm } from 'node:fs/promises'
import { runP4, runP4OrThrow } from './p4-command'
import { parseTaggedOutput } from './p4-tagged-output'
import { fileArgs, toResult } from './perforce-mutations'
import { toRelativePath } from './perforce-status'
import { resolveDeletableInWorkspace } from './perforce-workspace-real-path'

export async function shelveChangelist(
  cwd: string,
  changelist: number
): Promise<PerforceOperationResult> {
  return toResult(await runP4(['shelve', '-f', '-c', String(changelist)], { cwd }))
}

export function buildChangeSpec(
  template: string,
  description: string,
  options: { dropFiles: boolean } = { dropFiles: true }
): string {
  const indented = description
    .trim()
    .split(/\r?\n/)
    .map((line) => `\t${line}`)
    .join('\n')
  const lines = template.split(/\r?\n/)
  const out: string[] = []
  let skipping = false
  for (const line of lines) {
    if (/^\S/.test(line)) {
      skipping = false
    }
    if (line.startsWith('Description:')) {
      out.push('Description:', indented)
      skipping = true
    } else if (options.dropFiles && line.startsWith('Files:')) {
      // Files move via `reopen`, so a new changelist starts empty.
      skipping = true
    } else if (!skipping) {
      out.push(line)
    }
  }
  return `${out.join('\n')}\n`
}

/** Creates a numbered changelist and moves the given files into it. */
export async function createChangelistWithFiles(
  cwd: string,
  description: string,
  filePaths: readonly string[]
): Promise<PerforceOperationResult & { changelist?: number }> {
  const template = await runP4OrThrow(['change', '-o'], { cwd })
  const created = await runP4(['change', '-i'], {
    cwd,
    input: buildChangeSpec(template, description)
  })
  const match = /Change (\d+) created/.exec(created.stdout)
  if (created.code !== 0 || !match) {
    return toResult(created)
  }
  const changelist = Number(match[1])
  if (filePaths.length > 0) {
    const moved = await moveFilesToChangelist(cwd, filePaths, changelist)
    if (!moved.success) {
      return { ...moved, changelist }
    }
  }
  return { success: true, output: created.stdout.trim(), changelist }
}

export async function moveFilesToChangelist(
  cwd: string,
  filePaths: readonly string[],
  changelist: number | 'default'
): Promise<PerforceOperationResult> {
  return toResult(
    await runP4(['reopen', '-c', String(changelist), ...fileArgs(filePaths)], { cwd })
  )
}

export async function deleteEmptyChangelist(
  cwd: string,
  changelist: number
): Promise<PerforceOperationResult> {
  return toResult(await runP4(['change', '-d', String(changelist)], { cwd }))
}

export async function editChangelistDescription(
  cwd: string,
  changelist: number,
  description: string
): Promise<PerforceOperationResult> {
  const template = await runP4OrThrow(['change', '-o', String(changelist)], { cwd })
  return toResult(
    await runP4(['change', '-i'], {
      cwd,
      input: buildChangeSpec(template, description, { dropFiles: false })
    })
  )
}

/** Restores a changelist's shelved files into the same changelist, overwriting workspace copies. */
export async function unshelveChangelist(
  cwd: string,
  changelist: number
): Promise<PerforceOperationResult> {
  return toResult(
    await runP4(['unshelve', '-f', '-s', String(changelist), '-c', String(changelist)], { cwd })
  )
}

/** Unshelves any pending changelist's shelf (including another user's) into the default or a numbered changelist. */
export async function unshelveFrom(
  cwd: string,
  sourceChangelist: number,
  target: 'default' | number
): Promise<PerforceOperationResult> {
  return toResult(
    await runP4(['unshelve', '-f', '-s', String(sourceChangelist), '-c', String(target)], { cwd })
  )
}

/** Shelves the given opened files of a changelist, then reverts them (their changes live only in the shelf). */
export async function shelveAndRevertFiles(
  cwd: string,
  changelist: number,
  filePaths: readonly string[]
): Promise<PerforceOperationResult> {
  const shelved = toResult(
    await runP4(['shelve', '-f', '-c', String(changelist), ...fileArgs(filePaths)], { cwd })
  )
  // Why: never revert files whose changes did not reach the shelf.
  if (!shelved.success) {
    return shelved
  }
  return toResult(await runP4(['revert', ...fileArgs(filePaths)], { cwd }))
}

/**
 * Restores only the given shelved files into their own changelist, overwriting workspace copies.
 * `depotPaths` come from p4 already escaped (`%40` for `@`), so they are passed through as-is.
 */
export async function unshelveFiles(
  cwd: string,
  changelist: number,
  depotPaths: readonly string[]
): Promise<PerforceOperationResult> {
  return toResult(
    await runP4(
      ['unshelve', '-f', '-s', String(changelist), '-c', String(changelist), ...depotPaths],
      { cwd }
    )
  )
}

/** Deletes the shelf, reverts every opened file in the changelist, then deletes the changelist. */
export async function deleteChangelistWithFiles(
  cwd: string,
  changelist: number
): Promise<PerforceOperationResult> {
  const id = String(changelist)
  const opened = await runP4(
    ['-ztag', 'fstat', '-Ro', '-e', id, '-T', 'clientFile,action', '//...'],
    {
      cwd
    }
  )
  // Why: a failed listing would let the revert below leave this changelist's adds on disk.
  if (opened.code !== 0 && !/not opened|no such file/i.test(opened.stderr)) {
    return toResult(opened)
  }
  const added = parseTaggedOutput(opened.stdout)
    .filter((record) => record.action === 'add' || record.action === 'branch')
    .map((record) => toRelativePath(cwd, record.clientFile))
  // Why before the revert: a linked folder that leads outside must stop the delete before anything changes.
  // Adds outside `cwd` stay on disk, as a plain revert leaves them.
  const deletable: string[] = []
  for (const file of added) {
    const absolute = file ? await resolveDeletableInWorkspace(cwd, file) : null
    if (absolute) {
      deletable.push(absolute)
    }
  }
  // Why before the shelf: p4 refuses to delete a changelist with linked jobs, so find them first.
  const fixes = await runP4(['-ztag', 'fixes', '-c', id], { cwd })
  if (fixes.code !== 0) {
    return toResult(fixes)
  }
  const jobs = parseTaggedOutput(fixes.stdout)
    .map((record) => record.Job ?? '')
    .filter(Boolean)
  if (jobs.length > 0) {
    return {
      success: false,
      output: '',
      error: `Changelist ${id} has linked jobs (${jobs.join(', ')}). Unlink them with p4 fix -d, then delete it.`
    }
  }
  // Why after the checks above: a refused delete must keep the shelf. It goes before the changelist,
  // which p4 refuses to delete while it has one; no shelf is not an error.
  const unshelved = await runP4(['shelve', '-d', '-c', id], { cwd })
  // Why: a shelf that survives would fail the final delete after the files were already reverted.
  if (unshelved.code !== 0 && !/no shelved files/i.test(unshelved.stderr)) {
    return toResult(unshelved)
  }
  const reverted = await runP4(['revert', '-c', id, '//...'], { cwd })
  // Why: "no file(s) to revert" is a non-zero exit for an already-empty changelist.
  if (reverted.code !== 0 && !/not opened|no file/i.test(reverted.stderr)) {
    return toResult(reverted)
  }
  for (const file of deletable) {
    await rm(file, { force: true })
  }
  return toResult(await runP4(['change', '-d', id], { cwd }))
}

export async function deleteShelf(
  cwd: string,
  changelist: number
): Promise<PerforceOperationResult> {
  return toResult(await runP4(['shelve', '-d', '-c', String(changelist)], { cwd }))
}
