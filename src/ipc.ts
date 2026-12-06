import { Channel, invoke } from '@tauri-apps/api/core'
import type {
  BookUpdate,
  ErrorCode,
  ImportProgress,
  ImportSummary,
  LibraryFilter,
  LibrarySnapshot,
} from './ipc.generated'

export const libraryApi = {
  list: (filter: LibraryFilter) =>
    invoke<LibrarySnapshot>('list_library', { filter }),
  pick: (title: string) => invoke<string[]>('pick_epubs', { title }),
  takeOpenFiles: () => invoke<string[]>('take_open_files'),
  import: (paths: string[], report: (update: ImportProgress) => void) => {
    const onProgress = new Channel<ImportProgress>(report)
    return invoke<ImportSummary>('import_books', { paths, onProgress })
  },
  cover: (id: string) => invoke<string | null>('book_cover', { id }),
  update: (book: BookUpdate) => invoke<void>('edit_book', { book }),
  replaceCover: (id: string, title: string) =>
    invoke<boolean>('choose_cover', { id, title }),
  deleteBook: (id: string) => invoke<void>('delete_book', { id }),
  saveCollection: (id: string | null, name: string) =>
    invoke<string>('save_collection', { id, name }),
  deleteCollection: (id: string) => invoke<void>('delete_collection', { id }),
}

const codes: ReadonlySet<string> = new Set<ErrorCode>([
  'invalidEpub',
  'protectedEpub',
  'duplicate',
  'fileUnavailable',
  'invalidCover',
  'storage',
  'notFound',
  'emptyTitle',
  'emptyCollection',
  'duplicateCollection',
  'picker',
])

export function errorKey(error: unknown) {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    codes.has(error.code)
  ) {
    return `errors.${error.code}`
  }
  return 'errors.unexpected'
}
