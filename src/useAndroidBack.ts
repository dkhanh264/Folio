import { useEffect, useLayoutEffect, useRef } from 'react'
import { onBackButtonPress } from '@tauri-apps/api/app'
import { isTauri } from '@tauri-apps/api/core'

export const isAndroid = isTauri() && /Android/i.test(navigator.userAgent)

// Leave the root library to Android so its normal Back gesture can background
// the task. Keep one listener while nested UI changes (including busy dialogs).
export function useAndroidBack(enabled: boolean, back: () => void) {
  const current = useRef(back)
  useLayoutEffect(() => {
    current.current = back
  })
  useEffect(() => {
    if (!enabled || !isAndroid) return
    let disposed = false
    const listener = onBackButtonPress(() => {
      if (disposed) return
      const dialog = document.querySelector('dialog[open]')
      if (dialog) {
        dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
        return
      }
      current.current()
    })
    return () => {
      disposed = true
      void listener.then((handle) => handle.unregister())
    }
  }, [enabled])
}
