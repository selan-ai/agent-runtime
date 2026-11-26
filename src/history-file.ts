import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { SessionHistory } from '#session'

/** The agent's own file for a session, under its home: read to keep it, written back to resume it. */
export async function readHistory(home: string, id: string, file: string): Promise<SessionHistory> {
  return { id, file, data: await readFile(join(home, file)) }
}

export async function restoreHistory(home: string, history: SessionHistory): Promise<void> {
  const path = join(home, history.file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, history.data, { mode: 0o600 })
}
