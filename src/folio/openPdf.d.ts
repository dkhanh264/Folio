import type { BookFile, FolioOptions, FolioReader } from './Folio.js'
export type PdfOptions = Omit<FolioOptions, 'count' | 'renderPage' | 'bookFile'>
export function openPdf(host: HTMLElement, file: BookFile, options?: PdfOptions):
  Promise<Omit<FolioReader, 'destroy'> & { destroy(): Promise<void> }>
