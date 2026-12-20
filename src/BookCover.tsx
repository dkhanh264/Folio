import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import type { Book } from './ipc.generated'

export interface ShelfSelection {
  book: Book
  source: string | null
  rect: DOMRect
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

const covers = [
  ['#163f43', '#9ab4a0'],
  ['#853a2c', '#e6a276'],
  ['#243655', '#8fa5c9'],
  ['#634058', '#d7a4ab'],
  ['#4b5838', '#c4bd79'],
  ['#854d20', '#f2c678'],
]

function ClothCover({ book }: { book: Book }) {
  const { t } = useTranslation()
  let hash = 0
  for (const char of book.id) hash = (hash * 31 + char.charCodeAt(0)) >>> 0
  const [cloth, print] = covers[hash % covers.length]!
  return (
    <span className="cloth" style={{ backgroundColor: cloth }}>
      <span className="cloth-title">{book.title}</span>
      <svg viewBox="0 0 120 74" style={{ color: print }} fill="currentColor">
        <circle cx="62" cy="30" r="21" fill="#f4d495" />
        <path d="M0 40 17 28 28 34 46 24 68 39 88 27 103 34 120 20V74H0Z" />
        <path fill={cloth} opacity=".6" d="M0 52Q21 34 54 44T120 33V74H0Z" />
        <path fill={cloth} d="M0 52Q40 65 70 51T120 49V74H0Z" />
        <path
          d="M0 54Q50 71 95 50M0 50Q22 51 34 46M72 61Q97 50 120 54M27 39Q41 45 57 43"
          stroke="#f9e7b6"
          strokeWidth=".6"
          fill="none"
        />
        <path
          d="M20 14q5 0 7 3 2-4 7-5m-2 8q3-1 6 1 1-3 5-4"
          fill="none"
          stroke="#faedcb"
        />
      </svg>
      <span className="cloth-author">{book.author || t('unknownAuthor')}</span>
    </span>
  )
}

export function BookCover({
  book,
  source,
  eager = false,
  onError,
}: {
  book: Book
  source: string | null
  eager?: boolean
  onError?: () => void
}) {
  return (
    <span className="book-cover" aria-hidden="true">
      {source ? (
        <img
          src={source}
          alt=""
          draggable={false}
          decoding={eager ? 'sync' : 'async'}
          onError={onError}
        />
      ) : (
        <ClothCover book={book} />
      )}
    </span>
  )
}
