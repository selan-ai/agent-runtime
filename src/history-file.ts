import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { SessionHistory } from '#session'

/** The agent's own file for a session: read to keep it, written back to resume it. */
export async function readHistory(path: string, id: string): Promise<SessionHistory> {
  return { id, data: await readFile(path) }
}

export async function restoreHistory(path: string, history: SessionHistory): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, history.data, { mode: 0o600 })
}
