import { build, type BuildOptions } from 'esbuild'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const repoRoot = resolve(__dirname, '../..')

// One IIFE of a mobile fixture, built with the page build's own options so it renders as the page does.
export async function bundleMobilePageFixture(fixture: string): Promise<string> {
  const pageBuild = resolve(
    repoRoot,
    'config/scripts/build/mobile-web-app/build-mobile-web-app-bundle.mjs'
  )
  const { mobileWebAppBuildOptions } = await import(pathToFileURL(pageBuild).href)
  const base: BuildOptions = mobileWebAppBuildOptions([])
  const bundle = await build({
    ...base,
    entryPoints: [resolve(repoRoot, fixture)],
    format: 'iife',
    splitting: false,
    write: false,
    plugins: base.plugins?.filter((plugin) => plugin.name !== 'orca-route-manifest'),
    // Inline assets: the page is set from a string, so there is no server to fetch emitted files.
    loader: {
      ...base.loader,
      '.png': 'dataurl',
      '.jpg': 'dataurl',
      '.jpeg': 'dataurl',
      '.gif': 'dataurl',
      '.webp': 'dataurl',
      '.svg': 'dataurl',
      '.woff2': 'dataurl'
    },
    logLevel: 'warning'
  })
  const script = bundle.outputFiles.find((file) => file.path.endsWith('.js'))
  if (!script) {
    throw new Error(`No script bundled for ${fixture}`)
  }
  return script.text
}
