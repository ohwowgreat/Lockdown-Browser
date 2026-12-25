// Counts attempts per key over a fixed window. Kept in memory: a restart only
// gives an attacker a few more tries.
export function createLimiter(windowMs, now = Date.now) {
  const entries = new Map()
  const live = key => {
    const e = entries.get(key)
    if (e && e.until <= now()) { entries.delete(key); return null }
    return e
  }
  return {
    // Milliseconds until the key may try again, 0 if it may now.
    wait(key, max) {
      const e = live(key)
      return e && e.count >= max ? e.until - now() : 0
    },
    add(key) {
      const e = live(key)
      if (e) { e.count++; return }
      if (entries.size >= 10000) {
        for (const k of [...entries.keys()]) live(k)
        // Still full: drop the oldest, so made-up emails cannot use up memory.
        if (entries.size >= 10000) entries.delete(entries.keys().next().value)
      }
      entries.set(key, { count: 1, until: now() + windowMs })
    },
    undo(key) { const e = live(key); if (e && --e.count <= 0) entries.delete(key) },
    clear(key) { entries.delete(key) },
  }
}
