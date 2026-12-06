import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getCurrentWindow } from '@tauri-apps/api/window'
import {
  View,
  type Relocation,
  type SearchMatch,
  type SectionLoad,
} from '../../vendor/foliate-js/view.js'
import type { EPUB, TocItem } from '../../vendor/foliate-js/epub.js'
import { errorKey, readerApi } from '../ipc'
import type { ReaderSettings, ReadingPosition } from '../ipc.generated'
import { applyAppearance, defaultSettings, palette } from './appearance'
import { loadEpub } from './epubLoader'
import { DebouncedWriter } from './persistence'
import { ContentsList, ReaderSettingsPanel } from './ReaderControls'
import './reader.css'

type Panel = 'contents' | 'search' | 'appearance'

interface ReaderLocation {
  fraction: number
  chapter?: TocItem | undefined
  section: { current: number; total: number }
  pagesRemaining?: number | undefined
}

interface SearchGroup {
  label: string
  subitems: SearchMatch[]
}

function editable(target: EventTarget | null) {
  if (!target || !('closest' in target) || typeof target.closest !== 'function')
    return false
  return Boolean(
    target.closest(
      'input, textarea, select, button, a[href], [contenteditable="true"]',
    ),
  )
}

function keyAction(event: KeyboardEvent, view: View) {
  if (
    event.defaultPrevented ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    editable(event.target)
  )
    return
  switch (event.key) {
    case 'ArrowLeft':
      return () => view.goLeft()
    case 'ArrowRight':
      return () => view.goRight()
    case 'ArrowUp':
    case 'PageUp':
      return () => view.prev()
    case 'ArrowDown':
    case 'PageDown':
      return () => view.next()
    case ' ':
      return () => (event.shiftKey ? view.prev() : view.next())
  }
}

export function Reader({
  id,
  title,
  onBack,
}: {
  id: string
  title: string
  onBack: () => void
}) {
  const { t } = useTranslation()
  const target = useRef<HTMLDivElement>(null)
  const viewRef = useRef<View | null>(null)
  const darkMedia = useMemo(
    () => matchMedia('(prefers-color-scheme: dark)'),
    [],
  )
  const [isDark, setDark] = useState(darkMedia.matches)
  const [settings, setSettings] = useState(defaultSettings)
  const [ready, setReady] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [warning, setWarning] = useState(false)
  const [location, setLocation] = useState<ReaderLocation | null>(null)
  const [markers, setMarkers] = useState<number[]>([])
  const [toc, setToc] = useState<TocItem[]>([])
  const [panel, setPanel] = useState<Panel | null>(null)
  const [chrome, setChrome] = useState(true)
  const [closing, setClosing] = useState(false)
  const [seek, setSeek] = useState<number | null>(null)
  const seekTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [query, setQuery] = useState('')
  const [searchGroups, setSearchGroups] = useState<SearchGroup[]>([])
  const [searched, setSearched] = useState(false)
  const [searchProgress, setSearchProgress] = useState<number | null>(null)
  const searchAbort = useRef<AbortController | null>(null)
  const preferences = useRef(defaultSettings)
  const positionWriter = useMemo(
    () =>
      new DebouncedWriter<ReadingPosition>(
        (position) => readerApi.savePosition(id, position),
        () => setWarning(true),
      ),
    [id],
  )
  const settingsWriter = useMemo(
    () =>
      new DebouncedWriter<ReaderSettings>(readerApi.saveSettings, () =>
        setWarning(true),
      ),
    [],
  )
  const flush = useCallback(async () => {
    await Promise.all([positionWriter.flush(), settingsWriter.flush()])
  }, [positionWriter, settingsWriter])

  useEffect(() => {
    const update = () => setDark(darkMedia.matches)
    darkMedia.addEventListener('change', update)
    return () => darkMedia.removeEventListener('change', update)
  }, [darkMedia])

  useEffect(() => {
    if (viewRef.current && ready)
      applyAppearance(viewRef.current, settings, isDark)
  }, [isDark, ready, settings])

  useEffect(() => {
    const host = target.current
    if (!host) return
    const lifetime = new AbortController()
    const { signal } = lifetime
    let book: EPUB | undefined
    let view: View | undefined

    const changePage = (event: KeyboardEvent) => {
      if (!view) return
      const action = keyAction(event, view)
      if (action) {
        event.preventDefault()
        void action().catch(() => setProblem('reader.failed'))
      }
    }

    const open = async () => {
      const [descriptor, saved] = await Promise.all([
        readerApi.open(id),
        readerApi.settings(),
      ])
      if (signal.aborted) return
      book = await loadEpub(id, descriptor)
      if (signal.aborted) return
      view = new View()
      viewRef.current = view
      host.append(view)
      preferences.current = saved
      setSettings(saved)
      view.addEventListener(
        'external-link',
        (event) => event.preventDefault(),
        { signal },
      )
      view.addEventListener(
        'relocate',
        (event) => {
          const detail = (event as CustomEvent<Relocation>).detail
          const fraction = Number.isFinite(detail.fraction)
            ? Math.max(0, Math.min(1, detail.fraction))
            : 0
          const page = view?.renderer?.page
          const pages = view?.renderer?.pages
          setLocation({
            fraction,
            chapter: detail.tocItem,
            section: detail.section,
            pagesRemaining:
              typeof page === 'number' &&
              typeof pages === 'number' &&
              preferences.current.flow === 'paginated'
                ? Math.max(0, pages - page - 2)
                : undefined,
          })
          if (detail.cfi)
            positionWriter.schedule({
              cfi: detail.cfi,
              fraction,
              finished: fraction >= 0.999 && view?.renderer?.atEnd === true,
            })
        },
        { signal },
      )
      view.addEventListener(
        'load',
        (event) => {
          const { doc } = (event as CustomEvent<SectionLoad>).detail
          if (!doc.documentElement.lang && descriptor.language)
            doc.documentElement.lang = descriptor.language
          doc.addEventListener('keydown', changePage, { signal })
          let touch: { x: number; y: number } | null = null
          doc.addEventListener(
            'pointerdown',
            (pointer) => {
              touch =
                pointer.pointerType === 'touch'
                  ? { x: pointer.clientX, y: pointer.clientY }
                  : null
            },
            { signal },
          )
          doc.addEventListener(
            'pointercancel',
            () => {
              touch = null
            },
            { signal },
          )
          doc.addEventListener(
            'pointerup',
            (pointer) => {
              const start = touch
              touch = null
              if (
                !start ||
                editable(pointer.target) ||
                !doc.getSelection()?.isCollapsed ||
                Math.hypot(
                  start.x - pointer.clientX,
                  start.y - pointer.clientY,
                ) > 12
              )
                return
              const width = doc.defaultView?.innerWidth ?? 0
              if (
                preferences.current.flow === 'paginated' &&
                width &&
                pointer.clientX < width * 0.18
              ) {
                void view?.goLeft().catch(() => setProblem('reader.failed'))
              } else if (
                preferences.current.flow === 'paginated' &&
                width &&
                pointer.clientX > width * 0.82
              ) {
                void view?.goRight().catch(() => setProblem('reader.failed'))
              } else {
                setChrome((visible) => !visible)
                setPanel(null)
              }
            },
            { signal },
          )
        },
        { signal },
      )
      window.addEventListener('keydown', changePage, { signal })
      await view.open(book)
      if (signal.aborted) return
      applyAppearance(view, saved, darkMedia.matches)
      const savedPosition = descriptor.cfi
      try {
        await view.init({
          ...(savedPosition ? { lastLocation: savedPosition } : {}),
          showTextStart: false,
        })
      } catch (error) {
        if (!savedPosition) throw error
        await view.goToTextStart()
      }
      if (!view.lastLocation) throw new Error('No renderable EPUB location')
      if (signal.aborted) return
      setToc(book.toc ?? [])
      setMarkers(
        view
          .getSectionFractions()
          .slice(1, -1)
          .filter((value) => value > 0 && value < 1),
      )
      setReady(true)
    }

    const opening = open().catch((error: unknown) => {
      if (signal.aborted) return
      const key = errorKey(error)
      setProblem(key === 'errors.unexpected' ? 'reader.failed' : key)
    })
    return () => {
      lifetime.abort()
      if (viewRef.current === view) viewRef.current = null
      view?.remove()
      void opening.then(() => {
        view?.close()
        book?.destroy()
      })
    }
  }, [darkMedia, id, positionWriter])

  useEffect(() => {
    let disposed = false
    let disposeWindow: (() => void) | undefined
    const applicationWindow = getCurrentWindow()
    void applicationWindow
      .onCloseRequested(async (event) => {
        event.preventDefault()
        try {
          await flush()
          await applicationWindow.destroy()
        } catch {
          setWarning(true)
        }
      })
      .then((dispose) => {
        if (disposed) dispose()
        else disposeWindow = dispose
      })
      .catch(() => setWarning(true))

    const save = () => void flush().catch(() => setWarning(true))
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') save()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', save)
    return () => {
      disposed = true
      disposeWindow?.()
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', save)
      if (seekTimer.current !== null) clearTimeout(seekTimer.current)
      searchAbort.current?.abort()
      void flush().catch(() => undefined)
    }
  }, [flush])

  async function back() {
    setClosing(true)
    try {
      await flush()
      onBack()
    } catch {
      setWarning(true)
      setClosing(false)
    }
  }

  function navigate(navigation: (view: View) => Promise<unknown>) {
    if (viewRef.current)
      void navigation(viewRef.current).catch(() => setProblem('reader.failed'))
  }

  function openTarget(href: string) {
    setPanel(null)
    navigate((view) => view.goTo(href))
  }

  function moveProgress(value: number) {
    setSeek(value)
    if (seekTimer.current !== null) clearTimeout(seekTimer.current)
    seekTimer.current = setTimeout(() => {
      navigate(async (view) => {
        await view.goToFraction(value)
        setSeek(null)
      })
    }, 150)
  }

  async function search() {
    const view = viewRef.current
    const needle = query.trim().replace(/\s+/g, ' ')
    if (!view || !needle || searchAbort.current) return
    const controller = new AbortController()
    searchAbort.current = controller
    setSearched(false)
    setSearchGroups([])
    setSearchProgress(0)
    try {
      for await (const item of view.search({
        query: needle,
        matchCase: false,
        matchDiacritics: false,
        locales: 'en',
      })) {
        if (controller.signal.aborted || item === 'done') break
        if ('progress' in item) setSearchProgress(item.progress)
        else setSearchGroups((groups) => [...groups, item])
      }
      if (!controller.signal.aborted) setSearched(true)
    } catch {
      if (!controller.signal.aborted) setProblem('reader.failed')
    } finally {
      searchAbort.current = null
      if (!controller.signal.aborted) setSearchProgress(null)
    }
  }

  const progress = seek ?? location?.fraction ?? 0
  const colors = palette(settings.theme, isDark)
  const markerInterval = Math.max(1, Math.ceil(markers.length / 120))
  return (
    <main
      className="reader-shell"
      data-reader-theme={settings.theme}
      style={{ backgroundColor: colors.paper, color: colors.ink }}
    >
      {chrome ? (
        <header className="reader-toolbar">
          <button
            type="button"
            className="button"
            onClick={() => void back()}
            disabled={closing}
          >
            {t('reader.back')}
          </button>
          <h1>{title}</h1>
          <nav className="reader-tools" aria-label={t('reader.appearance')}>
            {(['contents', 'search', 'appearance'] as const).map((name) => (
              <button
                type="button"
                className="button"
                key={name}
                disabled={!ready}
                aria-expanded={panel === name}
                onClick={() => setPanel(panel === name ? null : name)}
              >
                {t(`reader.${name}`)}
              </button>
            ))}
          </nav>
        </header>
      ) : (
        <button
          className="button reader-reveal"
          type="button"
          onClick={() => setChrome(true)}
        >
          {t('reader.showControls')}
        </button>
      )}

      {warning && (
        <p className="reader-warning" role="alert">
          {t('reader.saveFailed')}{' '}
          <button
            className="text-button"
            type="button"
            onClick={() =>
              void flush()
                .then(() => setWarning(false))
                .catch(() => undefined)
            }
          >
            {t('retry')}
          </button>
        </p>
      )}

      <div className="reader-body">
        {panel && (
          <aside className="reader-panel" aria-label={t(`reader.${panel}`)}>
            <div className="reader-panel-header">
              <h2>{t(`reader.${panel}`)}</h2>
              <button
                type="button"
                className="text-button"
                onClick={() => setPanel(null)}
              >
                {t('close')}
              </button>
            </div>
            {panel === 'contents' &&
              (toc.length ? (
                <ContentsList
                  entries={toc}
                  active={location?.chapter?.id}
                  open={openTarget}
                />
              ) : (
                <p className="muted">{t('reader.emptyToc')}</p>
              ))}
            {panel === 'appearance' && (
              <ReaderSettingsPanel
                settings={settings}
                change={(value) => {
                  preferences.current = value
                  setSettings(value)
                  settingsWriter.schedule(value)
                }}
              />
            )}
            {panel === 'search' && (
              <>
                <form
                  className="reader-search"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void search()
                  }}
                >
                  <input
                    type="search"
                    aria-label={t('reader.query')}
                    placeholder={t('reader.query')}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <button
                    type="submit"
                    className="button primary"
                    disabled={searchProgress !== null || !query.trim()}
                  >
                    {t('reader.find')}
                  </button>
                </form>
                {searchProgress !== null && (
                  <p className="muted" role="status">
                    {t('reader.finding', {
                      percent: Math.round(searchProgress * 100),
                    })}
                  </p>
                )}
                {searched && !searchGroups.length && (
                  <p className="muted">{t('reader.noResults')}</p>
                )}
                <ul className="reader-results">
                  {searchGroups.flatMap((group) =>
                    group.subitems.map(({ cfi, excerpt }) => (
                      <li key={cfi}>
                        <button type="button" onClick={() => openTarget(cfi)}>
                          {group.label && <span>{group.label}</span>}
                          {excerpt.pre}
                          <mark>{excerpt.match}</mark>
                          {excerpt.post}
                        </button>
                      </li>
                    )),
                  )}
                </ul>
              </>
            )}
          </aside>
        )}
        <div className="reader-stage">
          <div className="reader-page" ref={target} />
          {problem && (
            <p className="reader-message" role="alert">
              {t(problem)}
            </p>
          )}
          {!problem && !ready && (
            <p className="reader-message" role="status">
              {t('reader.loading')}
            </p>
          )}
        </div>
      </div>

      {chrome && ready && (
        <footer className="reader-footer">
          <button
            type="button"
            className="button reader-arrow"
            aria-label={t('reader.prev')}
            onClick={() => navigate((view) => view.prev())}
          >
            ←
          </button>
          <div className="reader-progress">
            <div className="reader-ticks" aria-hidden="true">
              {markers.map(
                (value, index) =>
                  index % markerInterval === 0 && (
                    <i key={index} style={{ left: `${value * 100}%` }} />
                  ),
              )}
            </div>
            <input
              type="range"
              min="0"
              max="1"
              step="0.001"
              value={progress}
              onChange={(event) => moveProgress(event.target.valueAsNumber)}
              aria-label={t('reader.seek')}
              aria-valuetext={t('reader.percent', {
                percent: Math.round(progress * 100),
              })}
            />
            <div className="reader-caption">
              <span>
                {location?.chapter?.label ||
                  (location?.section &&
                    t('reader.section', {
                      current: location.section.current + 1,
                      total: location.section.total,
                    }))}
              </span>
              {typeof location?.pagesRemaining === 'number' && (
                <span>
                  {t('reader.remaining', { count: location.pagesRemaining })}
                </span>
              )}
              <output>
                {t('reader.percent', { percent: Math.round(progress * 100) })}
              </output>
            </div>
          </div>
          <button
            type="button"
            className="button reader-arrow"
            aria-label={t('reader.next')}
            onClick={() => navigate((view) => view.next())}
          >
            →
          </button>
        </footer>
      )}
    </main>
  )
}
