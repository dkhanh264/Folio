import { Channel, invoke } from '@tauri-apps/api/core'
import type {
  Annotation,
  AnnotationDraft,
  BookUpdate,
  ErrorCode,
  ImportProgress,
  ImportSummary,
  LibraryFilter,
  LibrarySnapshot,
  ReaderBook,
  ReaderSettings,
  ReadingPosition,
  SpeechBatch,
  SpeechControl,
  SpeechEvent,
  SpeechOptions,
  SpeechVoice,
  VoiceLibrary,
} from './ipc.generated'

export interface DriveDownload {
  id: string
  name: string
  size: number
}

export const libraryApi = {
  pickDrive: (openApp = false) =>
    invoke<string[]>('pick_drive_epubs', { openApp }),
  startDrive: () =>
    invoke<{ files: string[] } | { session: string }>('start_drive'),
  pollDrive: (session: string) =>
    invoke<DriveDownload[]>('poll_drive', { session }),
  finishDrive: (session: string, ids: string[]) =>
    invoke<string[]>('finish_drive', { session, ids }),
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

export const readerApi = {
  open: (id: string) => invoke<ReaderBook>('open_book', { id }),
  entry: (id: string, name: string) =>
    invoke<ArrayBuffer | number[]>('epub_entry', { id, name }),
  savePosition: (id: string, position: ReadingPosition) =>
    invoke<void>('save_reading_position', { id, position }),
  settings: () => invoke<ReaderSettings>('reader_settings'),
  saveSettings: (settings: ReaderSettings) =>
    invoke<void>('save_reader_settings', { settings }),
}

export const annotationApi = {
  list: (id: string) => invoke<Annotation[]>('list_annotations', { id }),
  save: (id: string, draft: AnnotationDraft) =>
    invoke<Annotation>('save_annotation', { id, draft }),
  remove: (id: string, annotationId: string) =>
    invoke<void>('delete_annotation', { id, annotationId }),
}

export const speechApi = {
  voices: () => invoke<VoiceLibrary>('speech_voices'),
  downloadVoice: (voiceId: string, report?: (percent: number) => void) => {
    const onProgress = new Channel<number>(report)
    return invoke<VoiceLibrary>('speech_download_voice', {
      voiceId,
      onProgress,
    })
  },
  importVoice: (title: string) =>
    invoke<SpeechVoice | null>('speech_import_voice', { title }),
  prepare: (session: string, batch: SpeechBatch, options: SpeechOptions) =>
    invoke<void>('speech_prepare', { session, batch, options }),
  start: (
    session: string,
    batch: SpeechBatch,
    options: SpeechOptions,
    onEvent: (event: SpeechEvent) => void,
    title: string | null,
  ) =>
    invoke<void>('speech_start', {
      session,
      title,
      batch,
      options,
      events: new Channel<SpeechEvent>(onEvent),
    }),
  enqueue: (session: string, batch: SpeechBatch) =>
    invoke<void>('speech_enqueue', { session, batch }),
  control: (session: string, control: SpeechControl) =>
    invoke<void>('speech_control', { session, control }),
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
  'invalidPosition',
  'invalidAnnotation',
  'speechUnavailable',
  'speechFailed',
  'zeroTtsUnavailable',
  'voiceDownloadFailed',
  'invalidVoicePack',
  'voiceImportFailed',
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
