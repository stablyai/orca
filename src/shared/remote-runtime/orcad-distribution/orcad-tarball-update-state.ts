import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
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

export function orcadUpdateStatePath(installRoot: string): string {
  return join(installRoot, ORCAD_TARBALL_UPDATE_STATE_FILE)
}

export function parseOrcadUpdateState(value: unknown): OrcadTarballUpdateState | null {
  if (!value || typeof value !== 'object') {
    return null
  }
  const raw = value as Record<string, unknown>
  if (
    raw.schemaVersion !== 1 ||
    typeof raw.fromVersion !== 'string' ||
    !isSafeOrcadReleaseVersion(raw.fromVersion) ||
    typeof raw.targetVersion !== 'string' ||
    !isSafeOrcadReleaseVersion(raw.targetVersion) ||
    typeof raw.previousRelease !== 'string' ||
    !isValidOrcadReleaseRelativeTarget(raw.previousRelease) ||
    typeof raw.targetRelease !== 'string' ||
    !isValidOrcadReleaseRelativeTarget(raw.targetRelease)
  ) {
    return null
  }
  if (raw.phase === 'pending-health') {
    if (
      typeof raw.attempts !== 'number' ||
      !Number.isInteger(raw.attempts) ||
      raw.attempts < 0 ||
      typeof raw.requestedAtMs !== 'number' ||
      !Number.isFinite(raw.requestedAtMs)
    ) {
      return null
    }
    return {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: raw.fromVersion,
      targetVersion: raw.targetVersion,
      previousRelease: raw.previousRelease,
      targetRelease: raw.targetRelease,
      attempts: raw.attempts,
      requestedAtMs: raw.requestedAtMs
    }
  }
  if (raw.phase === 'rolled-back') {
    if (
      typeof raw.reason !== 'string' ||
      raw.reason.length === 0 ||
      typeof raw.rolledBackAtMs !== 'number' ||
      !Number.isFinite(raw.rolledBackAtMs)
    ) {
      return null
    }
    return {
      schemaVersion: 1,
      phase: 'rolled-back',
      fromVersion: raw.fromVersion,
      targetVersion: raw.targetVersion,
      previousRelease: raw.previousRelease,
      targetRelease: raw.targetRelease,
      reason: raw.reason,
      rolledBackAtMs: raw.rolledBackAtMs
    }
  }
  return null
}

export function readOrcadUpdateStateSync(installRoot: string): OrcadTarballUpdateState | null {
  try {
    return parseOrcadUpdateState(
      JSON.parse(readFileSync(orcadUpdateStatePath(installRoot), 'utf8'))
    )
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
