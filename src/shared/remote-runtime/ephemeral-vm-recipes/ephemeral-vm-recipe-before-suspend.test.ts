import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { removeTempDirs } from '../../testing/remove-temp-dirs.test-support'
import type { OrcaVmRecipe } from '../../workspace-setup/orca-yaml-hook-types'
import { parseOrcaYaml } from '../../workspace-setup/orca-yaml'
import { getVmRecipeTrustContent } from '../../workspace-setup/hooks/orca-hook-vm-recipe-config'
import {
  getEphemeralVmRuntimeBeforeSuspendStorePath,
  getEphemeralVmRuntimeFeatureStorePath,
  parseEphemeralVmRuntimeFeatureStoreJson
} from '../ephemeral-vm-store/ephemeral-vm-runtime-feature-store'
import {
  getEphemeralVmRuntimeStorePath,
  listEphemeralVmRuntimes,
  removeEphemeralVmRuntime,
  upsertEphemeralVmRuntime
} from '../ephemeral-vm-store/ephemeral-vm-runtime-store'
import { listEphemeralVmRuntimesAsync } from '../ephemeral-vm-store/ephemeral-vm-runtime-store-async'
import { doctorEphemeralVmRecipe } from './ephemeral-vm-recipe-doctor'
import {
  getEphemeralVmRecipeTimeoutSeconds,
  parseEphemeralVmRecipeTimeoutSeconds
} from './ephemeral-vm-recipe-timeouts'
import { runEphemeralVmRecipeBeforeSuspend } from './ephemeral-vm-recipe-before-suspend'
import { runRecipeCommand } from './ephemeral-vm-recipe-process'

const tempDirs: string[] = []

function makeTempDir(prefix = 'orca-before-suspend-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeScript(repoPath: string, name: string, body: string): string {
  const scriptPath = join(repoPath, name)
  writeFileSync(scriptPath, body, 'utf8')
  if (process.platform !== 'win32') {
    chmodSync(scriptPath, 0o755)
  }
  return `./${name}`
}

function writeNodeScriptCommand(repoPath: string, name: string, source: string): string {
  const scriptPath = join(repoPath, name)
  writeFileSync(scriptPath, source, 'utf8')
  return `${JSON.stringify(process.execPath)} ${JSON.stringify(scriptPath)}`
}

afterEach(async () => {
  await removeTempDirs(tempDirs.splice(0))
})

describe('VM recipe beforeSuspend schema, trust, timeouts, doctor, and store rollback', () => {
  it('parses valid beforeSuspend and timeoutSeconds.beforeSuspend and includes beforeSuspend in trust content', () => {
    const hooks = parseOrcaYaml(`
environmentRecipes:
  - id: potato
    name: Good Potato
    create: ./create.sh
    beforeSuspend: ./before-suspend.sh
    suspend: ./suspend.sh
    resume: ./resume.sh
    destroy: ./destroy.sh
    timeoutSeconds:
      create: 600
      beforeSuspend: 45
`)
    expect(hooks?.environmentRecipeDiagnostics).toBeUndefined()
    expect(hooks?.environmentRecipes).toEqual([
      {
        id: 'potato',
        name: 'Good Potato',
        create: './create.sh',
        beforeSuspend: './before-suspend.sh',
        suspend: './suspend.sh',
        resume: './resume.sh',
        destroy: './destroy.sh',
        timeoutSeconds: { create: 600, beforeSuspend: 45 }
      }
    ])
    expect(getVmRecipeTrustContent(hooks)).toContain('beforeSuspend: ./before-suspend.sh')
  })

  it('rejects malformed beforeSuspend and out-of-range timeoutSeconds.beforeSuspend cleanly', () => {
    const badCommand = parseOrcaYaml(`
environmentRecipes:
  - id: bad-hook
    name: Bad Hook
    create: ./create.sh
    beforeSuspend: ""
    suspend: ./suspend.sh
    resume: ./resume.sh
`)
    expect(badCommand?.environmentRecipes).toBeUndefined()
    expect(badCommand?.environmentRecipeDiagnostics).toEqual([
      expect.objectContaining({ recipeId: 'bad-hook', field: 'beforeSuspend' })
    ])

    expect(parseEphemeralVmRecipeTimeoutSeconds({ beforeSuspend: 301 })).toEqual({
      ok: false,
      message: 'timeoutSeconds.beforeSuspend must be a whole number of seconds from 1 to 300.'
    })
    expect(parseEphemeralVmRecipeTimeoutSeconds(1800)).toEqual({
      ok: true,
      timeoutSeconds: {
        create: 1800,
        beforeSuspend: 300,
        suspend: 1800,
        resume: 1800,
        destroy: 1800
      }
    })
  })

  it('validates beforeSuspend paths in doctor and defaults beforeSuspend timeout to 30s', () => {
    const repoPath = makeTempDir()
    const create = writeScript(repoPath, 'create.sh', '#!/bin/sh\nexit 0\n')
    const beforeSuspend = writeScript(repoPath, 'before-suspend.sh', '#!/bin/sh\nexit 0\n')
    const suspend = writeScript(repoPath, 'suspend.sh', '#!/bin/sh\nexit 0\n')
    const resume = writeScript(repoPath, 'resume.sh', '#!/bin/sh\nexit 0\n')
    const destroy = writeScript(repoPath, 'destroy.sh', '#!/bin/sh\nexit 0\n')
    const recipe: OrcaVmRecipe = {
      id: 'potato',
      name: 'Good Potato',
      create,
      beforeSuspend,
      suspend,
      resume,
      destroy
    }

    expect(getEphemeralVmRecipeTimeoutSeconds(recipe, 'beforeSuspend')).toBe(30)

    const okResult = doctorEphemeralVmRecipe({
      repoPath,
      recipeId: 'potato',
      recipes: [recipe],
      localExecutionSupported: true
    })
    expect(okResult.ok).toBe(true)
    expect(okResult.checks).toContainEqual(
      expect.objectContaining({ id: 'recipe.beforeSuspend', status: 'pass' })
    )

    const missingResult = doctorEphemeralVmRecipe({
      repoPath,
      recipeId: 'potato',
      recipes: [{ ...recipe, beforeSuspend: './missing-check.sh' }],
      localExecutionSupported: true
    })
    expect(missingResult.ok).toBe(false)
    expect(missingResult.checks).toContainEqual(
      expect.objectContaining({ id: 'recipe.beforeSuspend', status: 'fail' })
    )
  })

  it('persists beforeSuspend in a rollback-safe sidecar without breaking strict checkout feature entries', async () => {
    const userDataPath = makeTempDir('orca-vm-store-')
    upsertEphemeralVmRuntime(userDataPath, {
      id: 'vm-rollback-1',
      recipeId: 'potato',
      recipe: {
        id: 'potato',
        name: 'Good Potato',
        create: './create.sh',
        checkoutMode: 'provisioned-root',
        beforeSuspend: './before-suspend.sh',
        suspend: './suspend.sh',
        resume: './resume.sh',
        destroy: './destroy.sh'
      },
      status: 'running',
      cleanupStatus: 'not_started',
      createdAt: 1_000,
      updatedAt: 1_000,
      recipeResult: {
        schemaVersion: 2,
        checkoutMode: 'provisioned-root',
        connection: {
          type: 'ssh',
          projectRoot: '/workspace/potato',
          target: { label: 'Potato', host: 'potato.example.com', port: 22, username: 'dev' }
        }
      }
    })

    const rawPrimary = readFileSync(getEphemeralVmRuntimeStorePath(userDataPath), 'utf8')
    expect(rawPrimary).not.toContain('beforeSuspend')

    // Merge-base rollback reader schema: strict checkout-only feature entries must parse cleanly.
    const MergeBaseFeatureEntrySchema = z
      .object({
        id: z.string().min(1),
        recipeId: z.string().min(1),
        createdAt: z.number().finite(),
        recipeCheckoutMode: z.enum(['orca-worktree', 'provisioned-root']).optional(),
        resultCheckoutMode: z.literal('provisioned-root').optional()
      })
      .strict()
    const rawCheckoutFeatures = readFileSync(
      getEphemeralVmRuntimeFeatureStorePath(userDataPath),
      'utf8'
    )
    expect(rawCheckoutFeatures).not.toContain('recipeBeforeSuspend')
    expect(rawCheckoutFeatures).not.toContain('beforeSuspend')
    const parsedCheckoutStore = JSON.parse(rawCheckoutFeatures)
    expect(parsedCheckoutStore.records).toHaveLength(1)
    expect(MergeBaseFeatureEntrySchema.parse(parsedCheckoutStore.records[0])).toEqual({
      id: 'vm-rollback-1',
      recipeId: 'potato',
      createdAt: 1_000,
      recipeCheckoutMode: 'provisioned-root',
      resultCheckoutMode: 'provisioned-root'
    })
    expect(parseEphemeralVmRuntimeFeatureStoreJson(rawCheckoutFeatures)).toHaveLength(1)

    // Current sync and async readers restore both checkoutMode and beforeSuspend.
    const syncLoaded = listEphemeralVmRuntimes(userDataPath)[0]
    expect(syncLoaded?.recipe?.checkoutMode).toBe('provisioned-root')
    expect(syncLoaded?.recipe?.beforeSuspend).toBe('./before-suspend.sh')
    const asyncLoaded = (await listEphemeralVmRuntimesAsync(userDataPath))[0]
    expect(asyncLoaded?.recipe?.checkoutMode).toBe('provisioned-root')
    expect(asyncLoaded?.recipe?.beforeSuspend).toBe('./before-suspend.sh')

    // Dedicated beforeSuspend sidecar stores only beforeSuspend metadata and prunes on removal.
    const beforeSuspendPath = getEphemeralVmRuntimeBeforeSuspendStorePath(userDataPath)
    expect(JSON.parse(readFileSync(beforeSuspendPath, 'utf8'))).toEqual({
      version: 1,
      records: [
        {
          id: 'vm-rollback-1',
          recipeId: 'potato',
          createdAt: 1_000,
          recipeBeforeSuspend: './before-suspend.sh'
        }
      ]
    })

    // Removing the runtime prunes its beforeSuspend record cleanly.
    removeEphemeralVmRuntime(userDataPath, 'vm-rollback-1')
    expect(JSON.parse(readFileSync(beforeSuspendPath, 'utf8'))).toEqual({
      version: 1,
      records: []
    })
    expect(listEphemeralVmRuntimes(userDataPath)).toEqual([])
    expect(await listEphemeralVmRuntimesAsync(userDataPath)).toEqual([])
  })
})

describe('runEphemeralVmRecipeBeforeSuspend execution', () => {
  it('skips cleanly when recipe omits beforeSuspend', async () => {
    const repoPath = makeTempDir()
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'plain', name: 'Plain', create: './create.sh' },
      repoPath,
      context: { recipeId: 'plain', instanceId: 'vm-1', repoPath }
    })
    expect(result).toMatchObject({ ok: true, skipped: true })
  })

  it('passes ORCA_VM_MODE=beforeSuspend and lifecycle JSON on stdin and succeeds on exit 0', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'allow.mjs',
      [
        'let stdin = ""',
        'process.stdin.on("data", (chunk) => { stdin += chunk })',
        'process.stdin.on("end", () => {',
        '  const payload = JSON.parse(stdin)',
        '  if (process.env.ORCA_VM_MODE !== "beforeSuspend" || payload.mode !== "beforeSuspend" || payload.instanceId !== "vm-42") {',
        '    console.error("unexpected mode or payload")',
        '    process.exit(2)',
        '  }',
        '  process.stdout.write(JSON.stringify({ allow: true }))',
        '})'
      ].join('\n')
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', workspaceId: 'ws-1', repoPath }
    })
    expect(result).toMatchObject({ ok: true, skipped: false, exitCode: 0 })
  })

  it('refuses on non-zero exit and sanitizes ANSI, secrets, and control characters from stderr', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'refuse-stderr.mjs',
      [
        'process.stderr.write("\\x1b[31mBuild running\\x1b[0m\\nwith orca://pair?code=SECRET123 and {\\"token\\":\\"ghp_secret\\"}")',
        'process.exit(1)'
      ].join('\n')
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result.ok).toBe(false)
    expect(result.errorCode).toBe('beforeSuspendRefused')
    expect(result.error).toContain('Build running')
    expect(result.error).not.toContain('\x1b')
    expect(result.error).not.toContain('SECRET123')
    expect(result.error).not.toContain('ghp_secret')
    expect(result.error).toContain('[redacted]')
  })

  it('refuses on exit 0 when structured stdout returns allow: false with reason', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'refuse-json.mjs',
      'process.stdout.write(JSON.stringify({ allow: false, reason: "Foreground pytest still active" }))'
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused',
      error: 'Before-suspend check refused sleep: Foreground pytest still active'
    })
  })

  it('allows sleep on exit 0 with empty stdout', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(repoPath, 'empty-allow.mjs', '')
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({ ok: true, skipped: false, exitCode: 0 })
  })

  it('refuses sleep on exit 0 when structured JSON exceeds nesting limits', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'deep-refuse.mjs',
      'process.stdout.write(`{"allow":false,"details":${"[".repeat(32)}${"]".repeat(32)}}`)'
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused'
    })
  })

  it('refuses sleep on exit 0 when stdout is malformed JSON object text', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'bad-json.mjs',
      'process.stdout.write("{bad json}")'
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused'
    })
  })

  it('tracks stdoutTruncated on runRecipeCommand only when stdout exceeds maxCaptureBytes', async () => {
    const repoPath = makeTempDir()
    const bounded = await runRecipeCommand({
      command: writeNodeScriptCommand(repoPath, 'exact.mjs', 'process.stdout.write("abcdefgh")'),
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath },
      mode: 'beforeSuspend',
      resultSchemaVersion: 1,
      maxCaptureBytes: 8
    })
    expect(bounded.stdout).toBe('abcdefgh')
    expect(bounded.stdoutTruncated).toBeUndefined()

    const truncated = await runRecipeCommand({
      command: writeNodeScriptCommand(repoPath, 'over.mjs', 'process.stdout.write("abcdefghi")'),
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath },
      mode: 'beforeSuspend',
      resultSchemaVersion: 1,
      maxCaptureBytes: 8
    })
    expect(truncated.stdout).toBe('bcdefghi')
    expect(truncated.stdoutTruncated).toBe(true)
  })

  it('refuses sleep on exit 0 when a >1 MiB refusal reply is truncated past its opening brace', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(
      repoPath,
      'oversized-refuse.mjs',
      'process.stdout.write(JSON.stringify({ allow: false, details: "x".repeat(1024 * 1024 + 64) }))'
    )
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: { id: 'potato', name: 'Potato', create: './create.sh', beforeSuspend: command },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendRefused'
    })
  })

  it('terminates a hanging beforeSuspend process after timeoutSeconds.beforeSuspend and returns a timeout failure', async () => {
    const repoPath = makeTempDir()
    const command = writeNodeScriptCommand(repoPath, 'hang.mjs', 'setInterval(() => {}, 1000)')
    const result = await runEphemeralVmRecipeBeforeSuspend({
      recipe: {
        id: 'potato',
        name: 'Potato',
        create: './create.sh',
        beforeSuspend: command,
        timeoutSeconds: { beforeSuspend: 1 }
      },
      repoPath,
      context: { recipeId: 'potato', instanceId: 'vm-42', repoPath }
    })
    expect(result).toMatchObject({
      ok: false,
      skipped: false,
      errorCode: 'beforeSuspendTimedOut',
      error:
        'The recipe beforeSuspend check did not finish within 1s, so Orca kept the workspace running.'
    })
  })
})
