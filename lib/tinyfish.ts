export class FriendlyApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "FriendlyApiError";
    this.status = status;
  }
}

export function mapHttpError(status: number, service: "TinyFish" | "Gemini"): FriendlyApiError {
  if (status === 401 || status === 403) {
    return new FriendlyApiError(status, "Your API key looks wrong");
  }
  if (status === 429) {
    return new FriendlyApiError(status, `Too many requests to ${service}, wait a minute`);
  }
  if (status === 402) {
    return new FriendlyApiError(status, "Daily free limit reached");
  }
  return new FriendlyApiError(status, `Couldn't reach ${service} (HTTP ${status})`);
}

/**
 * Simple concurrency limiter (max N parallel tasks).
 */
export function createLimiter(maxConcurrent: number) {
  let active = 0;
  const queue: (() => void)[] = [];

  return async function limit<T>(fn: () => Promise<T>): Promise<T> {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => queue.push(resolve));
    }
    active++;
    try {
      return await fn();
    } finally {
      active--;
      const next = queue.shift();
      if (next) next();
    }
  };
}

const tinyfishLimit = createLimiter(4);

function getTinyFishKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new FriendlyApiError(401, "Your API key looks wrong (missing TINYFISH_API_KEY)");
  }
  return key;
}

async function fetchWithRetry429(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async () => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch {
      throw new FriendlyApiError(503, "Couldn't reach TinyFish");
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await attempt();
  if (res.status === 429) {
    console.warn("[TinyFish] 429 rate limit hit, retrying once after 3s...");
    await new Promise((r) => setTimeout(r, 3000));
    res = await attempt();
  }

  if (!res.ok) {
    throw mapHttpError(res.status, "TinyFish");
  }
  return res;
}

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

let loggedFirstSearch = false;

export async function searchTinyFish(params: {
  query: string;
  afterDate: string;
  includeDomains?: string[];
  excludeDomains?: string[];
}): Promise<TinyFishSearchResult[]> {
  return tinyfishLimit(async () => {
    const key = getTinyFishKey();
    const qs = new URLSearchParams({
      query: params.query,
      location: "IN",
      language: "en",
      after_date: params.afterDate,
    });
    if (params.includeDomains && params.includeDomains.length > 0) {
      qs.set("include_domains", params.includeDomains.join(","));
    }
    if (params.excludeDomains && params.excludeDomains.length > 0) {
      qs.set("exclude_domains", params.excludeDomains.join(","));
    }

    const url = `https://api.search.tinyfish.ai?${qs.toString()}`;
    const res = await fetchWithRetry429(
      url,
      {
        method: "GET",
        headers: {
          "X-API-Key": key,
        },
      },
      15_000
    );

    const data = await res.json();
    if (!loggedFirstSearch) {
      loggedFirstSearch = true;
      console.log("[TinyFish Search] Raw first response:", JSON.stringify(data).slice(0, 1500));
    }

    const results: TinyFishSearchResult[] = Array.isArray(data?.results) ? data.results : [];
    return results;
  });
}

export interface FetchedPage {
  url: string;
  title: string;
  text: string;
  failed: boolean;
}

interface CacheEntry {
  page: FetchedPage;
  expiresAt: number;
}

const CACHE_TTL_MS = 30 * 60 * 1000;
const pageCache = new Map<string, CacheEntry>();

export async function fetchTinyFish(urls: string[]): Promise<FetchedPage[]> {
  const now = Date.now();
  const results: FetchedPage[] = [];
  const toFetch: string[] = [];

  for (const u of urls) {
    const cached = pageCache.get(u);
    if (cached && cached.expiresAt > now) {
      results.push(cached.page);
    } else {
      toFetch.push(u);
    }
  }

  if (toFetch.length === 0) {
    return results;
  }

  // Batch in groups of max 10
  const batches: string[][] = [];
  for (let i = 0; i < toFetch.length; i += 10) {
    batches.push(toFetch.slice(i, i + 10));
  }

  const batchResults = await Promise.all(
    batches.map((batch) =>
      tinyfishLimit(async () => {
        const key = getTinyFishKey();
        const res = await fetchWithRetry429(
          "https://api.fetch.tinyfish.ai",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-API-Key": key,
            },
            body: JSON.stringify({ urls: batch }),
          },
          150_000
        );

        const data = await res.json();
        const pages: FetchedPage[] = [];
        const returnedUrls = new Set<string>();

        const items = Array.isArray(data?.results)
          ? data.results
          : Array.isArray(data?.pages)
          ? data.pages
          : Array.isArray(data)
          ? data
          : [];

        for (const item of items) {
          if (!item?.url) continue;
          returnedUrls.add(item.url);
          const page: FetchedPage = {
            url: item.url,
            title: item.title || "",
            text: item.text || "",
            failed: false,
          };
          pageCache.set(item.url, { page, expiresAt: Date.now() + CACHE_TTL_MS });
          pages.push(page);
        }

        if (Array.isArray(data?.errors)) {
          for (const err of data.errors) {
            const errUrl = typeof err === "string" ? err : err?.url;
            if (errUrl && !returnedUrls.has(errUrl)) {
              returnedUrls.add(errUrl);
              pages.push({ url: errUrl, title: "", text: "", failed: true });
            }
          }
        }

        for (const u of batch) {
          if (!returnedUrls.has(u)) {
            pages.push({ url: u, title: "", text: "", failed: true });
          }
        }

        return pages;
      })
    )
  );

  for (const br of batchResults) {
    results.push(...br);
  }

  return results;
}
