import { useEffect, useRef, useState } from 'react'
import type { ShelfSelection } from './BookCover'
import { BookOpening } from './BookOpening'
import type { OpeningTarget } from './reader/coverPosition'
import { useTranslation } from 'react-i18next'
import { BookGrid } from './BookGrid'
import { preloadModel } from './folio/Folio.js'
import {
  BrandMarkIcon,
  CloseIcon,
  FolderIcon,
  LibraryIcon,
  PlusIcon,
  MoreHorizontalIcon,
  SortIcon,
  SearchIcon,
  UploadIcon,
} from './components/Icons'
import { BookEditor, CollectionEditor, statuses } from './LibraryDialogs'
import { errorKey, libraryApi, readerApi } from './ipc'
import { useLibrary } from './libraryStore'
import { useFileImports } from './useFileImports'
import { useAndroidBack } from './useAndroidBack'
import { Reader } from './reader/Reader'
import type { BookSort, Collection } from './ipc.generated'

const sorts: BookSort[] = ['recent', 'title', 'author', 'added']
type Editor =
  | { kind: 'book'; id: string }
  | { kind: 'collection'; value: Collection | null }

function ImportStatus() {
  const { t } = useTranslation()
  const {
    isImporting,
    importProgress,
    importSummary,
    importError,
    dismissImport,
  } = useLibrary()
  if (!isImporting && !importSummary && importError == null) return null
  const fraction =
    importProgress && importProgress.bytesTotal > 0
      ? Math.min(1, importProgress.bytesRead / importProgress.bytesTotal)
      : 0
  return (
    <section className="import-status" aria-live="polite">
      {isImporting ? (
        <>
          <div className="status-line">
            <strong>
              {importProgress
                ? t('importing', {
                    index: importProgress.index,
                    total: importProgress.total,
                  })
                : t('startingImport')}
            </strong>
            <span className="muted">{importProgress?.name}</span>
          </div>
          {importProgress && (
            <progress
              max={importProgress.total}
              value={importProgress.index - 1 + fraction}
              aria-label={t('importEpubs')}
            />
          )}
        </>
      ) : (
        <>
          <div className="status-line">
            <strong>
              {importError != null
                ? t(errorKey(importError))
                : t('imported', { count: importSummary?.imported ?? 0 })}
            </strong>
            <button
              className="icon-button"
              type="button"
              aria-label={t('close')}
              title={t('close')}
              onClick={dismissImport}
            >
              <CloseIcon size={15} />
            </button>
          </div>
          {importSummary?.failures.length ? (
            <ul className="import-errors">
              {importSummary.failures.map(({ name, error }, index) => (
                <li key={`${name}-${index}`}>
                  <b>{name}</b> · {t(errorKey(error))}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      )}
    </section>
  )
}

export function LibraryApp() {
  const { t } = useTranslation()
  const {
    filter,
    setFilter,
    snapshot,
    loadError,
    refresh,
    enqueueImport,
    reportImportError,
  } = useLibrary()
  const [view, setView] = useState<'library' | 'collections'>('library')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [reader, setReader] = useState<
    (ShelfSelection & { cover: Promise<string | null> }) | null
  >(null)
  const [opening, setOpening] = useState(false)
  const [closingReader, setClosingReader] = useState(false)
  const closeTimer = useRef<number | null>(null)
  const returnTimer = useRef<number | null>(null)
  const animateBooks = useRef(true)
  const reading = Boolean(reader)
  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current)
      if (returnTimer.current !== null) window.clearTimeout(returnTimer.current)
    }
  }, [])
  function canAnimateBooks() {
    return animateBooks.current
  }
  useEffect(() => {
    if (reading) return
    let active = true
    void readerApi
      .settings()
      .then(({ animate }) => {
        if (active) animateBooks.current = animate
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [reading])
  const [ready, setReady] = useState<OpeningTarget>(false)
  const library = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const idle =
      typeof requestIdleCallback === 'function'
        ? requestIdleCallback(() => void preloadModel(), { timeout: 1500 })
        : null
    const timer =
      idle === null ? window.setTimeout(() => void preloadModel(), 700) : null
    return () => {
      if (idle !== null && typeof cancelIdleCallback === 'function')
        cancelIdleCallback(idle)
      if (timer !== null) window.clearTimeout(timer)
    }
  }, [])
  useEffect(() => {
    if (reader || editor || view !== 'library') return
    function focusSearch(event: KeyboardEvent) {
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey &&
        event.target !== search.current
      ) {
        event.preventDefault()
        search.current?.focus()
      }
    }
    window.addEventListener('keydown', focusSearch)
    return () => window.removeEventListener('keydown', focusSearch)
  }, [reader, editor, view])

  function read(selection: ShelfSelection) {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
    setClosingReader(false)
    setOpening(canAnimateBooks())
    setReady(false)
    library.current?.setAttribute('inert', '')
    selection.trigger.parentElement?.setAttribute('data-taken', '')
    const cover = selection.source
      ? Promise.resolve(selection.source)
      : libraryApi.cover(selection.book.id).catch(() => null)
    setReader({ ...selection, cover })
    if (!selection.source)
      void cover.then((source) => {
        if (source)
          setReader((current) =>
            current?.cover === cover ? { ...current, source } : current,
          )
      })
  }

  function finishReturn() {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current)
      closeTimer.current = null
    }
    const trigger = reader?.trigger
    const slot = trigger?.parentElement
    library.current?.removeAttribute('inert')
    slot?.removeAttribute('data-taken')
    if (slot && canAnimateBooks()) {
      slot.setAttribute('data-returning', 'true')
      if (returnTimer.current !== null) window.clearTimeout(returnTimer.current)
      returnTimer.current = window.setTimeout(() => {
        slot.removeAttribute('data-returning')
        returnTimer.current = null
      }, 300)
    }
    trigger?.focus({ preventScroll: true })
    setClosingReader(false)
    setOpening(false)
    setReader(null)
    void refresh()
  }

  function returnBook() {
    if (!reader) return
    if (!canAnimateBooks()) {
      finishReturn()
      return
    }
    if (closingReader) return
    setClosingReader(true)
    closeTimer.current = window.setTimeout(finishReturn, 260)
  }

  const [picking, setPicking] = useState(false)
  const isDragging = useFileImports()

  useEffect(() => {
    const timer = window.setTimeout(
      () => void refresh(),
      filter.query ? 140 : 0,
    )
    return () => window.clearTimeout(timer)
  }, [filter, refresh])

  const collections = snapshot?.collections ?? []
  const currentCollection = collections.find(
    (collection) => collection.id === filter.collectionId,
  )
  const book =
    editor?.kind === 'book'
      ? snapshot?.books.find((book) => book.id === editor.id)
      : undefined

  function openLibrary(collectionId: string | null) {
    setFilter({ collectionId, query: '', status: null })
    setView('library')
  }

  useAndroidBack(
    !reader &&
      Boolean(
        editor ||
        view === 'collections' ||
        filter.collectionId ||
        filter.query ||
        filter.status,
      ),
    () => {
      if (view === 'collections') openLibrary(null)
      else if (filter.query) setFilter({ query: '' })
      else if (filter.status) setFilter({ status: null })
      else if (filter.collectionId) setView('collections')
    },
  )

  async function pick() {
    setPicking(true)
    try {
      const paths = await libraryApi.pick(t('importEpubs'))
      if (!paths.length) return
      openLibrary(null)
      enqueueImport(paths)
    } catch (error) {
      reportImportError(error)
    } finally {
      setPicking(false)
    }
  }

  const title =
    view === 'collections'
      ? t('collections')
      : (currentCollection?.name ?? t('library'))
  return (
    <>
      <div className="app-shell" ref={library}>
        <header className="masthead">
          <div className="brand-lockup">
            <BrandMarkIcon size={30} />
            <span className="brand">Folio</span>
          </div>
          <nav className="library-nav" aria-label={t('library')}>
            <button
              type="button"
              className="nav-item"
              aria-current={
                view === 'library' && !currentCollection ? 'page' : undefined
              }
              onClick={() => openLibrary(null)}
            >
              <LibraryIcon size={18} />
              {t('shelf')}
            </button>
            <button
              type="button"
              className="nav-item"
              aria-current={
                view === 'collections' || currentCollection ? 'page' : undefined
              }
              onClick={() => setView('collections')}
            >
              <FolderIcon size={18} />
              {t('collections')}
            </button>
          </nav>
          {view === 'library' && (
            <div className="search-field">
              <SearchIcon size={17} className="search-icon" />
              <input
                ref={search}
                type="search"
                aria-label={t('search')}
                placeholder={t('search')}
                value={filter.query}
                onChange={(event) => setFilter({ query: event.target.value })}
              />
              {!filter.query && <kbd aria-hidden="true">/</kbd>}
            </div>
          )}
          {view === 'collections' ? (
            <button
              type="button"
              className="button primary header-action"
              onClick={() => setEditor({ kind: 'collection', value: null })}
            >
              <PlusIcon size={17} />
              {t('newCollection')}
            </button>
          ) : (
            <button
              type="button"
              className="button primary header-action"
              disabled={picking}
              onClick={() => void pick()}
            >
              <PlusIcon size={17} />
              {t('importEpubs')}
            </button>
          )}
        </header>
        <main className="library-main">
          <div className="library-header">
            <div className="library-title-group">
              <h1 title={title}>{title}</h1>
              {view === 'library' && snapshot && (
                <span className="library-count">
                  {t('bookCount', { count: snapshot.books.length })}
                </span>
              )}
              {view === 'library' && currentCollection && (
                <button
                  type="button"
                  className="icon-button"
                  aria-label={t('editCollection')}
                  title={t('editCollection')}
                  onClick={() =>
                    setEditor({ kind: 'collection', value: currentCollection })
                  }
                >
                  <MoreHorizontalIcon />
                </button>
              )}
            </div>
            {view === 'library' && (
              <div className="library-filters">
                <div
                  className="status-pills"
                  role="group"
                  aria-label={t('filter')}
                >
                  {[null, ...statuses].map((status) => (
                    <button
                      key={status ?? 'all'}
                      type="button"
                      className="status-pill"
                      aria-pressed={filter.status === status}
                      onClick={() =>
                        setFilter({
                          status: filter.status === status ? null : status,
                        })
                      }
                    >
                      {t(status ?? 'all')}
                    </button>
                  ))}
                </div>
                <label className="sort-field">
                  <SortIcon size={17} />
                  <span>{t(filter.sort)}</span>
                  <select
                    aria-label={t('sort')}
                    value={filter.sort}
                    onChange={(event) => {
                      const sort = sorts.find(
                        (value) => value === event.target.value,
                      )
                      if (sort) setFilter({ sort })
                    }}
                  >
                    {sorts.map((sort) => (
                      <option key={sort} value={sort}>
                        {t(sort)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            )}
          </div>
          <ImportStatus />
          {loadError != null && (
            <div className="load-error" role="alert">
              <span>{t(errorKey(loadError))}</span>
              <button
                className="button ghost"
                type="button"
                onClick={() => void refresh()}
              >
                {t('retry')}
              </button>
            </div>
          )}
          {view === 'collections' ? (
            <section className="collection-list">
              {collections.length === 0 && (
                <p className="muted">{t('noCollections')}</p>
              )}
              {collections.map((collection) => (
                <div className="collection-row" key={collection.id}>
                  <button
                    className="collection-open"
                    type="button"
                    onClick={() => openLibrary(collection.id)}
                  >
                    <span className="collection-icon" aria-hidden="true">
                      <FolderIcon size={18} />
                    </span>
                    <span className="collection-meta">
                      <strong>{collection.name}</strong>
                      <span className="muted">
                        {t('bookCount', { count: collection.bookCount })}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    className="button ghost"
                    onClick={() =>
                      setEditor({ kind: 'collection', value: collection })
                    }
                  >
                    {t('editCollection')}
                  </button>
                </div>
              ))}
            </section>
          ) : snapshot ? (
            <BookGrid
              key={`${filter.collectionId}-${filter.status}-${filter.sort}`}
              books={snapshot.books}
              open={read}
              details={(id) => setEditor({ kind: 'book', id })}
            >
              <section className="empty-library">
                <h2 className="empty-title">
                  {t(
                    filter.query || filter.status
                      ? 'noMatches'
                      : currentCollection
                        ? 'collectionEmpty'
                        : 'emptyTitle',
                  )}
                </h2>
                {!filter.query && !filter.status && (
                  <p className="muted">
                    {t(
                      currentCollection ? 'collectionHint' : 'emptyDescription',
                    )}
                  </p>
                )}
                {!filter.query && !filter.status && !currentCollection && (
                  <button
                    type="button"
                    className="button primary"
                    disabled={picking}
                    onClick={() => void pick()}
                  >
                    <PlusIcon size={15} />
                    {t('importEpubs')}
                  </button>
                )}
              </section>
            </BookGrid>
          ) : (
            loadError == null && (
              <p className="loading muted" role="status">
                {t('loading')}
              </p>
            )
          )}
        </main>
        {isDragging && (
          <div className="drop-overlay" role="status">
            <div className="drop-card">
              <UploadIcon size={28} />
              <span>{t('dropEpubs')}</span>
            </div>
          </div>
        )}
        {book && (
          <BookEditor
            key={book.id}
            book={book}
            collections={collections}
            onClose={() => setEditor(null)}
            onChange={() => void refresh()}
          />
        )}
        {editor?.kind === 'collection' && (
          <CollectionEditor
            collection={editor.value}
            onClose={() => setEditor(null)}
            onChange={(id) => {
              if (id) openLibrary(id)
              else if (editor.value?.id === filter.collectionId)
                openLibrary(null)
              void refresh()
            }}
          />
        )}
      </div>
      {reader && (
        <div
          className="reading-session"
          data-opening={opening}
          data-closing={closingReader}
          onAnimationEnd={(event) => {
            if (closingReader && event.animationName === 'close-reader') {
              finishReturn()
            }
          }}
        >
          <Reader
            opening={opening}
            cover={reader.cover}
            key={reader.book.id}
            selection={reader}
            onBack={returnBook}
            onReady={setReady}
          />
          {opening && (
            <BookOpening
              selection={reader}
              ready={ready}
              finish={() => setOpening(false)}
            />
          )}
        </div>
      )}
    </>
  )
}
