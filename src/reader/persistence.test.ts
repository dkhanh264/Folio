import { afterEach, describe, expect, it, vi } from 'vitest'
import { DebouncedWriter } from './persistence'

afterEach(() => vi.useRealTimers())

describe('reader persistence', () => {
  it('coalesces relocations and flushes the newest position on exit', async () => {
    vi.useFakeTimers()
    const write = vi.fn<(value: string) => Promise<void>>(async () => undefined)
    const writer = new DebouncedWriter(write, () => undefined)
    writer.schedule('first CFI')
    writer.schedule('current CFI')
    expect(write).not.toHaveBeenCalled()
    await writer.flush()
    expect(write).toHaveBeenCalledExactlyOnceWith('current CFI')
    await vi.runAllTimersAsync()
    expect(write).toHaveBeenCalledTimes(1)
  })

  it('serializes writes and retries a failed position', async () => {
    vi.useFakeTimers()
    let complete: () => void = () => undefined
    const first = new Promise<void>((resolve) => {
      complete = resolve
    })
    const write = vi
      .fn<(value: number) => Promise<void>>(async () => undefined)
      .mockImplementationOnce(() => first)
      .mockRejectedValueOnce(new Error('locked'))
    const writer = new DebouncedWriter(write, () => undefined)
    writer.schedule(1)
    const initial = writer.flush()
    writer.schedule(2)
    const exit = writer.flush()
    expect(write).toHaveBeenCalledTimes(1)
    complete()
    await expect(initial).rejects.toThrow('locked')
    await expect(exit).rejects.toThrow('locked')
    await writer.flush()
    expect(write.mock.calls).toEqual([[1], [2], [2]])
  })
})
