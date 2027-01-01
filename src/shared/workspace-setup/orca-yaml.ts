import type { ORCA_YAML_TOP_LEVEL_KEYS } from './orca-yaml-top-level-keys'
import { parseDocument } from 'yaml'
import { isOrcaYamlConversionWithinLimit } from './orca-yaml-merge-expansion'
import {
  SETUP_AGENT_STARTUP_POLICIES,
  type OrcaHooks,
  type OrcaVmRecipe,
  type OrcaVmRecipeDiagnostic
} from './orca-yaml-hook-types'
import {
  normalizeDefaultTabs,
  normalizeProjectCommands,
  normalizeSecretDeclarations
} from './orca-yaml-project-fields'
import {
  isOrcaYamlFieldWithinLimit,
  isOrcaYamlTextWithinLimit,
  MAX_ORCA_YAML_ALIAS_COUNT,
  MAX_ORCA_YAML_COLLECTION_ENTRIES
} from './orca-yaml-file-limit'
import { parseEphemeralVmRecipeTimeoutSeconds } from '../remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-timeouts'
import { parseRecipePassEnv } from '../remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-env'
import { asPlainRecord } from '../validation/plain-record'

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== 'string' || !isOrcaYamlFieldWithinLimit(value)) {
    return undefined
  }
  const trimmed = value.trim()
  return trimmed || undefined
}

type OrcaYamlTopLevel = Partial<Record<(typeof ORCA_YAML_TOP_LEVEL_KEYS)[number], unknown>>

export const ORCA_VM_RECIPE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/
export const ORCA_VM_RECIPE_ID_RULE =
  'Use 1-64 lowercase letters, numbers, dots, underscores, or hyphens, starting with a letter or number.'

// Bound work requested by one repository file.
const MAX_SHARED_DIRECTORIES = 100

/** Normalize safe repo-relative paths. Reject internal ./ rather than collapsing it: Git reports the collapsed path,
 * so stored comparisons would miss and symlinks would appear permanently untracked. */
function normalizeSharedDirectories(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return []
  }

  const seen = new Set<string>()
  for (const entry of value.slice(0, MAX_SHARED_DIRECTORIES)) {
    const raw = asTrimmedString(entry)
    if (!raw) {
      continue
    }
    const normalized = raw.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
    const segments = normalized.split('/')
    if (
      !normalized ||
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      segments.includes('..') ||
      segments.includes('.') ||
      segments.includes('') ||
      segments.includes('.git')
    ) {
      continue
    }
    seen.add(normalized)
  }
  return Array.from(seen)
}

type VmRecipeParseResult = {
  recipes: OrcaVmRecipe[]
  diagnostics: OrcaVmRecipeDiagnostic[]
}

function normalizeVmRecipes(value: unknown): VmRecipeParseResult {
  const diagnostics: OrcaVmRecipeDiagnostic[] = []
  if (!Array.isArray(value)) {
    return { recipes: [], diagnostics }
  }
  if (value.length > MAX_ORCA_YAML_COLLECTION_ENTRIES) {
    return {
      recipes: [],
      diagnostics: [
        {
          index: MAX_ORCA_YAML_COLLECTION_ENTRIES,
          message: `At most ${MAX_ORCA_YAML_COLLECTION_ENTRIES} environment recipes are supported.`
        }
      ]
    }
  }

  const seenIds = new Set<string>()
  const recipes = value
    .map((entry, index) => {
      const record = asPlainRecord(entry)
      if (!record) {
        diagnostics.push({
          index,
          message: 'Recipe entry must be a mapping.'
        })
        return null
      }
      const id = asTrimmedString(record.id)
      const name = asTrimmedString(record.name)
      const create = asTrimmedString(record.create) ?? asTrimmedString(record.command)
      if (!id) {
        diagnostics.push({ index, field: 'id', message: 'Recipe id is required.' })
        return null
      }
      if (!ORCA_VM_RECIPE_ID_PATTERN.test(id)) {
        diagnostics.push({
          index,
          recipeId: id,
          field: 'id',
          message: `Invalid recipe id "${id}". ${ORCA_VM_RECIPE_ID_RULE}`
        })
        return null
      }
      if (seenIds.has(id)) {
        diagnostics.push({
          index,
          recipeId: id,
          field: 'id',
          message: `Duplicate recipe id "${id}". Recipe ids must be unique.`
        })
        return null
      }
      if (!name) {
        diagnostics.push({
          index,
          recipeId: id,
          field: 'name',
          message: `Recipe "${id}" is missing name.`
        })
        return null
      }
      if (!create) {
        diagnostics.push({
          index,
          recipeId: id,
          field: 'create',
          message: `Recipe "${id}" is missing create.`
        })
        return null
      }
      seenIds.add(id)
      const description = asTrimmedString(record.description)
      const checkoutMode = asTrimmedString(record.checkoutMode)
      if (checkoutMode && checkoutMode !== 'orca-worktree' && checkoutMode !== 'provisioned-root') {
        diagnostics.push({
          index,
          recipeId: id,
          field: 'checkoutMode',
          message: `Recipe "${id}" checkoutMode must be "orca-worktree" or "provisioned-root".`
        })
        return null
      }
      let beforeSuspend: string | undefined
      if (record.beforeSuspend !== undefined && record.beforeSuspend !== null) {
        const parsedBeforeSuspend =
          typeof record.beforeSuspend === 'string' && !record.beforeSuspend.includes('\0')
            ? asTrimmedString(record.beforeSuspend)
            : undefined
        if (!parsedBeforeSuspend) {
          diagnostics.push({
            index,
            recipeId: id,
            field: 'beforeSuspend',
            message: `Recipe "${id}" beforeSuspend must be a non-empty command string.`
          })
          return null
        }
        beforeSuspend = parsedBeforeSuspend
      }
      const suspend = asTrimmedString(record.suspend)
      const resume = asTrimmedString(record.resume)
      const destroyValue = asTrimmedString(record.destroy) ?? asTrimmedString(record.cleanup)
      const destroyDisabled = destroyValue === 'none'
      const timeouts = parseEphemeralVmRecipeTimeoutSeconds(record.timeoutSeconds)
      if (!timeouts.ok) {
        // A bad limit should not hide the recipe; its steps stay unlimited.
        diagnostics.push({
          index,
          recipeId: id,
          field: 'timeoutSeconds',
          message: `Recipe "${id}" ${timeouts.message} Steps keep no time limit.`
        })
      }
      const parsedPassEnv =
        record.passEnv === undefined ? undefined : parseRecipePassEnv(record.passEnv)
      if (parsedPassEnv === null) {
        // Why: a typo must not widen the environment back to everything, and dropping the recipe
        // would let a same-id plugin recipe or a stored snapshot run with the full environment.
        diagnostics.push({
          index,
          recipeId: id,
          field: 'passEnv',
          message: `Recipe "${id}" passEnv must be a list of environment variable names (a trailing * matches a prefix). Scripts only receive basic variables until it is fixed.`
        })
      }
      const passEnv = parsedPassEnv === null ? [] : parsedPassEnv
      return {
        id,
        name,
        create,
        ...(checkoutMode ? { checkoutMode } : {}),
        ...(description ? { description } : {}),
        ...(beforeSuspend ? { beforeSuspend } : {}),
        ...(suspend ? { suspend } : {}),
        ...(resume ? { resume } : {}),
        ...(destroyValue && !destroyDisabled ? { destroy: destroyValue } : {}),
        ...(destroyDisabled ? { destroyDisabled: true } : {}),
        ...(timeouts.ok && timeouts.timeoutSeconds
          ? { timeoutSeconds: timeouts.timeoutSeconds }
          : {}),
        ...(passEnv ? { passEnv } : {})
      }
    })
    .filter((entry): entry is OrcaVmRecipe => entry !== null)
  return { recipes, diagnostics }
}

export function parseOrcaYaml(content: string): OrcaHooks | null {
  return parseOrcaYamlFile(content) ?? null
}

// A parse failure can be a partially written file. A valid file without hooks can stay cached.
export function parseOrcaYamlFile(content: string): OrcaHooks | null | undefined {
  if (!isOrcaYamlTextWithinLimit(content)) {
    return undefined
  }

  let root: unknown
  try {
    const document = parseDocument(content, {
      keepSourceTokens: false,
      merge: true,
      logLevel: 'silent',
      prettyErrors: false,
      // isOrcaYamlConversionWithinLimit finds duplicates, in less time.
      uniqueKeys: false
    })
    if (document.errors.length > 0 || !isOrcaYamlConversionWithinLimit(document)) {
      return undefined
    }
    root = document.toJS({ maxAliasCount: MAX_ORCA_YAML_ALIAS_COUNT })
  } catch {
    return undefined
  }

  const record: OrcaYamlTopLevel | null = asPlainRecord(root)
  if (!record) {
    return null
  }

  const scriptsRecord = asPlainRecord(record.scripts)
  const setup = scriptsRecord ? asTrimmedString(scriptsRecord.setup) : undefined
  const initialize = scriptsRecord ? asTrimmedString(scriptsRecord.initialize) : undefined
  const refresh = scriptsRecord ? asTrimmedString(scriptsRecord.refresh) : undefined
  const archive = scriptsRecord ? asTrimmedString(scriptsRecord.archive) : undefined
  const setupAgentStartupPolicy = SETUP_AGENT_STARTUP_POLICIES.find(
    (policy) => policy === record.setupAgentStartupPolicy
  )
  const issueCommand = asTrimmedString(record.issueCommand)
  const defaultTabs = normalizeDefaultTabs(record.defaultTabs)
  const commands = normalizeProjectCommands(record.commands)
  const secrets = normalizeSecretDeclarations(record.secrets)
  const environmentRecipeParse = normalizeVmRecipes(record.environmentRecipes)
  const environmentRecipes = environmentRecipeParse.recipes
  const environmentRecipeDiagnostics = environmentRecipeParse.diagnostics
  const worktreeRecord = asPlainRecord(record.worktree)
  const sharedDirectories = worktreeRecord
    ? normalizeSharedDirectories(worktreeRecord.sharedDirectories)
    : []
  const worktreeInclude = worktreeRecord ? normalizeSharedDirectories(worktreeRecord.include) : []

  if (
    !setup &&
    !initialize &&
    !refresh &&
    !archive &&
    !issueCommand &&
    !setupAgentStartupPolicy &&
    defaultTabs.length === 0 &&
    commands.length === 0 &&
    secrets.length === 0 &&
    environmentRecipes.length === 0 &&
    environmentRecipeDiagnostics.length === 0 &&
    sharedDirectories.length === 0 &&
    worktreeInclude.length === 0
  ) {
    return null
  }

  return {
    scripts: {
      ...(setup ? { setup } : {}),
      ...(initialize ? { initialize } : {}),
      ...(refresh ? { refresh } : {}),
      ...(archive ? { archive } : {})
    },
    ...(setupAgentStartupPolicy ? { setupAgentStartupPolicy } : {}),
    ...(issueCommand ? { issueCommand } : {}),
    ...(defaultTabs.length > 0 ? { defaultTabs } : {}),
    ...(commands.length > 0 ? { commands } : {}),
    ...(secrets.length > 0 ? { secrets } : {}),
    ...(environmentRecipes.length > 0 ? { environmentRecipes } : {}),
    ...(environmentRecipeDiagnostics.length > 0 ? { environmentRecipeDiagnostics } : {}),
    ...(sharedDirectories.length > 0 || worktreeInclude.length > 0
      ? {
          worktree: {
            ...(sharedDirectories.length > 0 ? { sharedDirectories } : {}),
            ...(worktreeInclude.length > 0 ? { include: worktreeInclude } : {})
          }
        }
      : {})
  }
}
