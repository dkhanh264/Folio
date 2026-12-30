import { afterEach, expect, it, vi } from 'vitest'
import {
  afterCoverPaint,
  closedBoardHeight,
  deferPageLayout,
  initialBookMode,
} from './bookMotion'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('uses the same starting mode across devices and keeps the reader choice', () => {
  expect(initialBookMode(null)).toBe('3d')
  expect(initialBookMode('text')).toBe('text')
  expect(initialBookMode('3d')).toBe('3d')
})

it('matches the closed model on phones and desktop without clipping the board', () => {
  expect(closedBoardHeight(390, 844, true)).toBeCloseTo((390 * 222) / 210)
  expect(closedBoardHeight(844, 390, true)).toBeCloseTo((390 * 222) / 268)
  expect(closedBoardHeight(1000, 800, false)).toBeCloseTo(
    ((1000 / 1.4) * 222) / 268,
  )
})

it('defers layout for both narrow windows and touch tablets during the shelf lift', () => {
  const screen = { innerWidth: 360 }
  vi.stubGlobal('window', screen)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  expect(deferPageLayout()).toBe(true)
  screen.innerWidth = 1080
  expect(deferPageLayout()).toBe(false)
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  expect(deferPageLayout()).toBe(true)
})

it('continues opening even if the webview suspends animation frames', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('document', { hidden: false })
  vi.stubGlobal('requestAnimationFrame', () => 27)
  const cancel = vi.fn()
  vi.stubGlobal('cancelAnimationFrame', cancel)
  const painted = afterCoverPaint()
  await vi.advanceTimersByTimeAsync(70)
  await painted
  expect(cancel).toHaveBeenCalledWith(27)
})
