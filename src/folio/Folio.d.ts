export interface FolioState {
  /** Zero-based first visible page. */
  index: number
  count: number
  size: 1 | 2
  closed: boolean
  coverSide: CoverSide
  motion: boolean
  progress: number
  bookmarks: number[]
  canPrev: boolean
  canNext: boolean
  mode: '3d' | '2d'
}
export type PageSurface = HTMLCanvasElement | HTMLImageElement
export type CoverSource = string | URL | Blob | PageSurface | ImageBitmap
export type CoverFit = 'contain' | 'cover'
export type CoverSide = 'front' | 'back' | 'spine'
export type BookFile = Blob | ArrayBuffer | Uint8Array
export type BookArtwork = { front: CoverSource, back?: CoverSource | null, title?: string }
export type PreparedBinding = { front: HTMLCanvasElement, back: HTMLCanvasElement, spine: HTMLCanvasElement, color: string, readonly _prepared: true }
export function isBookFile(file: unknown): boolean
export function extractBookCover(file: BookFile, options?: { pdfBack?: boolean, password?: string }): Promise<{front: Blob,back: Blob | null,title: string}>
export function prepareBinding(source: CoverSource | BookArtwork, fit?: CoverFit): Promise<PreparedBinding>
export interface FolioOptions {
  count: number
  renderPage: (index: number) => PageSurface | Promise<PageSurface>
  initial?: number
  single?: boolean
  pageAspect?: number
  onCenterTap?: () => void
  startClosed?: boolean
  bookmarks?: number[]
  volume?: number
  muted?: boolean
  flat?: boolean
  motion?: boolean | null
  bookFile?: BookFile | null
  pdfBack?: boolean
  pdfPassword?: string
  /** Manual artwork takes precedence over bookFile. */
  cover?: CoverSource | BookArtwork | PreparedBinding | null
  coverFit?: CoverFit
  modelURL?: string
  duration?: number
  onChange?: (state: FolioState) => void
  onError?: (error: unknown) => void
}
export interface FolioReader {
  /** Resolves false if superseded or destroyed. Invalid images reject without changing the cover. */
  setCover(source: CoverSource | BookArtwork | null, fit?: CoverFit): Promise<boolean>
  setBookCover(file: BookFile | null, fit?: CoverFit): Promise<boolean>
  showCover(side: CoverSide): void
  setAudio(options: {volume?: number, muted?: boolean}): {volume: number, muted: boolean}
  audioState(): {volume: number, muted: boolean}
  setMotion(enabled: boolean | null): void
  open(): void
  close(): void
  toggleBookmark(index?: number): void
  next(): void
  prev(): void
  goTo(index: number): Promise<void>
  state(): FolioState
  setSingle(force: boolean): void
  destroy(): void
}
export function preloadModel(modelURL?: string): Promise<void>
export function mountBook(host: HTMLElement, options: FolioOptions): Promise<FolioReader>
