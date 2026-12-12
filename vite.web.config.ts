import { markdownParserAliases } from './config/build-plugins/markdown-parser-exports'
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { createKatexWoff2OnlyPlugin } from './config/build-plugins/katex-woff2-only'
import { createMinifyLocaleJsonPlugin } from './config/build-plugins/minify-locale-json'
import { createPdfjsViewerAssetsPlugin } from './config/build-plugins/pdfjs-viewer-assets'
import { createInlinedWasmAssetsPlugin } from './config/build-plugins/inlined-wasm-assets'
import { createPierreHighlightsCoreAliasPlugin } from './config/build-plugins/pierre-highlights-core-alias'
import { createPierreDiffsShikiStubPlugin } from './config/build-plugins/pierre-diffs-shiki-stub'
import { createViteCacheRetentionPlugin } from './config/build-plugins/vite-cache-retention'
import {
  ignoreIneffectiveDynamicImport,
  RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB
} from './config/build-plugins/rollup-warning-filter'
import { reactPluginOptions } from './config/build-plugins/react-compiler'
import {
  createDarkBuildMarkerPlugin,
  darkBuildDefinesWithFold,
  layoutOwnerSwitchFoldPlugins
} from './config/build-plugins/layout-owner-switch-fold'
import { resolveBuildSourceCommit } from './config/scripts/build-identity/build-source-commit.mjs'

export default defineConfig({
  root: resolve('src/renderer'),
  cacheDir: resolve('.cache/vite/web'),
  // Resolve assets relatively for reverse-proxy pairing prefixes such as /orca/web-index.html.
  base: './',
  plugins: [
    ...layoutOwnerSwitchFoldPlugins(),
    createDarkBuildMarkerPlugin(),
    react(reactPluginOptions()),
    tailwindcss(),
    createKatexWoff2OnlyPlugin(),
    createMinifyLocaleJsonPlugin(),
    createPdfjsViewerAssetsPlugin(),
    // The 6.5 KB emitter stays inlined: a .wasm loader needs a top-level await, which splits every renderer chunk.
    createInlinedWasmAssetsPlugin({ keepInlined: ['pierre-highlights-emitter'] }),
    createPierreHighlightsCoreAliasPlugin(),
    createPierreDiffsShikiStubPlugin(),
    createViteCacheRetentionPlugin()
  ],
  define: {
    ORCA_BUILD_COMMIT: JSON.stringify(resolveBuildSourceCommit()),
    ...darkBuildDefinesWithFold()
  },
  resolve: {
    alias: {
      ...markdownParserAliases,
      // Pin the browser-safe UMD entry so an unpatched package.json cannot bundle lib/addon-ligatures.mjs (which imports node:diagnostics_channel).
      '@xterm/addon-ligatures': resolve(
        'node_modules/@xterm/addon-ligatures/lib/addon-ligatures.js'
      ),
      '@renderer': resolve('src/renderer/src'),
      '@': resolve('src/renderer/src')
    }
  },
  build: {
    outDir: resolve('out/web'),
    emptyOutDir: true,
    reportCompressedSize: false,
    chunkSizeWarningLimit: RENDERER_CHUNK_SIZE_WARNING_LIMIT_KB,
    target: 'es2022',
    rollupOptions: {
      input: resolve('src/renderer/web-index.html'),
      onwarn: ignoreIneffectiveDynamicImport,
      output: { charset: 'ascii' }
    }
  },
  worker: {
    format: 'es',
    plugins: () => [createInlinedWasmAssetsPlugin(), createPierreDiffsShikiStubPlugin()],
    rollupOptions: {
      output: { charset: 'ascii' }
    }
  }
})
