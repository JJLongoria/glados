import type { WebSearchProvider } from "@glados/shared";

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchResult {
  provider: string;
  query: string;
  results: WebSearchHit[];
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_m, n: string) => String.fromCharCode(Number(n)))
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Unwraps DuckDuckGo redirect links (`//duckduckgo.com/l/?uddg=https%3A%2F%2F...`).
 */
export function unwrapDuckDuckGoUrl(rawHref: string): string {
  const href = rawHref.trim().replace(/&amp;/g, "&");
  if (!href) return "";
  try {
    const full = href.startsWith("//") ? `https:${href}` : href.startsWith("/") ? `https://duckduckgo.com${href}` : href;
    const u = new URL(full);
    const uddg = u.searchParams.get("uddg");
    if (uddg && /^https?:\/\//i.test(uddg)) {
      return uddg;
    }
    return full;
  } catch {
    return href;
  }
}

/**
 * Pure parser for DuckDuckGo's lightweight HTML search page (`html.duckduckgo.com/html/`).
 */
export function parseDuckDuckGoHtml(html: string, maxResults = 8): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  // Match each result anchor with class result__a
  const linkRegex =
    /<a\b[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  const snippetRegex =
    /<(?:a|div|span)\b[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div|span)>/gi;

  const anchors: Array<{ index: number; href: string; title: string }> = [];
  let m: RegExpExecArray | null;
  while ((m = linkRegex.exec(html)) !== null) {
    const url = unwrapDuckDuckGoUrl(m[1] ?? "");
    const title = decodeHtmlEntities(m[2] ?? "");
    if (url && title && /^https?:\/\//i.test(url)) {
      anchors.push({ index: m.index, href: url, title });
    }
  }

  for (let i = 0; i < anchors.length && hits.length < maxResults; i++) {
    const cur = anchors[i]!;
    const nextIdx = anchors[i + 1]?.index ?? html.length;
    const slice = html.slice(cur.index, nextIdx);
    snippetRegex.lastIndex = 0;
    const sm = snippetRegex.exec(slice);
    const snippet = sm ? decodeHtmlEntities(sm[1] ?? "") : "";
    hits.push({
      title: cur.title,
      url: cur.href,
      snippet,
    });
  }

  return hits;
}

/**
 * Pure parser for Bing RSS search fallback (`https://www.bing.com/search?format=rss&q=...`).
 */
export function parseBingRssXml(xml: string, maxResults = 8): WebSearchHit[] {
  const hits: WebSearchHit[] = [];
  const itemRegex = /<item>([\s\S]*?)<\/item>/gi;
  let m: RegExpExecArray | null;
  while ((m = itemRegex.exec(xml)) !== null && hits.length < maxResults) {
    const block = m[1] ?? "";
    const title = decodeHtmlEntities(
      block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] ?? ""
    );
    const url = (
      block.match(/<link>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/link>/i)?.[1] ?? ""
    ).trim();
    const snippet = decodeHtmlEntities(
      block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i)?.[1] ?? ""
    );
    if (title && /^https?:\/\//i.test(url)) {
      hits.push({ title, url, snippet });
    }
  }
  return hits;
}

async function searchViaSearxng(
  baseUrl: string,
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<WebSearchResult> {
  const cleanBase = baseUrl.trim().replace(/\/+$/, "");
  const url = `${cleanBase}/search?q=${encodeURIComponent(query)}&format=json`;
  const res = await fetch(url, {
    headers: { Accept: "application/json", "User-Agent": "GLaDOS-Agentic-OS/0.4" },
    signal,
  });
  if (!res.ok) throw new Error(`SearXNG HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  const results: WebSearchHit[] = (data.results ?? [])
    .slice(0, maxResults)
    .filter((r) => r.url && r.title)
    .map((r) => ({
      title: String(r.title).trim(),
      url: String(r.url).trim(),
      snippet: String(r.content ?? "").trim(),
    }));
  return { provider: "searxng", query, results };
}

async function searchViaTavily(
  apiKey: string,
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<WebSearchResult> {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      max_results: maxResults,
      search_depth: "basic",
    }),
    signal,
  });
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const data = (await res.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>;
  };
  return {
    provider: "tavily",
    query,
    results: (data.results ?? [])
      .slice(0, maxResults)
      .filter((r) => r.url && r.title)
      .map((r) => ({
        title: String(r.title).trim(),
        url: String(r.url).trim(),
        snippet: String(r.content ?? "").trim(),
      })),
  };
}

async function searchViaBrave(
  apiKey: string,
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<WebSearchResult> {
  const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
  const res = await fetch(url, {
    headers: {
      Accept: "application/json",
      "X-Subscription-Token": apiKey,
    },
    signal,
  });
  if (!res.ok) throw new Error(`Brave Search HTTP ${res.status}`);
  const data = (await res.json()) as {
    web?: { results?: Array<{ title?: string; url?: string; description?: string }> };
  };
  return {
    provider: "brave",
    query,
    results: (data.web?.results ?? [])
      .slice(0, maxResults)
      .filter((r) => r.url && r.title)
      .map((r) => ({
        title: String(r.title).trim(),
        url: String(r.url).trim(),
        snippet: String(r.description ?? "").trim(),
      })),
  };
}

async function searchViaDuckDuckGo(
  query: string,
  maxResults: number,
  signal?: AbortSignal
): Promise<WebSearchResult> {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
  };

  try {
    const ddgUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const res = await fetch(ddgUrl, { headers, signal });
    if (res.ok) {
      const html = await res.text();
      const parsed = parseDuckDuckGoHtml(html, maxResults);
      if (parsed.length > 0) {
        return { provider: "duckduckgo", query, results: parsed };
      }
    }
  } catch {
    // Fall through to Bing RSS zero-key fallback
  }

  const bingUrl = `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`;
  const bingRes = await fetch(bingUrl, { headers, signal });
  if (!bingRes.ok) {
    throw new Error(`Web search failed (HTTP ${bingRes.status})`);
  }
  const xml = await bingRes.text();
  return {
    provider: "bing-rss",
    query,
    results: parseBingRssXml(xml, maxResults),
  };
}

/**
 * Executes a real web search using the configured provider (or auto-selecting
 * SearXNG -> Tavily -> Brave -> DuckDuckGo/Bing zero-API-key fallback).
 */
export async function performWebSearch(params: {
  query: string;
  maxResults?: number;
  provider?: WebSearchProvider;
  searxngUrl?: string;
  tavilyApiKey?: string;
  braveApiKey?: string;
  signal?: AbortSignal;
}): Promise<WebSearchResult> {
  const maxResults = Math.max(1, Math.min(15, params.maxResults ?? 6));
  const preferred = params.provider ?? "auto";

  if (preferred === "searxng") {
    if (!params.searxngUrl?.trim()) {
      throw new Error("SearXNG está seleccionado pero falta configurar su URL en Ajustes.");
    }
    return searchViaSearxng(params.searxngUrl, params.query, maxResults, params.signal);
  }
  if (preferred === "tavily") {
    if (!params.tavilyApiKey?.trim()) {
      throw new Error("Tavily está seleccionado pero no hay API key configurada en Ajustes.");
    }
    return searchViaTavily(params.tavilyApiKey, params.query, maxResults, params.signal);
  }
  if (preferred === "brave") {
    if (!params.braveApiKey?.trim()) {
      throw new Error("Brave Search está seleccionado pero no hay API key configurada en Ajustes.");
    }
    return searchViaBrave(params.braveApiKey, params.query, maxResults, params.signal);
  }
  if (preferred === "duckduckgo") {
    return searchViaDuckDuckGo(params.query, maxResults, params.signal);
  }

  // Auto cascade: SearXNG (if configured) -> Tavily (if key) -> Brave (if key) -> DuckDuckGo/Bing (zero-key)
  if (params.searxngUrl?.trim()) {
    try {
      const res = await searchViaSearxng(params.searxngUrl, params.query, maxResults, params.signal);
      if (res.results.length > 0) return res;
    } catch {
      // fall back
    }
  }
  if (params.tavilyApiKey?.trim()) {
    try {
      const res = await searchViaTavily(params.tavilyApiKey, params.query, maxResults, params.signal);
      if (res.results.length > 0) return res;
    } catch {
      // fall back
    }
  }
  if (params.braveApiKey?.trim()) {
    try {
      const res = await searchViaBrave(params.braveApiKey, params.query, maxResults, params.signal);
      if (res.results.length > 0) return res;
    } catch {
      // fall back
    }
  }
  return searchViaDuckDuckGo(params.query, maxResults, params.signal);
}

