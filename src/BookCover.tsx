import type { CSSProperties } from 'react'
import type { Book } from './ipc.generated'

export interface ShelfSelection {
  book: Book
  source: string | null
  front: string
  rect: DOMRect
  coverWidth: number
  trigger: HTMLButtonElement
  binding: CSSProperties
  aspect: number
}

export function BookSpine({
  book,
  source,
  eager = false,
  onLoad,
  onError,
}: {
  book: Book
  source: string | null
  eager?: boolean
  onLoad?: (image: HTMLImageElement) => void
  onError?: () => void
}) {
  const progress = Math.max(0, Math.min(100, Math.round(book.progressPct)))
  return (
    <span className="book-spine" aria-hidden="true">
      <span className="spine-crest" data-has-art={Boolean(source)}>
        {source ? (
          <span className="spine-frame">
            <img
              className="spine-art"
              src={source}
              alt=""
              decoding={eager ? 'sync' : 'async'}
              draggable={false}
              onLoad={({ currentTarget }) => onLoad?.(currentTarget)}
              onError={onError}
            />
          </span>
        ) : (
          <svg className="spine-emblem" viewBox="0 0 30 14" fill="currentColor">
            <path d="M15 1q5 4 0 10-5-6 0-10M13 10Q6 10 4 4q6 0 9 6m4 0q3-6 9-6-2 6-9 6" />
            <path
              d="M2 9q5 4 13 2 8 2 13-2M15 9v5"
              fill="none"
              stroke="currentColor"
            />
          </svg>
        )}
      </span>
      <span className="spine-name" data-long={book.title.length > 13}>
        {book.title}
      </span>
      <span className="spine-foot">
        {progress > 0 && (
          <span
            className="spine-progress"
            data-complete={progress >= 100}
            style={{ '--progress': `${progress}%` } as CSSProperties}
          >
            <span className="spine-progress-value">{progress}%</span>
            <span className="spine-progress-track">
              <span className="spine-progress-fill" />
            </span>
          </span>
        )}
      </span>
    </span>
  )
}

export function BookCover({ source }: { source: string }) {
  return (
    <span className="book-cover" aria-hidden="true">
      <img src={source} alt="" draggable={false} decoding="sync" />
    </span>
  )
}
