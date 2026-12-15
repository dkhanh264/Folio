import { useEffect, useState } from 'react'
import { isTauri } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { libraryApi } from './ipc'
import { useLibrary } from './libraryStore'
import { isAndroid } from './useAndroidBack'

export function useFileImports() {
  const enqueue = useLibrary((state) => state.enqueueImport)
  const report = useLibrary((state) => state.reportImportError)
  const [isDragging, setIsDragging] = useState(false)

  useEffect(() => {
    if (!isTauri() || isAndroid) return
    let disposed = false
    const cleanup: UnlistenFn[] = []

    const receive = () => {
      if (!disposed) void libraryApi.takeOpenFiles().then(enqueue).catch(report)
    }
    const register = (
      registration: Promise<UnlistenFn>,
      ready?: () => void,
    ) => {
      void registration
        .then((unlisten) => {
          if (disposed) unlisten()
          else {
            cleanup.push(unlisten)
            ready?.()
          }
        })
        .catch((error: unknown) => {
          if (!disposed) report(error)
        })
    }

    register(listen('folio-open-files', receive), receive)
    register(
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        setIsDragging(payload.type === 'enter' || payload.type === 'over')
        if (payload.type === 'drop') enqueue(payload.paths)
      }),
    )

    return () => {
      disposed = true
      cleanup.forEach((unlisten) => unlisten())
    }
  }, [enqueue, report])

  return isDragging
}
