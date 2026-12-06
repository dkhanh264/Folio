export class DebouncedWriter<T> {
  private pending: { value: T } | null = null
  private active: Promise<void> | null = null
  private timeout: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly write: (value: T) => Promise<void>,
    private readonly report: (error: unknown) => void,
    private readonly delay = 250,
  ) {}

  schedule(value: T) {
    this.pending = { value }
    if (this.timeout !== null) clearTimeout(this.timeout)
    this.timeout = setTimeout(
      () => void this.flush().catch(this.report),
      this.delay,
    )
  }

  async flush(): Promise<void> {
    if (this.timeout !== null) clearTimeout(this.timeout)
    this.timeout = null
    while (this.pending || this.active) {
      this.active ??= this.drain().finally(() => {
        this.active = null
      })
      await this.active
    }
  }

  private async drain() {
    while (this.pending) {
      const next = this.pending
      this.pending = null
      try {
        await this.write(next.value)
      } catch (error) {
        this.pending ??= next
        throw error
      }
    }
  }
}
