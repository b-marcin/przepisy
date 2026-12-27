export async function mapLimited<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>,
  errorPriority: (error: unknown) => number = () => 0): Promise<R[]> {
  const results = new Array<R>(items.length)
  let cursor = 0
  async function worker() {
    while (cursor < items.length) {
      const index = cursor++
      try {
        results[index] = await run(items[index])
      } catch (error) {
        cursor = items.length
        throw error
      }
    }
  }
  const workers = await Promise.allSettled(Array.from({ length: Math.min(limit, items.length) }, worker))
  const failures = workers.filter(worker => worker.status === 'rejected')
  if (failures.length) throw failures.sort((a, b) => errorPriority(b.reason) - errorPriority(a.reason))[0].reason
  return results
}
