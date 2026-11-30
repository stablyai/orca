import { randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  isSafeOrcadReleaseVersion,
  isValidOrcadReleaseRelativeTarget,
  switchOrcadCurrentRelease
} from './orcad-tarball-layout'

export const ORCAD_TARBALL_UPDATE_STATE_FILE = '.orcad-update-state.json'

export type OrcadPendingHealthUpdateState = {
  schemaVersion: 1
  phase: 'pending-health'
  fromVersion: string
  targetVersion: string
  previousRelease: string
  targetRelease: string
  attempts: number
  attemptPid?: number | null
  requestedAtMs: number
}

export type OrcadRolledBackUpdateState = {
  schemaVersion: 1
  phase: 'rolled-back'
  fromVersion: string
  targetVersion: string
  previousRelease: string
  targetRelease: string
  reason: string
  rolledBackAtMs: number
}

export type OrcadTarballUpdateState = OrcadPendingHealthUpdateState | OrcadRolledBackUpdateState

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function orcadUpdateStatePath(installRoot: string): string {
  return join(installRoot, ORCAD_TARBALL_UPDATE_STATE_FILE)
}

export function parseOrcadUpdateState(value: unknown): OrcadTarballUpdateState | null {
  if (!isRecord(value)) {
    return null
  }
  if (
    value.schemaVersion !== 1 ||
    typeof value.fromVersion !== 'string' ||
    !isSafeOrcadReleaseVersion(value.fromVersion) ||
    typeof value.targetVersion !== 'string' ||
    !isSafeOrcadReleaseVersion(value.targetVersion) ||
    typeof value.previousRelease !== 'string' ||
    !isValidOrcadReleaseRelativeTarget(value.previousRelease) ||
    typeof value.targetRelease !== 'string' ||
    !isValidOrcadReleaseRelativeTarget(value.targetRelease)
  ) {
    return null
  }
  if (value.phase === 'pending-health') {
    if (
      typeof value.attempts !== 'number' ||
      !Number.isInteger(value.attempts) ||
      value.attempts < 0 ||
      typeof value.requestedAtMs !== 'number' ||
      !Number.isFinite(value.requestedAtMs)
    ) {
      return null
    }
    let attemptPid: number | null | undefined
    if (value.attemptPid === undefined || value.attemptPid === null) {
      attemptPid = value.attemptPid
    } else if (
      typeof value.attemptPid === 'number' &&
      Number.isSafeInteger(value.attemptPid) &&
      value.attemptPid > 0
    ) {
      attemptPid = value.attemptPid
    } else {
      return null
    }
    return {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: value.fromVersion,
      targetVersion: value.targetVersion,
      previousRelease: value.previousRelease,
      targetRelease: value.targetRelease,
      attempts: value.attempts,
      ...(attemptPid !== undefined ? { attemptPid } : {}),
      requestedAtMs: value.requestedAtMs
    }
  }
  if (value.phase === 'rolled-back') {
    if (
      typeof value.reason !== 'string' ||
      value.reason.length === 0 ||
      typeof value.rolledBackAtMs !== 'number' ||
      !Number.isFinite(value.rolledBackAtMs)
    ) {
      return null
    }
    return {
      schemaVersion: 1,
      phase: 'rolled-back',
      fromVersion: value.fromVersion,
      targetVersion: value.targetVersion,
      previousRelease: value.previousRelease,
      targetRelease: value.targetRelease,
      reason: value.reason,
      rolledBackAtMs: value.rolledBackAtMs
    }
  }
  return null
}

export async function readOrcadUpdateState(
  installRoot: string
): Promise<OrcadTarballUpdateState | null> {
  try {
    const content = await readFile(orcadUpdateStatePath(installRoot), 'utf8')
    return parseOrcadUpdateState(JSON.parse(content))
  } catch {
    return null
  }
}

export async function writeOrcadUpdateState(
  installRoot: string,
  state: OrcadTarballUpdateState
): Promise<void> {
  const path = orcadUpdateStatePath(installRoot)
  const temporaryPath = `${path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
  try {
    await writeFile(temporaryPath, JSON.stringify(state), { mode: 0o600 })
    await rename(temporaryPath, path)
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => undefined)
    throw error
  }
}

export async function clearOrcadUpdateState(installRoot: string): Promise<void> {
  await rm(orcadUpdateStatePath(installRoot), { force: true }).catch(() => undefined)
}

/** Switch `current` back to the previous release and record the rollback reason for operators and clients. */
export async function rollbackOrcadPendingUpdate(
  installRoot: string,
  state: OrcadPendingHealthUpdateState,
  reason: string
): Promise<OrcadRolledBackUpdateState> {
  await switchOrcadCurrentRelease(installRoot, state.previousRelease)
  const rolledBack: OrcadRolledBackUpdateState = {
    schemaVersion: 1,
    phase: 'rolled-back',
    fromVersion: state.fromVersion,
    targetVersion: state.targetVersion,
    previousRelease: state.previousRelease,
    targetRelease: state.targetRelease,
    reason,
    rolledBackAtMs: Date.now()
  }
  await writeOrcadUpdateState(installRoot, rolledBack)
  return rolledBack
}
