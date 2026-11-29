// Runs the tests against the published form of the package: `npm pack`, installed without dev dependencies and
// imported by its own name, first type-checked as a strict TypeScript consumer, then run with coverage of `dist`.
// Only the provider's HTTP endpoint is a fixture; Claude Code and Codex are the real binaries.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const { devDependencies } = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
const TEST_TOOLS = ['@modelcontextprotocol/sdk', '@types/node', 'typescript'].map(name => `${name}@${devDependencies[name]}`)
const TESTS = ['test/claude.test.ts', 'test/codex.test.ts', 'test/routing.test.ts']
const temp = await mkdtemp(join(tmpdir(), 'agent-runtime-packed-'))

function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', timeout: 300_000 })
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.error?.message ?? result.stderr}\n${result.stdout}`)
  return result.stdout
}

function total(report, key) {
  return [...report.matchAll(new RegExp(`^${key}:(\\d+)$`, 'gm'))].reduce((sum, match) => sum + Number(match[1]), 0)
}

try {
  const [pkg] = JSON.parse(run('npm', ['pack', '--json', '--ignore-scripts', '--pack-destination', temp], root))
  assert(pkg.files.every(file => file.path.startsWith('dist/') || ['README.md', 'LICENSE', 'NOTICE', 'package.json'].includes(file.path)))
  run('tar', ['-xzf', join(temp, pkg.filename)], temp)
  const app = join(temp, 'package')
  run('npm', ['install', '--prefer-offline', '--ignore-scripts', '--omit=dev', '--no-audit', '--no-fund'], app)
  run('npm', ['install', '--prefer-offline', '--ignore-scripts', '--no-save', '--no-audit', '--no-fund', ...TEST_TOOLS], app)
  await cp(join(root, 'test'), join(app, 'test'), { recursive: true })

  run(process.execPath, [
    'node_modules/typescript/bin/tsc', '--noEmit', '--strict', '--module', 'nodenext', '--target', 'es2025', '--lib', 'es2025,dom',
    '--types', 'node', '--allowImportingTsExtensions', '--isolatedModules', '--erasableSyntaxOnly', '--skipLibCheck', 'false', ...TESTS,
  ], app)

  const out = run(process.execPath, [
    '--test', '--experimental-test-coverage', '--test-coverage-include=dist/**/*.js',
    '--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=lcov', '--test-reporter-destination=coverage.info',
    ...TESTS,
  ], app)
  console.log(out)
  assert.match(out, /ℹ fail 0/)
  assert.match(out, /ℹ skipped 0/)

  const report = await readFile(join(app, 'coverage.info'), 'utf8')
  await mkdir(join(root, 'coverage'), { recursive: true })
  await writeFile(join(root, 'coverage/packed-e2e.lcov'), report)
  const metrics = [['lines', 'LH', 'LF'], ['branches', 'BRH', 'BRF'], ['functions', 'FNH', 'FNF']]
    .map(([name, hit, all]) => ({ name, hit: total(report, hit), all: total(report, all) }))
  for (const { name, hit, all } of metrics) console.log(`packed E2E ${name}: ${hit}/${all} (${(100 * hit / all).toFixed(2)}%)`)
  assert(metrics.every(({ hit, all }) => hit === all), 'Packed E2E coverage is below 100%.')
} finally {
  await rm(temp, { recursive: true, force: true })
}
