const crypto = require('node:crypto');

const MAX_CONCURRENT_UPSTREAM = 3;
const MIN_DISPATCH_GAP_MS = 75;

class UpstreamQueue {
  constructor(maxConcurrent = MAX_CONCURRENT_UPSTREAM, minGapMs = MIN_DISPATCH_GAP_MS) {
    this.maxConcurrent = maxConcurrent;
    this.minGapMs = minGapMs;
    this.active = 0;
    this.lastDispatchAt = 0;
    this.waiters = [];
  }

  enqueue(fn) {
    return new Promise((resolve, reject) => {
      this.waiters.push({ fn, resolve, reject });
      this.drain();
    });
  }

  drain() {
    if (this.active >= this.maxConcurrent || this.waiters.length === 0) return;

    const now = Date.now();
    const waitMs = Math.max(0, this.lastDispatchAt + this.minGapMs - now);
    if (waitMs > 0) {
      setTimeout(() => this.drain(), waitMs);
      return;
    }

    const job = this.waiters.shift();
    if (!job) return;
    this.active += 1;
    this.lastDispatchAt = Date.now();

    Promise.resolve()
      .then(() => job.fn())
      .then(job.resolve, job.reject)
      .finally(() => {
        this.active -= 1;
        this.drain();
      });
  }
}

const saavnQueue = new UpstreamQueue();

/**
 * Stale-While-Revalidate + Stale-If-Error cache with single in-flight request per key.
 */
class SwrDiscoveryCache {
  constructor(maxEntries = 300) {
    this.maxEntries = maxEntries;
    this.store = new Map();
    this.inflight = new Map();
  }

  getEntry(key) {
    const entry = this.store.get(key);
    if (!entry) return null;
    this.store.delete(key);
    this.store.set(key, entry);
    return entry;
  }

  set(key, value, ttlMs) {
    if (this.store.has(key)) this.store.delete(key);
    if (this.store.size >= this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest !== undefined) this.store.delete(oldest);
    }
    const now = Date.now();
    const etag = `"${crypto.createHash('sha1').update(JSON.stringify(value)).digest('hex').slice(0, 16)}"`;
    this.store.set(key, {
      value,
      etag,
      fetchedAt: now,
      expiresAt: now + ttlMs,
    });
  }

  async getOrFetch(key, ttlMs, fetcher, options = {}) {
    const { allowStale = true, forceRefresh = false } = options;
    const entry = this.getEntry(key);
    const now = Date.now();

    if (entry && !forceRefresh && now <= entry.expiresAt) {
      return {
        value: entry.value,
        etag: entry.etag,
        fetchedAt: entry.fetchedAt,
        stale: false,
      };
    }

    const run = () => {
      if (this.inflight.has(key)) {
        return this.inflight.get(key);
      }
      const p = Promise.resolve()
        .then(() => fetcher())
        .then((fresh) => {
          if (fresh !== null && fresh !== undefined) {
            this.set(key, fresh, ttlMs);
          }
          return this.getEntry(key);
        })
        .catch((err) => {
          if (allowStale && entry) {
            return { ...entry, stale: true };
          }
          throw err;
        })
        .finally(() => {
          this.inflight.delete(key);
        });
      this.inflight.set(key, p);
      return p;
    };

    if (entry && allowStale && !forceRefresh) {
      // Serve stale immediately and refresh in background
      void run().catch(() => {});
      return {
        value: entry.value,
        etag: entry.etag,
        fetchedAt: entry.fetchedAt,
        stale: true,
      };
    }

    const updated = await run();
    if (!updated) {
      return { value: null, etag: '"empty"', fetchedAt: now, stale: false };
    }
    return {
      value: updated.value,
      etag: updated.etag,
      fetchedAt: updated.fetchedAt,
      stale: Boolean(updated.stale),
    };
  }

  clear() {
    this.store.clear();
    this.inflight.clear();
  }
}

const discoveryCache = new SwrDiscoveryCache(400);

module.exports = {
  UpstreamQueue,
  SwrDiscoveryCache,
  saavnQueue,
  discoveryCache,
};
