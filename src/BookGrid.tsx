import { useEffect, useRef, useState } from 'react'
import { useVirtualizer } from '@tanstack/react-virtual'
import { useTranslation } from 'react-i18next'
import { MoreHorizontalIcon } from './components/Icons'
import { libraryApi } from './ipc'
import type { Book } from './ipc.generated'

const GRID_GAP = 24
const MIN_CARD_WIDTH = 156
const MAX_CARD_WIDTH = 196
const META_ALLOWANCE = 66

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
        <span className="book-cover">
          <span className="cover-fallback" aria-hidden="true">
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
          {progress > 0 && (
            <>
              <span className="book-progress-bar" aria-hidden="true">
                <span
                  className="book-progress-fill"
                  style={{ width: `${progress}%` }}
                />
              </span>
              <span
                className="book-progress-badge"
                role="img"
                aria-label={t('bookProgress', { progress })}
              >
                {progress}%
              </span>
            </>
          )}
        </span>
      </button>
      <div className="book-meta">
        <div className="book-meta-text">
          <span className="book-title" title={book.title}>
            {book.title}
          </span>
          <span className="book-author" title={author}>
            {author}
          </span>
        </div>
        <button
          className="book-details-button icon-button"
          type="button"
          aria-label={t('detailsFor', { title: book.title })}
          title={t('bookDetails')}
          onClick={() => details(book.id)}
        >
          <MoreHorizontalIcon size={16} />
        </button>
      </div>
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
  const [{ columns, rowHeight }, setLayout] = useState({
    columns: 2,
    rowHeight: Math.ceil(176 * 1.5 + META_ALLOWANCE),
  })

  useEffect(() => {
    const element = scroll.current
    if (!element) return
    const observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const width = entry.contentRect.width
      if (width <= 0) return
      const nextColumns = Math.max(
        1,
        Math.floor(
          (width + GRID_GAP) /
            ((width < 340 ? 124 : MIN_CARD_WIDTH) + GRID_GAP),
        ),
      )
      const cardWidth = Math.min(
        MAX_CARD_WIDTH,
        (width - (nextColumns - 1) * GRID_GAP) / nextColumns,
      )
      const coverHeight = cardWidth * 1.5
      const nextRowHeight = Math.ceil(coverHeight + META_ALLOWANCE)
      setLayout((prev) =>
        prev.columns === nextColumns && prev.rowHeight === nextRowHeight
          ? prev
          : { columns: nextColumns, rowHeight: nextRowHeight },
      )
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  const rows = useVirtualizer({
    count: Math.ceil(books.length / columns),
    getScrollElement: () => scroll.current,
    estimateSize: () => rowHeight,
    overscan: 2,
  })

  useEffect(() => {
    rows.measure()
  }, [rows, rowHeight])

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
