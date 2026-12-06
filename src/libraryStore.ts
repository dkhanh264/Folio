import { create } from 'zustand'
import { libraryApi } from './ipc'
import type {
  ImportProgress,
  ImportSummary,
  LibraryFilter,
  LibrarySnapshot,
} from './ipc.generated'

interface LibraryState {
  filter: LibraryFilter
  snapshot: LibrarySnapshot | null
  loadError: unknown
  importError: unknown
  isImporting: boolean
  importProgress: ImportProgress | null
  importSummary: ImportSummary | null
  setFilter(update: Partial<LibraryFilter>): void
  refresh(): Promise<void>
  enqueueImport(paths: string[]): void
  dismissImport(): void
  reportImportError(error: unknown): void
}

const pending: string[] = []
let refreshId = 0

export const useLibrary = create<LibraryState>((set, get) => ({
  filter: { query: '', sort: 'recent', status: null, collectionId: null },
  snapshot: null,
  loadError: null,
  importError: null,
  isImporting: false,
  importProgress: null,
  importSummary: null,
  setFilter: (update) =>
    set((state) => ({ filter: { ...state.filter, ...update } })),
  refresh: async () => {
    const id = ++refreshId
    try {
      const snapshot = await libraryApi.list(get().filter)
      if (id === refreshId) set({ snapshot, loadError: null })
    } catch (error) {
      if (id === refreshId) set({ loadError: error })
    }
  },
  enqueueImport: (paths) => {
    if (!paths.length) return
    pending.push(...paths)
    if (get().isImporting) return
    set({
      isImporting: true,
      importProgress: null,
      importSummary: null,
      importError: null,
    })

    void (async () => {
      const summary: ImportSummary = { imported: 0, failures: [] }
      while (pending.length) {
        const batch = pending.splice(0)
        try {
          const result = await libraryApi.import(batch, (importProgress) =>
            set({ importProgress }),
          )
          summary.imported += result.imported
          summary.failures.push(...result.failures)
        } catch (error) {
          set({ importError: error })
        }
        await get().refresh()
      }
      set({ isImporting: false, importProgress: null, importSummary: summary })
    })()
  },
  dismissImport: () => set({ importSummary: null, importError: null }),
  reportImportError: (importError) => set({ importError }),
}))
