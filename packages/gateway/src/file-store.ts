import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
const DEFAULT_FILES_DIR = 'storage/files'
const DEFAULT_FILES_INDEX_FILE = 'storage/files/index.json'

export interface StoredFileRecord {
  id: string
  object: 'file'
  bytes: number
  createdAt: number
  filename: string
  purpose: string
  status: 'processed'
  contentType?: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
  storagePath: string
}

interface FileStoreState {
  version: 1
  files: StoredFileRecord[]
}

export function resolveFilesDirectoryPath(): string {
  return process.env.MODELBANK_FILES_DIR?.trim()
    ? resolve(process.env.MODELBANK_FILES_DIR.trim())
    : resolve(rootDir, DEFAULT_FILES_DIR)
}

export function resolveFilesIndexPath(): string {
  return process.env.MODELBANK_FILES_INDEX_FILE?.trim()
    ? resolve(process.env.MODELBANK_FILES_INDEX_FILE.trim())
    : resolve(rootDir, DEFAULT_FILES_INDEX_FILE)
}

export async function createStoredFile(input: {
  id: string
  filename: string
  purpose: string
  content: Buffer
  contentType?: string
  tenantId?: string
  userId?: string
  username?: string
  apiKeyId?: string
  apiKeyLabel?: string
}): Promise<StoredFileRecord> {
  const state = await readState()
  const directoryPath = resolveFilesDirectoryPath()
  const storagePath = resolve(directoryPath, 'blobs', input.id)
  await mkdir(dirname(storagePath), { recursive: true })
  await writeFile(storagePath, input.content)

  const record: StoredFileRecord = {
    id: input.id,
    object: 'file',
    bytes: input.content.byteLength,
    createdAt: Math.floor(Date.now() / 1000),
    filename: input.filename,
    purpose: input.purpose,
    status: 'processed',
    contentType: input.contentType,
    tenantId: input.tenantId,
    userId: input.userId,
    username: input.username,
    apiKeyId: input.apiKeyId,
    apiKeyLabel: input.apiKeyLabel,
    storagePath,
  }

  state.files = [record, ...state.files.filter((item) => item.id !== record.id)]
  await writeState(state)
  return record
}

export async function listStoredFiles(): Promise<StoredFileRecord[]> {
  const state = await readState()
  return [...state.files].sort((left, right) => right.createdAt - left.createdAt)
}

export async function getStoredFile(fileId: string): Promise<StoredFileRecord | undefined> {
  const state = await readState()
  return state.files.find((item) => item.id === fileId)
}

export async function readStoredFileContent(fileId: string): Promise<{ record: StoredFileRecord; content: Buffer } | undefined> {
  const record = await getStoredFile(fileId)
  if (!record) {
    return undefined
  }

  const content = await readFile(record.storagePath)
  return { record, content }
}

export async function deleteStoredFile(fileId: string): Promise<StoredFileRecord | undefined> {
  const state = await readState()
  const record = state.files.find((item) => item.id === fileId)
  if (!record) {
    return undefined
  }

  state.files = state.files.filter((item) => item.id !== fileId)
  await writeState(state)
  await rm(record.storagePath, { force: true })
  return record
}

async function readState(): Promise<FileStoreState> {
  const filePath = resolveFilesIndexPath()

  try {
    const content = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(content) as Partial<FileStoreState>
    return {
      version: 1,
      files: Array.isArray(parsed.files) ? parsed.files.map(normalizeRecord).filter(Boolean) as StoredFileRecord[] : [],
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      const initialState: FileStoreState = { version: 1, files: [] }
      await writeState(initialState)
      return initialState
    }
    throw error
  }
}

async function writeState(state: FileStoreState): Promise<void> {
  const filePath = resolveFilesIndexPath()
  await mkdir(dirname(filePath), { recursive: true })
  await mkdir(resolveFilesDirectoryPath(), { recursive: true })
  await writeFile(filePath, JSON.stringify({ version: 1, files: state.files }, null, 2), 'utf8')
}

function normalizeRecord(value: unknown): StoredFileRecord | undefined {
  if (!value || typeof value !== 'object') {
    return undefined
  }

  const record = value as Partial<StoredFileRecord>
  if (!record.id || !record.filename || !record.purpose || !record.storagePath) {
    return undefined
  }

  return {
    id: String(record.id),
    object: 'file',
    bytes: Math.max(0, Number(record.bytes ?? 0)),
    createdAt: Math.max(0, Number(record.createdAt ?? Math.floor(Date.now() / 1000))),
    filename: String(record.filename),
    purpose: String(record.purpose),
    status: 'processed',
    contentType: typeof record.contentType === 'string' ? record.contentType : undefined,
    tenantId: typeof record.tenantId === 'string' ? record.tenantId : undefined,
    userId: typeof record.userId === 'string' ? record.userId : undefined,
    username: typeof record.username === 'string' ? record.username : undefined,
    apiKeyId: typeof record.apiKeyId === 'string' ? record.apiKeyId : undefined,
    apiKeyLabel: typeof record.apiKeyLabel === 'string' ? record.apiKeyLabel : undefined,
    storagePath: String(record.storagePath),
  }
}
