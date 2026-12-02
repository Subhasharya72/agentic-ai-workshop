import { ALL_CATEGORIES, type OpportunityCategory } from "@/config/sources";
import type { Opportunity, UnderstandResult } from "./types";
import { FriendlyApiError, type TinyFishSearchResult } from "./tinyfish";

function getOpenRouterKey(): string {
  const apiKey = (
    process.env.OPENROUTER_API_KEY ||
    process.env.GEMINI_API_KEY ||
    ""
  ).trim();
  if (!apiKey) {
    throw new FriendlyApiError(
      401,
      "Your API key looks wrong (missing OPENROUTER_API_KEY or GEMINI_API_KEY)"
    );
  }
  return apiKey;
}

function getModelsToTry(): string[] {
  const configured = (
    process.env.OPENROUTER_MODEL ||
    process.env.GEMINI_MODEL ||
    ""
  ).trim();
  const defaults = [
    "openrouter/free",
    "google/gemini-2.0-flash-exp:free",
    "meta-llama/llama-3.3-70b-instruct:free",
  ];
  // Only use configured model if it's an OpenRouter model ID (contains "/")
  if (configured.includes("/")) {
    return Array.from(new Set([configured, ...defaults]));
  }
  return defaults;
}

function extractJsonText(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();
  return trimmed;
}

async function generateJson<T>(prompt: string): Promise<T> {
  const apiKey = getOpenRouterKey();
  const modelsToTry = getModelsToTry();

  let lastStatus: number | undefined;
  for (const model of modelsToTry) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            "HTTP-Referer": "http://localhost:3000",
            "X-Title": "Opportunity Radar",
          },
          body: JSON.stringify({
            model,
            messages: [
              {
                role: "system",
                content:
                  "You are a precise JSON-only assistant. Return valid JSON matching the requested schema with no extra commentary.",
              },
              { role: "user", content: prompt },
            ],
            response_format: { type: "json_object" },
          }),
        });

        if (!res.ok) {
          lastStatus = res.status;
          if (res.status === 401 || res.status === 403) {
            throw new FriendlyApiError(res.status, "Your API key looks wrong");
          }
          if (res.status === 402) {
            throw new FriendlyApiError(402, "Daily free limit reached");
          }
          if (res.status === 404) {
            console.warn(`[OpenRouter] ${model} not found (404), trying next model...`);
            break;
          }
          if (res.status === 429 || res.status === 503) {
            console.warn(
              `[OpenRouter] ${model} returned ${res.status} (attempt ${attempt + 1}), ${
                attempt === 0 ? "retrying in 2s..." : "switching model..."
              }`
            );
            if (attempt === 0) {
              await new Promise((r) => setTimeout(r, 2000));
              continue;
            }
            break;
          }
          throw new FriendlyApiError(
            res.status,
            `Couldn't reach OpenRouter (HTTP ${res.status})`
          );
        }

        const data = await res.json();
        const content: string = data?.choices?.[0]?.message?.content || "{}";
        return JSON.parse(extractJsonText(content)) as T;
      } catch (err: unknown) {
        if (err instanceof FriendlyApiError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        if (
          msg.toLowerCase().includes("fetch failed") ||
          msg.includes("ECONNRESET") ||
          msg.includes("ETIMEDOUT")
        ) {
          console.warn(
            `[OpenRouter] Network error on ${model} (attempt ${attempt + 1}): ${msg}`
          );
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 1500));
            continue;
          }
          throw new FriendlyApiError(
            503,
            "Couldn't reach OpenRouter (network error). Please check your connection and try again."
          );
        }
        throw err;
      }
    }
  }

  if (lastStatus === 429) {
    throw new FriendlyApiError(429, "Too many requests to OpenRouter, wait a minute");
  }
  if (lastStatus === 503) {
    throw new FriendlyApiError(
      503,
      "OpenRouter is temporarily busy due to high demand. Please try again in a few seconds."
    );
  }
  throw new FriendlyApiError(503, "Couldn't get a response from OpenRouter.");
}

export async function understandUser(
  lookingFor: string,
  profile: string,
  today: string,
  selectedCategories: OpportunityCategory[]
): Promise<UnderstandResult> {
  const categoryHint =
    selectedCategories.length > 0 && selectedCategories.length < ALL_CATEGORIES.length
      ? `The user specifically selected these categories: ${selectedCategories.join(", ")}.`
      : `Choose the most relevant categories from: ${ALL_CATEGORIES.join(", ")}.`;

  const prompt = `You are helping an Indian college student find currently open opportunities.
Today's date: ${today}

What the student is looking for:
${lookingFor}

Student profile:
${profile || "Not provided"}

${categoryHint}

Return a JSON object with this exact shape:
{
  "categories": ["...from: ${ALL_CATEGORIES.join(" | ")}..."],
  "keywords": ["5-8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["extracted skills"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": ["5 short, specific search queries combining keywords with opportunity words like internship apply, hackathon registration open, scholarship 2026-27 last date, fellowship 2027 apply"]
}`;

  const parsed = await generateJson<UnderstandResult>(prompt);
  const validCategories = (parsed.categories || []).filter((c): c is OpportunityCategory =>
    ALL_CATEGORIES.includes(c as OpportunityCategory)
  );
  return {
    categories: validCategories.length > 0 ? validCategories : ALL_CATEGORIES,
    keywords: Array.isArray(parsed.keywords) ? parsed.keywords.slice(0, 8) : [],
    skills: Array.isArray(parsed.skills) ? parsed.skills : [],
    level: parsed.level || "undergraduate",
    location_preference: parsed.location_preference || "any",
    search_queries: Array.isArray(parsed.search_queries) ? parsed.search_queries.slice(0, 5) : [],
  };
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

export async function triageSearchResults(
  results: TinyFishSearchResult[],
  keywords: string[]
): Promise<TriagedUrl[]> {
  if (results.length === 0) return [];

  const compact = results.map((r, i) => ({
    idx: i,
    title: r.title,
    snippet: r.snippet?.slice(0, 220),
    url: r.url,
    date: r.date || null,
  }));

  const prompt = `You are triaging search results for an Indian college student looking for: ${keywords.join(", ")}.
Pick up to 8 most promising URLs that look like a SPECIFIC opportunity page or a live listing page.
Reject listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compact)}

Return a JSON object with an "items" array:
{ "items": [{ "url": "...", "reason": "short reason why it is promising" }] }`;

  const parsed = await generateJson<{ items?: TriagedUrl[] } | TriagedUrl[]>(prompt);
  const list = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(list)) return [];
  return list.filter((item) => typeof item?.url === "string").slice(0, 8);
}

export async function extractOpportunities(params: {
  pageText: string;
  pageUrl: string;
  sourceName: string;
  today: string;
  keywords: string[];
  profile: string;
}): Promise<Omit<Opportunity, "source_name">[]> {
  const truncatedText = params.pageText.slice(0, 20000);

  const prompt = `Today's date: ${params.today}
Source: ${params.sourceName} (${params.pageUrl})
Student keywords: ${params.keywords.join(", ")}
Student profile: ${params.profile || "Indian college student"}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${params.today}).
Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return { "items": [] }.
NEVER invent or guess deadlines.

Return a JSON object with an "items" array, max 10 items:
{
  "items": [{
    "title": "string",
    "organization": "string",
    "type": "Internship | Hackathon | Competition | Scholarship | Fellowship | Open Source",
    "mode": "Online | In-person | Hybrid | Remote | Unknown",
    "location": "string",
    "deadline_text": "string or null",
    "deadline_iso": "YYYY-MM-DD or null",
    "eligibility": "one line",
    "stipend_or_prize": "string or null",
    "link": "the specific opportunity URL if present in the page, otherwise ${params.pageUrl}",
    "evidence": "short quote from the page showing the deadline or open status",
    "keyword_matches": ["which user keywords it matches"],
    "fit_score": 1-10,
    "why_it_fits": "one sentence written directly to the student"
  }]
}

Page text:
${truncatedText}`;

  const parsed = await generateJson<{ items?: Omit<Opportunity, "source_name">[] } | Omit<Opportunity, "source_name">[]>(prompt);
  const list = Array.isArray(parsed) ? parsed : parsed?.items;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 10);
}
