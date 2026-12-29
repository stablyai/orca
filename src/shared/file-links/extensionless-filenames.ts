const EXTENSIONLESS_FILENAMES = new Set([
  'Makefile',
  'makefile',
  'GNUmakefile',
  'Dockerfile',
  'Containerfile',
  'Jenkinsfile',
  'Snakefile',
  'justfile',
  'Justfile',
  'Rakefile',
  'Gemfile',
  'Fastfile',
  'Appfile',
  'Pipfile',
  'PKGBUILD',
  'APKBUILD',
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
