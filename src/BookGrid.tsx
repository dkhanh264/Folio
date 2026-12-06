import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import { libraryApi } from './ipc'
import type { Book } from './ipc.generated'

function BookCard({
  book,
  open,
  details,
}: {
  book: Book
  open: (id: string) => void
  details: (id: string) => void
}) {
  const { t } = useTranslation()
  const [cover, setCover] = useState<{ key: string; source: string } | null>(
    null,
  )
  const key = book.coverKey
  useEffect(() => {
    if (!key) return
    let active = true
    void libraryApi
      .cover(book.id)
      .then((source) => {
        if (active && source) setCover({ key, source })
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [book.id, key])

  const source = cover?.key === key ? cover?.source : null
  const author = book.author || t('unknownAuthor')
  const progress = Math.round(book.progressPct)
  return (
    <div className="book-card">
      <button
        className="book-open"
        type="button"
        onClick={() => open(book.id)}
        aria-label={t('reader.open', { title: book.title })}
      >
        <span className="book-cover" aria-hidden="true">
          <span className="cover-fallback">
            <span className="cover-title">{book.title}</span>
            <span className="cover-author">{author}</span>
          </span>
          {source && (
            <img
              src={source}
              alt=""
              loading="lazy"
              decoding="async"
              onError={() => setCover(null)}
            />
          )}
        </span>
        {progress > 0 && (
          <span
            className="book-progress"
            role="img"
            aria-label={t('bookProgress', { progress })}
          >
            <svg viewBox="0 0 36 36" aria-hidden="true">
              <circle cx="18" cy="18" r="15" className="ring-track" />
              <circle
                cx="18"
                cy="18"
                r="15"
                pathLength="100"
                strokeDasharray={`${progress} 100`}
                className="ring-fill"
              />
            </svg>
          </span>
        )}
        <span className="book-title" title={book.title}>
          {book.title}
        </span>
        <span className="book-author" title={author}>
          {author}
        </span>
      </button>
      <button
        className="book-details-button"
        type="button"
        aria-label={t('detailsFor', { title: book.title })}
        title={t('bookDetails')}
        onClick={() => details(book.id)}
      >
        …
      </button>
    </div>
  )
}

export function BookGrid({
  books,
  open,
  details,
}: {
  books: Book[]
  open: (id: string) => void
  details: (id: string) => void
}) {
  const { t } = useTranslation()
  const scroll = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(2)

  useEffect(() => {
    const element = scroll.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry)
        setColumns(
          Math.max(1, Math.floor((entry.contentRect.width + 22) / 166)),
        )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rows = useVirtualizer({
    count: Math.ceil(books.length / columns),
    getScrollElement: () => scroll.current,
    estimateSize: () => 278,
    overscan: 2,
  })

  return (
    <div className="book-scroll" ref={scroll} aria-label={t('allBooks')}>
      <div className="virtual-canvas" style={{ height: rows.getTotalSize() }}>
        {rows.getVirtualItems().map((row) => (
          <div
            className="virtual-row"
            key={row.key}
            style={{
              transform: `translateY(${row.start}px)`,
              gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
            }}
          >
            {books
              .slice(row.index * columns, (row.index + 1) * columns)
              .map((book) => (
                <BookCard
                  key={book.id}
                  book={book}
                  open={open}
                  details={details}
                />
              ))}
          </div>
        ))}
      </div>
    </div>
  )
}
