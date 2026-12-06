import { useCallback, useEffect, useRef, useState } from 'react'
import type { View } from '../../vendor/foliate-js/view.js'
import { annotationApi, errorKey } from '../ipc'
import type { Annotation, AnnotationDraft } from '../ipc.generated'
import { connectAnnotations, type AnnotationAnchor } from './annotations'

interface Selection extends AnnotationAnchor {
  index: number
}

export function useReaderAnnotations(id: string, view: View | null) {
  const [items, setItems] = useState<Annotation[]>([])
  const [loaded, setLoaded] = useState(false)
  const [revision, setRevision] = useState(0)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pending = useRef<Promise<boolean> | null>(null)
  const selectedDocument = useRef<Document | null>(null)
  const overlay = useRef<ReturnType<typeof connectAnnotations> | null>(null)

  useEffect(() => {
    let active = true
    void annotationApi.list(id).then(
      (results) => {
        if (!active) return
        setItems(results)
        setLoaded(true)
      },
      () => {
        if (active) setFeedback('reader.annotationsLoadFailed')
      },
    )
    return () => {
      active = false
    }
  }, [id, revision])

  useEffect(() => {
    if (!view) return
    const lifetime = new AbortController()
    overlay.current = connectAnnotations(view, lifetime.signal, () =>
      setFeedback('reader.annotationDrawFailed'),
    )
    return () => {
      lifetime.abort()
      overlay.current = null
    }
  }, [view])

  useEffect(() => {
    overlay.current?.(items)
  }, [items, view])

  const clearSelection = useCallback(() => {
    selectedDocument.current?.getSelection()?.removeAllRanges()
    selectedDocument.current = null
    setSelection(null)
  }, [])

  const observe = useCallback(
    (doc: Document, index: number, reader: View, signal: AbortSignal) => {
      function update() {
        const selection = doc.getSelection()
        const text = selection?.toString().trim()
        if (!selection?.rangeCount || selection.isCollapsed || !text) {
          if (selectedDocument.current === doc) {
            selectedDocument.current = null
            setSelection(null)
          }
          return
        }
        try {
          const cfi = reader.getCFI(index, selection.getRangeAt(0))
          selectedDocument.current = doc
          setSelection({ cfi, text, index })
        } catch {
          selectedDocument.current = null
          setSelection(null)
        }
      }
      doc.addEventListener('selectionchange', update, { signal })
      doc.addEventListener(
        'keydown',
        (event) => {
          if (event.key === 'Escape' && !doc.getSelection()?.isCollapsed)
            clearSelection()
        },
        { signal },
      )
    },
    [clearSelection],
  )

  const flush = useCallback(async () => {
    await pending.current
  }, [])

  function mutate(task: () => Promise<void>) {
    if (!loaded || pending.current) return Promise.resolve(false)
    setFeedback(null)
    setBusy(true)
    const operation = task()
      .then(() => true)
      .catch((error: unknown) => {
        setFeedback(errorKey(error))
        return false
      })
      .finally(() => {
        pending.current = null
        setBusy(false)
      })
    pending.current = operation
    return operation
  }

  return {
    items,
    loaded,
    busy,
    feedback,
    selection,
    observe,
    clearSelection,
    flush,
    dismissFeedback: () => setFeedback(null),
    retry: () => {
      setFeedback(null)
      setRevision((value) => value + 1)
    },
    save: (draft: AnnotationDraft) =>
      mutate(async () => {
        const annotation = await annotationApi.save(id, draft)
        setItems((current) =>
          current.some((item) => item.id === annotation.id)
            ? current.map((item) =>
                item.id === annotation.id ? annotation : item,
              )
            : [annotation, ...current],
        )
      }),
    remove: (annotationId: string) =>
      mutate(async () => {
        await annotationApi.remove(id, annotationId)
        setItems((current) =>
          current.filter((item) => item.id !== annotationId),
        )
      }),
    copy: async (text: string) => {
      try {
        await navigator.clipboard.writeText(text)
        clearSelection()
      } catch {
        setFeedback('reader.copyFailed')
      }
    },
  }
}
