import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface ConfigFilesSnapshot {
  env: string
  models: string
  providers: string
}

export interface ConfigHistoryEntry {
  id: string
  createdAt: string
  actor?: string
  action: string
  files: ConfigFilesSnapshot
}

export interface ConfigHistoryStore {
  version: 1
  entries: ConfigHistoryEntry[]
}

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DEFAULT_HISTORY_FILE = resolve(rootDir, 'logs/config.history.json')
const MAX_HISTORY_ENTRIES = 40

export function resolveConfigHistoryPath(): string {
  return process.env.MODELBANK_CONFIG_HISTORY_FILE?.trim()
    ? resolve(process.env.MODELBANK_CONFIG_HISTORY_FILE.trim())
    : DEFAULT_HISTORY_FILE
}

export async function readConfigHistory(): Promise<ConfigHistoryEntry[]> {
  const store = await readHistoryStore()
  return store.entries
}

export async function appendConfigHistoryEntry(entry: ConfigHistoryEntry): Promise<void> {
  const store = await readHistoryStore()
  store.entries.unshift(entry)
  store.entries = store.entries.slice(0, MAX_HISTORY_ENTRIES)
  await writeHistoryStore(store)
}

export async function getConfigHistoryEntry(entryId: string): Promise<ConfigHistoryEntry | undefined> {
  const store = await readHistoryStore()
  return store.entries.find((entry) => entry.id === entryId)
}

async function readHistoryStore(): Promise<ConfigHistoryStore> {
  const filePath = resolveConfigHistoryPath()
  try {
    const raw = (await readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')
    const parsed = raw ? JSON.parse(raw) : {}
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { entries?: unknown }).entries)) {
      return { version: 1, entries: [] }
    }
    return {
      version: 1,
      entries: ((parsed as { entries: ConfigHistoryEntry[] }).entries || []).filter(Boolean),
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { version: 1, entries: [] }
    }
    throw error
  }
}

async function writeHistoryStore(store: ConfigHistoryStore): Promise<void> {
  const filePath = resolveConfigHistoryPath()
  await mkdir(dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(store, null, 2) + '\n', 'utf8')
}
