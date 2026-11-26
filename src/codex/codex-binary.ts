import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

/** Where each platform package of @openai/codex keeps its binary. */
const BINARIES: Readonly<Record<string, string>> = {
  'darwin-arm64': 'aarch64-apple-darwin/bin/codex',
  'darwin-x64': 'x86_64-apple-darwin/bin/codex',
  'linux-arm64': 'aarch64-unknown-linux-musl/bin/codex',
  'linux-x64': 'x86_64-unknown-linux-musl/bin/codex',
  'win32-arm64': 'aarch64-pc-windows-msvc/bin/codex.exe',
  'win32-x64': 'x86_64-pc-windows-msvc/bin/codex.exe',
}

/** The Codex binary @openai/codex installs for this platform, found the way the Codex SDK finds it. */
export function codexBinary(): string {
  const platform = `${process.platform}-${process.arch}`
  const codex = createRequire(createRequire(import.meta.url).resolve('@openai/codex/package.json'))
  const vendor = join(dirname(codex.resolve(`@openai/codex-${platform}/package.json`)), 'vendor')
  return join(vendor, String(BINARIES[platform]))
}
