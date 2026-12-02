import { NextRequest } from "next/server";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import {
  extractOpportunities,
  triageSearchResults,
  understandUser,
} from "@/lib/gemini";
import {
  createLimiter,
  fetchTinyFish,
  FriendlyApiError,
  searchTinyFish,
  type TinyFishSearchResult,
} from "@/lib/tinyfish";
import type {
  Opportunity,
  RadarSSEEvent,
  SourceStatus,
} from "@/lib/types";

export const maxDuration = 300;

const EXCLUDE_OPEN_WEB_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

function formatDateYMD(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function slugifyKeyword(kw: string): string {
  return kw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function infoScore(opp: Opportunity): number {
  let score = 0;
  if (opp.deadline_iso) score += 3;
  if (opp.deadline_text) score += 1;
  if (opp.stipend_or_prize) score += 2;
  if (opp.eligibility) score += 1;
  if (opp.evidence) score += 1;
  return score;
}

export async function POST(req: NextRequest) {
  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RadarSSEEvent) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
      };

      try {
        const body = await req.json();
        const lookingFor = String(body?.lookingFor || "").trim();
        const profile = String(body?.profile || "").trim();
        const rawCategories: string[] = Array.isArray(body?.categories)
          ? body.categories
          : [];

        if (!lookingFor) {
          send({ type: "error", message: "Please tell us what you are looking for." });
          controller.close();
          return;
        }

        const selectedCategories: OpportunityCategory[] = rawCategories.filter(
          (c): c is OpportunityCategory =>
            ALL_CATEGORIES.includes(c as OpportunityCategory)
        );

        const todayDate = new Date();
        const today = formatDateYMD(todayDate);
        const sixtyDaysAgo = formatDateYMD(
          new Date(todayDate.getTime() - 60 * 24 * 60 * 60 * 1000)
        );

        // STEP 1 - UNDERSTAND
        send({
          type: "step",
          step: "understand",
          message: "Understanding your profile and goals...",
        });
        const understood = await understandUser(
          lookingFor,
          profile,
          today,
          selectedCategories
        );
        console.log("[Radar] Step 1 - Understood:", {
          categories: understood.categories,
          keywords: understood.keywords,
          queries: understood.search_queries,
        });

        send({
          type: "keywords",
          keywords: understood.keywords,
          categories: understood.categories,
        });

        const activeCategories =
          selectedCategories.length > 0
            ? selectedCategories
            : understood.categories;

        const activeSources = TRUSTED_SOURCES.filter((s) =>
          activeCategories.includes(s.category)
        );
        const includeDomains = Array.from(
          new Set(activeSources.map((s) => s.domain))
        );

        // STEP 2 - GATHER (A and B in parallel)
        send({
          type: "step",
          step: "search",
          message: "Searching trusted sites and open web...",
        });

        const searchPromises: Promise<TinyFishSearchResult[]>[] = [
          ...understood.search_queries.map((q) =>
            searchTinyFish({
              query: q,
              afterDate: sixtyDaysAgo,
              includeDomains,
            }).catch((err) => {
              if (err instanceof FriendlyApiError && err.status === 401) throw err;
              console.warn(`[Radar] Search failed for "${q}":`, err);
              return [];
            })
          ),
        ];

        if (understood.search_queries[0]) {
          searchPromises.push(
            searchTinyFish({
              query: understood.search_queries[0],
              afterDate: sixtyDaysAgo,
              excludeDomains: EXCLUDE_OPEN_WEB_DOMAINS,
            }).catch((err) => {
              if (err instanceof FriendlyApiError && err.status === 401) throw err;
              console.warn("[Radar] Open-web search failed:", err);
              return [];
            })
          );
        }

        const searchBatches = await Promise.all(searchPromises);
        const mergedSearch: TinyFishSearchResult[] = [];
        const seenSearchUrls = new Set<string>();
        const domainCounts = new Map<string, number>();

        for (const batch of searchBatches) {
          for (const item of batch) {
            if (!item?.url || seenSearchUrls.has(item.url)) continue;
            const dom = getDomain(item.url);
            const count = domainCounts.get(dom) || 0;
            if (count >= 3) continue;
            seenSearchUrls.add(item.url);
            domainCounts.set(dom, count + 1);
            mergedSearch.push(item);
          }
        }
        console.log(`[Radar] Step 2A - Search results merged: ${mergedSearch.length}`);

        // Listing URLs + Internshala keyword URLs
        const listingUrls: { url: string; sourceName: string; isKeywordUrl?: boolean }[] =
          activeSources.map((s) => ({ url: s.url, sourceName: s.name }));

        const internshalaActive = activeSources.some(
          (s) => s.domain === "internshala.com"
        );
        if (internshalaActive) {
          for (const kw of understood.keywords.slice(0, 2)) {
            const slug = slugifyKeyword(kw);
            if (slug) {
              listingUrls.push({
                url: `https://internshala.com/internships/${slug}-internship/`,
                sourceName: "Internshala",
                isKeywordUrl: true,
              });
            }
          }
        }

        // STEP 3 - TRIAGE SEARCH RESULTS
        const triaged = await triageSearchResults(mergedSearch, understood.keywords);
        console.log("[Radar] Step 3 - Triaged URLs:", triaged);

        const urlToSourceName = new Map<string, string>();
        for (const l of listingUrls) {
          urlToSourceName.set(l.url, l.sourceName);
        }
        for (const t of triaged) {
          if (!urlToSourceName.has(t.url)) {
            const dom = getDomain(t.url);
            const matchedSource = TRUSTED_SOURCES.find(
              (s) => dom === s.domain || dom.endsWith(`.${s.domain}`)
            );
            urlToSourceName.set(t.url, matchedSource ? matchedSource.name : dom || "Web");
          }
        }

        const allUrlsToFetch = Array.from(urlToSourceName.keys());

        // STEP 4 - FETCH
        send({
          type: "step",
          step: "read",
          message: `Reading ${allUrlsToFetch.length} pages...`,
        });
        send({
          type: "reading",
          pages: allUrlsToFetch.map((u) => ({
            url: u,
            label: urlToSourceName.get(u) || getDomain(u),
          })),
        });

        const fetchedPages = await fetchTinyFish(allUrlsToFetch);

        const sourceStatusMap = new Map<string, SourceStatus>();
        for (const s of TRUSTED_SOURCES) {
          sourceStatusMap.set(s.name, {
            name: s.name,
            domain: s.domain,
            category: s.category,
            status: activeSources.some((a) => a.name === s.name) ? "failed" : "unused",
            opportunitiesFound: 0,
          });
        }

        const validPages: { url: string; text: string; sourceName: string }[] = [];
        for (const page of fetchedPages) {
          const sourceName = urlToSourceName.get(page.url) || "Web";
          const chars = page.text?.length || 0;
          const status = page.failed ? "failed" : chars >= 500 ? "ok" : "thin";
          console.log(`[Radar] Step 4 - Fetched ${page.url}: ${status} (${chars} chars)`);

          const existing = sourceStatusMap.get(sourceName);
          if (existing && existing.status !== "unused") {
            if (status === "ok" || (status === "thin" && existing.status === "failed")) {
              existing.status = status;
              existing.chars = chars;
            }
          }

          if (status === "ok") {
            validPages.push({ url: page.url, text: page.text, sourceName });
          } else {
            send({ type: "page_done", url: page.url, status, count: 0 });
          }
        }

        // STEP 5 - EXTRACT AND MATCH (max 2 in parallel, cap at 10 pages to respect RPM limits)
        const pagesToExtract = validPages.slice(0, 10);
        send({
          type: "step",
          step: "match",
          message: `Matching opportunities across ${pagesToExtract.length} pages...`,
        });

        const geminiLimit = createLimiter(2);
        const extractedAll: Opportunity[] = [];

        await Promise.all(
          pagesToExtract.map((p) =>
            geminiLimit(async () => {
              try {
                const items = await extractOpportunities({
                  pageText: p.text,
                  pageUrl: p.url,
                  sourceName: p.sourceName,
                  today,
                  keywords: understood.keywords,
                  profile,
                });
                console.log(
                  `[Radar] Step 5 - Extracted ${items.length} items from ${p.url}`
                );
                const withSource: Opportunity[] = items.map((item) => ({
                  ...item,
                  link: item.link || p.url,
                  source_name: p.sourceName,
                }));
                extractedAll.push(...withSource);
                send({
                  type: "page_done",
                  url: p.url,
                  status: "ok",
                  count: withSource.length,
                });
              } catch (err) {
                console.warn(`[Radar] Extraction failed for ${p.url}:`, err);
                send({ type: "page_done", url: p.url, status: "failed", count: 0 });
              }
            })
          )
        );

        // STEP 6 - VALIDATE AND RANK
        let droppedExpired = 0;
        const activeItems: Opportunity[] = [];

        for (const item of extractedAll) {
          if (item.deadline_iso && /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso)) {
            if (item.deadline_iso < today) {
              droppedExpired++;
              continue;
            }
          }
          activeItems.push(item);
        }
        console.log(
          `[Radar] Step 6 - Kept ${activeItems.length}, dropped ${droppedExpired} expired`
        );

        // Dedupe by normalized title + organization
        const dedupedMap = new Map<string, Opportunity>();
        for (const item of activeItems) {
          const key = `${item.title.toLowerCase().replace(/\s+/g, " ").trim()}::${item.organization
            .toLowerCase()
            .replace(/\s+/g, " ")
            .trim()}`;
          const existing = dedupedMap.get(key);
          if (!existing || infoScore(item) > infoScore(existing)) {
            dedupedMap.set(key, item);
          }
        }

        const ranked = Array.from(dedupedMap.values())
          .sort((a, b) => {
            if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
            if (a.deadline_iso && b.deadline_iso) {
              return a.deadline_iso.localeCompare(b.deadline_iso);
            }
            if (a.deadline_iso) return -1;
            if (b.deadline_iso) return 1;
            return 0;
          })
          .slice(0, 30);

        for (const opp of ranked) {
          const st = sourceStatusMap.get(opp.source_name);
          if (st) st.opportunitiesFound++;
        }

        send({ type: "step", step: "done", message: "Done!" });
        send({
          type: "result",
          opportunities: ranked,
          sources: Array.from(sourceStatusMap.values()),
          droppedExpired,
        });
      } catch (err: unknown) {
        console.error("[Radar] Pipeline error:", err);
        const message =
          err instanceof FriendlyApiError
            ? err.message
            : err instanceof Error
            ? err.message
            : "Something went wrong while scanning opportunities.";
        send({ type: "error", message });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
