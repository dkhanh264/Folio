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
import {
  AnnotationsIcon,
  BookmarkIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  ControlsIcon,
  HeadphonesIcon,
  ListIcon,
  SearchIcon,
  SlidersIcon,
  TypeIcon,
} from '../components/Icons'
import { errorKey, readerApi, speechApi, type VoicePack } from '../ipc'
import type {
  ReaderSettings,
  ReadingPosition,
  VoiceLibrary,
} from '../ipc.generated'
import {
  AnnotationList,
  NoteEditor,
  SelectionTools,
  type NoteEditorDraft,
} from './AnnotationControls'
import { bookmarkOnPage, bookmarkPage, type BookmarkPage } from './annotations'
import { applyAppearance, defaultSettings, palette } from './appearance'
import { loadEpub } from './epubLoader'
import { NarrationPlayer, NarrationSettings } from './NarrationControls'
import { defaultNarrationOptions, idleNarration, Narrator } from './narration'
import { DebouncedWriter } from './persistence'
import { ContentsList, ReaderSettingsPanel } from './ReaderControls'
import { useReaderAnnotations } from './useReaderAnnotations'
import './reader.css'

type Panel = 'contents' | 'search' | 'annotations' | 'appearance' | 'narration'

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
    (event.shiftKey && event.key.startsWith('Arrow')) ||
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
  const [reader, setReader] = useState<View | null>(null)
  const narrator = useRef<Narrator | null>(null)
  const [speech, setSpeech] = useState(idleNarration)
  const [voiceLibrary, setVoiceLibrary] = useState<VoiceLibrary>({
    voices: [],
    zeroTtsDownloadable: false,
    vieNeuDownloadable: [],
  })
  const [downloadBusy, setDownloadBusy] = useState<VoicePack | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const [speechOptions, setSpeechOptions] = useState(defaultNarrationOptions)
  const ready = reader !== null
  const annotations = useReaderAnnotations(id, reader)
  const {
    observe: observeSelection,
    clearSelection,
    flush: flushAnnotations,
  } = annotations
  const [page, setPage] = useState<BookmarkPage | null>(null)
  const [noteDraft, setNoteDraft] = useState<NoteEditorDraft | null>(null)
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
    await Promise.all([
      positionWriter.flush(),
      settingsWriter.flush(),
      flushAnnotations(),
    ])
  }, [flushAnnotations, positionWriter, settingsWriter])

  const updateVoiceLibrary = useCallback((library: VoiceLibrary) => {
    setVoiceLibrary(library)
    const first = library.voices[0]
    if (first)
      setSpeechOptions((previous) =>
        library.voices.some((voice) => voice.id === previous.voiceId)
          ? previous
          : { ...previous, voiceId: first.id },
      )
  }, [])

  useEffect(() => {
    if (!reader) return
    let active = true
    const engine = new Narrator(reader, setSpeech, (cfi, location) => {
      const fraction = Number.isFinite(location.fraction)
        ? location.fraction
        : 0
      positionWriter.schedule({
        cfi,
        fraction,
        finished: fraction >= 0.999 && reader.renderer?.atEnd === true,
      })
    })
    narrator.current = engine
    void speechApi
      .voices()
      .then((result) => {
        if (active) updateVoiceLibrary(result)
      })
      .catch(() => undefined)
    return () => {
      active = false
      engine.dispose()
      narrator.current = null
    }
  }, [positionWriter, reader, updateVoiceLibrary])

  useEffect(() => {
    narrator.current?.setOptions(speechOptions)
  }, [reader, speechOptions])

  useEffect(() => {
    if (reader && voiceLibrary.voices.length)
      narrator.current?.enablePreparation()
  }, [reader, voiceLibrary.voices.length])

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
        clearSelection()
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
          if (detail.cfi && view) {
            positionWriter.schedule({
              cfi: detail.cfi,
              fraction,
              finished: fraction >= 0.999 && view?.renderer?.atEnd === true,
            })
            setPage(bookmarkPage(view, detail))
          }
        },
        { signal },
      )
      view.addEventListener(
        'load',
        (event) => {
          const { doc, index } = (event as CustomEvent<SectionLoad>).detail
          if (view) observeSelection(doc, index, view, signal)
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
      setReader(view)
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
  }, [clearSelection, darkMedia, id, observeSelection, positionWriter])

  useEffect(() => {
    let disposed = false
    let disposeWindow: (() => void) | undefined
    const applicationWindow = getCurrentWindow()
    void applicationWindow
      .onCloseRequested(async (event) => {
        event.preventDefault()
        try {
          narrator.current?.stop()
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
      narrator.current?.stop()
      await flush()
      onBack()
    } catch {
      setWarning(true)
      setClosing(false)
    }
  }

  function navigate(navigation: (view: View) => Promise<unknown>) {
    clearSelection()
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
  const bookmark = bookmarkOnPage(annotations.items, page)
  const selection =
    annotations.selection?.index === location?.section.current
      ? annotations.selection
      : null
  const bookmarkLabel = t(
    bookmark ? 'reader.removeBookmark' : 'reader.addBookmark',
  )
  const panelName =
    panel === 'narration'
      ? t('speech.options')
      : panel
        ? t(`reader.${panel}`)
        : ''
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
            className="button ghost reader-back"
            onClick={() => void back()}
            disabled={closing}
          >
            <ChevronLeftIcon size={17} />
            <span>{t('reader.back')}</span>
          </button>
          <h1 className="reader-title">{title}</h1>
          <nav className="reader-tools" aria-label={t('reader.controls')}>
            {(
              [
                ['contents', <ListIcon size={17} />],
                ['search', <SearchIcon size={17} />],
                ['annotations', <AnnotationsIcon size={17} />],
                ['appearance', <TypeIcon size={17} />],
              ] as const
            ).map(([name, icon]) => (
              <button
                type="button"
                className="icon-button reader-tool-btn"
                key={name}
                disabled={!ready}
                aria-expanded={panel === name}
                aria-label={t(`reader.${name}`)}
                title={t(`reader.${name}`)}
                onClick={() => setPanel(panel === name ? null : name)}
              >
                {icon}
              </button>
            ))}
            <button
              type="button"
              className="icon-button reader-tool-btn reader-read-aloud"
              disabled={!ready}
              aria-label={t('speech.readAloud')}
              title={t('speech.readAloud')}
              onClick={() => {
                if (speech.status === 'idle') void narrator.current?.start()
                else if (speech.status !== 'loading')
                  setPanel(panel === 'narration' ? null : 'narration')
              }}
              aria-expanded={panel === 'narration'}
            >
              <HeadphonesIcon size={17} />
            </button>
            <button
              type="button"
              className="icon-button reader-tool-btn"
              disabled={!ready}
              aria-expanded={panel === 'narration'}
              aria-label={t('speech.voice')}
              title={t('speech.voice')}
              onClick={() =>
                setPanel(panel === 'narration' ? null : 'narration')
              }
            >
              <SlidersIcon size={17} />
            </button>
            <button
              type="button"
              className="icon-button reader-tool-btn reader-bookmark"
              disabled={
                !ready || !page || !annotations.loaded || annotations.busy
              }
              aria-pressed={Boolean(bookmark)}
              aria-label={bookmarkLabel}
              title={bookmarkLabel}
              onClick={() => {
                if (bookmark) void annotations.remove(bookmark.id)
                else if (page)
                  void annotations.save({
                    kind: 'bookmark',
                    cfi: page.cfi,
                    text: page.text,
                    note: null,
                    color: null,
                  })
              }}
            >
              <BookmarkIcon size={17} filled={Boolean(bookmark)} />
            </button>
          </nav>
        </header>
      ) : (
        <button
          className="icon-button reader-reveal"
          type="button"
          aria-label={t('reader.showControls')}
          title={t('reader.showControls')}
          onClick={() => setChrome(true)}
        >
          <ControlsIcon size={17} />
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
          <aside className="reader-panel" aria-label={panelName}>
            <div className="reader-panel-header">
              <h2>{panelName}</h2>
              <button
                type="button"
                className="icon-button"
                aria-label={t('close')}
                title={t('close')}
                onClick={() => setPanel(null)}
              >
                <CloseIcon size={16} />
              </button>
            </div>
            <div className="reader-panel-body">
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
              {panel === 'narration' && (
                <NarrationSettings
                  library={voiceLibrary}
                  downloadBusy={downloadBusy}
                  downloadError={downloadError}
                  onVoiceImported={(voice) =>
                    setVoiceLibrary((library) =>
                      library.voices.some(({ id }) => id === voice.id)
                        ? library
                        : { ...library, voices: [...library.voices, voice] },
                    )
                  }
                  download={(pack) => {
                    setDownloadBusy(pack)
                    setDownloadError(null)
                    void speechApi
                      .downloadVoice(pack)
                      .then(updateVoiceLibrary)
                      .catch((error: unknown) =>
                        setDownloadError(errorKey(error)),
                      )
                      .finally(() => setDownloadBusy(null))
                  }}
                  options={speechOptions}
                  change={setSpeechOptions}
                  narrator={narrator.current}
                  active={speech.sentence !== null}
                />
              )}
              {panel === 'annotations' &&
                (annotations.loaded ? (
                  <AnnotationList
                    items={annotations.items}
                    busy={annotations.busy}
                    jump={openTarget}
                    edit={({ cfi, text, note }) => {
                      annotations.dismissFeedback()
                      setNoteDraft({ cfi, text, note })
                    }}
                    remove={(id) => void annotations.remove(id)}
                  />
                ) : (
                  <p className="muted" role="status">
                    {t(annotations.feedback ?? 'reader.annotationsLoading')}
                  </p>
                ))}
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
                            {group.label && (
                              <span className="reader-result-chapter">
                                {group.label}
                              </span>
                            )}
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
            </div>
          </aside>
        )}
        <div className="reader-stage">
          <div className="reader-page" ref={target} />
          {speech.error && (
            <div className="reader-annotation-feedback" role="alert">
              {t(speech.error)}
              <button
                className="text-button"
                type="button"
                onClick={() => setPanel('narration')}
              >
                {t('speech.options')}
              </button>
              <button
                className="text-button"
                type="button"
                onClick={() => narrator.current?.stop()}
              >
                {t('close')}
              </button>
            </div>
          )}
          {annotations.feedback && !noteDraft && (
            <div className="reader-annotation-feedback" role="alert">
              {t(annotations.feedback)}
              {annotations.feedback === 'reader.annotationsLoadFailed' ? (
                <button
                  className="text-button"
                  type="button"
                  onClick={annotations.retry}
                >
                  {t('retry')}
                </button>
              ) : (
                <button
                  className="text-button"
                  type="button"
                  onClick={annotations.dismissFeedback}
                >
                  {t('close')}
                </button>
              )}
            </div>
          )}
          {selection && !noteDraft && (
            <SelectionTools
              disabled={annotations.busy || !annotations.loaded}
              highlight={(color) => {
                const { cfi, text } = selection
                void annotations
                  .save({ kind: 'highlight', cfi, text, color, note: null })
                  .then((saved) => {
                    if (saved) clearSelection()
                  })
              }}
              note={() => {
                const { cfi, text } = selection
                const existing = annotations.items.find(
                  (item) => item.kind === 'note' && item.cfi === cfi,
                )
                annotations.dismissFeedback()
                setNoteDraft({ cfi, text, note: existing?.note ?? null })
                clearSelection()
              }}
              copy={() => void annotations.copy(selection.text)}
              readFromHere={() => {
                void narrator.current?.start(selection.cfi)
                clearSelection()
              }}
              dismiss={clearSelection}
            />
          )}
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
      {noteDraft && (
        <NoteEditor
          draft={noteDraft}
          busy={annotations.busy}
          feedback={annotations.feedback}
          close={() => {
            annotations.dismissFeedback()
            setNoteDraft(null)
          }}
          save={(note) => {
            const { cfi, text } = noteDraft
            void annotations
              .save({ kind: 'note', cfi, text, note, color: null })
              .then((saved) => {
                if (saved) setNoteDraft(null)
              })
          }}
        />
      )}

      {chrome && ready && (
        <footer className="reader-footer">
          <button
            type="button"
            className="icon-button reader-arrow"
            aria-label={t('reader.prev')}
            title={t('reader.prev')}
            onClick={() => navigate((view) => view.prev())}
          >
            <ChevronLeftIcon size={17} />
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
              <div className="reader-caption-meta">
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
          </div>
          <button
            type="button"
            className="icon-button reader-arrow"
            aria-label={t('reader.next')}
            title={t('reader.next')}
            onClick={() => navigate((view) => view.next())}
          >
            <ChevronRightIcon size={17} />
          </button>
        </footer>
      )}
      {speech.status !== 'idle' && (
        <NarrationPlayer
          state={speech}
          narrator={narrator.current}
          openSettings={() =>
            setPanel(panel === 'narration' ? null : 'narration')
          }
        />
      )}
    </main>
  )
}
