import { useCallback, useLayoutEffect, useRef } from 'react'

export function initialBookMode(saved: string | null) {
  return saved === 'text' ? 'text' : '3d'
}

// Match the closed 157 × 222 mm board to the orthographic camera in Folio.js.
export function closedBoardHeight(
  width: number,
  height: number,
  single: boolean,
) {
  return 222 * Math.min(height / 268, width / (single ? 210 : 268 * 1.4))
}

export function deferPageLayout() {
  return window.innerWidth < 768 || matchMedia('(pointer: coarse)').matches
}

// Give the shelf lift exclusive use of the main thread on touch screens.
// A cancelled book must never leave a pending pagination job behind.
export function useBookLift(active: boolean) {
  const pending = useRef(new Set<() => void>())
  const lifting = useRef(active)
  useLayoutEffect(() => {
    lifting.current = active
    const waiters = pending.current
    if (!active) for (const finish of waiters) finish()
    return () => {
      for (const finish of waiters) finish()
    }
  }, [active])
  return useCallback((signal: AbortSignal) => {
    if (!lifting.current || signal.aborted || !deferPageLayout())
      return Promise.resolve()
    return new Promise<void>((resolve) => {
      const finish = () => {
        signal.removeEventListener('abort', finish)
        pending.current.delete(finish)
        resolve()
      }
      pending.current.add(finish)
      signal.addEventListener('abort', finish, { once: true })
    })
  }, [])
}

export function afterCoverPaint() {
  return new Promise<void>((resolve) => {
    if (document.hidden) return resolve()
    let frame = 0
    const finish = () => {
      clearTimeout(limit)
      cancelAnimationFrame(frame)
      resolve()
    }
    const limit = setTimeout(finish, 66)
    frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(finish)
    })
  })
}
