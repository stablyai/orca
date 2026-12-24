import { describe, expect, it } from 'vitest'
import { detectLanguage } from './editor-language-detect'

describe('detectLanguage', () => {
  it.each([
    'main.odin',
    'template.j2',
    'template.jinja',
    'template.jinja2',
    'page.html.j2',
    'nginx.conf.j2',
    'Index.ets',
    'types.d.ets'
  ])('leaves plugin-provided %s as plaintext so catalog suggestions apply', (filePath) => {
    expect(detectLanguage(filePath)).toBe('plaintext')
  })

  it.each([
    ['Makefile', 'makefile'],
    ['GNUmakefile', 'makefile'],
    ['rules.mk', 'makefile'],
    ['build.make', 'makefile'],
    ['Snakefile', 'python'],
    ['rules/align.smk', 'python'],
    ['pages/index.hml', 'html'],
    ['App.entitlements', 'xml'],
    ['Main.storyboard', 'xml'],
    ['Launch.xib', 'xml'],
    ['App.xcscheme', 'xml'],
    ['Library.podspec', 'ruby'],
    ['fastlane/Fastfile', 'ruby'],
    ['fastlane/Appfile', 'ruby'],
    ['pubspec.lock', 'yaml'],
    ['ios/Podfile.lock', 'yaml'],
    ['BUILD.bazel', 'python'],
    ['tools/defs.bzl', 'python'],
    ['lib.star', 'python']
  ] as const)('keeps core mapping for %s as %s', (filePath, expected) => {
    expect(detectLanguage(filePath)).toBe(expected)
  })

  it.each([
    ['#!/usr/bin/env -S uv run --script', 'python'],
    ['#!/usr/bin/env -S uv run --with sh --script', 'python'],
    ['#!/usr/bin/env Rscript', 'r'],
    ['#!/usr/bin/env python3', 'python'],
    ['#!/usr/bin/env -S PYTHONPATH=/opt/custom/modules/:${PYTHONPATH} python', 'python']
  ] as const)('maps %s to %s', (shebang, expected) => {
    expect(detectLanguage('bin/tool', `${shebang}\n`)).toBe(expected)
  })
})
