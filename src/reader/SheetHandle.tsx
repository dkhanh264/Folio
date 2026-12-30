import { useRef, type PointerEvent } from 'react'

// Dragging is an alternative to the close button, Escape and Android Back.
export function SheetHandle({ dismiss }: { dismiss: () => void }) {
  const start = useRef<{ id: number; y: number } | null>(null)
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    const panel = event.currentTarget.parentElement
    const drag = start.current
    if (!drag || drag.id !== event.pointerId || !panel) return
    start.current = null
    delete panel.dataset.dragging
    panel.style.removeProperty('transform')
    if (
      event.type === 'pointerup' &&
      event.clientY - drag.y > Math.min(96, panel.clientHeight * 0.25)
    )
      dismiss()
  }
  return (
    <div
      className="sheet-handle"
      aria-hidden="true"
      onPointerDown={(event) => {
        if (!event.isPrimary || event.button !== 0) return
        start.current = { id: event.pointerId, y: event.clientY }
        event.currentTarget.setPointerCapture(event.pointerId)
      }}
      onPointerMove={(event) => {
        const panel = event.currentTarget.parentElement
        if (!panel || start.current?.id !== event.pointerId) return
        panel.dataset.dragging = 'true'
        panel.style.transform =
          'translateY(' + Math.max(0, event.clientY - start.current.y) + 'px)'
      }}
      onPointerUp={finish}
      onLostPointerCapture={finish}
      onPointerCancel={finish}
    />
  )
}
