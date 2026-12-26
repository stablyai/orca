const EXTENSIONLESS_FILENAMES = new Set([
  'Makefile',
  'makefile',
  'GNUmakefile',
  'Dockerfile',
  'Containerfile',
  'justfile',
  'Justfile',
  'Rakefile',
  'Gemfile',
  'Procfile',
  'LICENSE',
  'README',
  'CHANGELOG',
  'AUTHORS',
  'NOTICE',
  'CONTRIBUTING'
])

export function isKnownExtensionlessFilename(name: string): boolean {
  return EXTENSIONLESS_FILENAMES.has(name)
}
