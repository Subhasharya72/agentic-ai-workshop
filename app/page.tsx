"use client";

import React, { useMemo, useState } from "react";
import {
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Loader2,
  MapPin,
  Radar,
  Sparkles,
  AlertCircle,
} from "lucide-react";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  Opportunity,
  OpportunityType,
  PipelineStepId,
  RadarSSEEvent,
  SourceStatus,
} from "@/lib/types";

const STEPS: { id: PipelineStepId; label: string }[] = [
  { id: "understand", label: "Understanding you" },
  { id: "search", label: "Searching trusted sites" },
  { id: "read", label: "Reading pages" },
  { id: "match", label: "Matching" },
  { id: "done", label: "Done" },
];

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bangalore, with stipend",
    profile: "3rd year B.Tech CSE, Pune. Skills: Python, PyTorch, scikit-learn, SQL. Interested in NLP and applied ML.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly web development or AI hackathons with prizes or swag",
    profile: "2nd year B.E. IT, Mumbai. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Merit or need-based scholarships and fellowships for Indian engineering undergrads",
    profile: "1st year B.Tech ECE, Delhi. CGPA 8.9, looking for tuition support or research fellowships.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const TYPE_BADGE_COLORS: Record<OpportunityType, string> = {
  Internship:
    "bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300",
  Hackathon:
    "bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300",
  Competition:
    "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  Scholarship:
    "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  Fellowship:
    "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300",
  "Open Source":
    "bg-teal-100 text-teal-800 dark:bg-teal-900/40 dark:text-teal-300",
};

function isWithin7Days(iso: string | null): boolean {
  if (!iso) return false;
  const target = new Date(iso + "T23:59:59");
  const now = new Date();
  const diffDays = (target.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays >= 0 && diffDays <= 7;
}

export default function Home() {
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<OpportunityCategory[]>([]);

  const [isLoading, setIsLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStepId | null>(null);
  const [keywords, setKeywords] = useState<string[]>([]);
  const [readingPages, setReadingPages] = useState<
    { url: string; label: string; status?: "ok" | "thin" | "failed" }[]
  >([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [opportunities, setOpportunities] = useState<Opportunity[]>([]);
  const [sources, setSources] = useState<SourceStatus[]>(() =>
    TRUSTED_SOURCES.map((s) => ({
      name: s.name,
      domain: s.domain,
      category: s.category,
      status: "unused",
      opportunitiesFound: 0,
    }))
  );
  const [hasSearched, setHasSearched] = useState(false);

  // Filters
  const [filterType, setFilterType] = useState<OpportunityType | "All">("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");
  const [sourcesOpen, setSourcesOpen] = useState(false);

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() || isLoading) return;

    setIsLoading(true);
    setErrorMsg(null);
    setCurrentStep("understand");
    setKeywords([]);
    setReadingPages([]);
    setOpportunities([]);
    setHasSearched(true);

    try {
      const res = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
      });

      if (!res.ok || !res.body) {
        setErrorMsg("Couldn't reach Opportunity Radar backend.");
        setIsLoading(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split("\n\n");
        buffer = parts.pop() || "";

        for (const part of parts) {
          const line = part.trim();
          if (!line.startsWith("data: ")) continue;
          const event = JSON.parse(line.slice(6)) as RadarSSEEvent;

          if (event.type === "step") {
            setCurrentStep(event.step);
          } else if (event.type === "keywords") {
            setKeywords(event.keywords);
          } else if (event.type === "reading") {
            setReadingPages(event.pages);
          } else if (event.type === "page_done") {
            setReadingPages((prev) =>
              prev.map((p) =>
                p.url === event.url ? { ...p, status: event.status } : p
              )
            );
          } else if (event.type === "result") {
            setOpportunities(event.opportunities);
            setSources(event.sources);
          } else if (event.type === "error") {
            setErrorMsg(event.message);
          }
        }
      }
    } catch {
      setErrorMsg("Network error while scanning opportunities.");
    } finally {
      setIsLoading(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    let list = [...opportunities];
    if (filterType !== "All") {
      list = list.filter((o) => o.type === filterType);
    }
    if (closingSoonOnly) {
      list = list.filter((o) => isWithin7Days(o.deadline_iso));
    }
    list.sort((a, b) => {
      if (sortBy === "fit") {
        if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      }
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      if (a.deadline_iso) return -1;
      if (b.deadline_iso) return 1;
      return b.fit_score - a.fit_score;
    });
    return list;
  }, [opportunities, filterType, closingSoonOnly, sortBy]);

  const stepIndex = currentStep
    ? STEPS.findIndex((s) => s.id === currentStep)
    : -1;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <main className="mx-auto max-w-6xl px-4 py-10 sm:px-6 lg:px-8">
        {/* Hero */}
        <header className="mb-8 text-center">
          <div className="mx-auto mb-3 inline-flex items-center gap-2 rounded-full bg-indigo-100 px-3.5 py-1 text-xs font-semibold text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300">
            <Radar className="h-3.5 w-3.5" />
            Live Web Opportunity Scanner
          </div>
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">
            Opportunity Radar
          </h1>
          <p className="mt-2 text-sm text-slate-600 dark:text-slate-400 sm:text-base">
            Live opportunities from 20 trusted sources, matched to you
          </p>
        </header>

        {/* Search Form */}
        <form
          onSubmit={handleSearch}
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:p-6"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1.5 block text-sm font-medium">
                What are you looking for?
              </label>
              <textarea
                rows={3}
                value={lookingFor}
                onChange={(e) => setLookingFor(e.target.value)}
                placeholder="e.g., paid ML internship, remote, or AI hackathons"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800"
                required
              />
            </div>
            <div>
              <label className="mb-1.5 block text-sm font-medium">
                About you{" "}
                <span className="font-normal text-slate-400">
                  (course, year, city, skills)
                </span>
              </label>
              <textarea
                rows={3}
                value={profile}
                onChange={(e) => setProfile(e.target.value)}
                placeholder="e.g., 3rd year B.Tech CSE, Pune. Python, React, PyTorch."
                className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-sm outline-none transition focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </div>

          {/* Category Chips */}
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setSelectedCategories([])}
              className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                selectedCategories.length === 0
                  ? "bg-indigo-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
              }`}
            >
              All
            </button>
            {ALL_CATEGORIES.map((cat) => {
              const active = selectedCategories.includes(cat);
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => toggleCategory(cat)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    active
                      ? "bg-indigo-600 text-white"
                      : "bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                  }`}
                >
                  {cat}
                </button>
              );
            })}
          </div>

          {/* Examples + Submit */}
          <div className="mt-5 flex flex-col gap-3 border-t border-slate-100 pt-4 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-400">Try:</span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => applyExample(ex)}
                  className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs text-slate-600 transition hover:border-indigo-300 hover:text-indigo-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
                >
                  {ex.label}
                </button>
              ))}
            </div>

            <button
              type="submit"
              disabled={isLoading || !lookingFor.trim()}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Scanning...
                </>
              ) : (
                <>
                  <Sparkles className="h-4 w-4" />
                  Find opportunities
                </>
              )}
            </button>
          </div>
        </form>

        {/* Error Banner */}
        {errorMsg && (
          <div className="mt-6 flex items-center gap-2.5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Live Progress Tracker */}
        {(isLoading || currentStep) && (
          <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-3">
              {STEPS.map((s, idx) => {
                const done = stepIndex > idx || currentStep === "done";
                const active = stepIndex === idx && currentStep !== "done";
                return (
                  <div key={s.id} className="flex items-center gap-2 text-xs">
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : active ? (
                      <Loader2 className="h-4 w-4 animate-spin text-indigo-600" />
                    ) : (
                      <span className="h-2.5 w-2.5 rounded-full bg-slate-300 dark:bg-slate-700" />
                    )}
                    <span
                      className={
                        done || active
                          ? "font-medium text-slate-900 dark:text-slate-100"
                          : "text-slate-400"
                      }
                    >
                      {s.label}
                    </span>
                    {idx < STEPS.length - 1 && (
                      <span className="text-slate-300 dark:text-slate-700">
                        →
                      </span>
                    )}
                  </div>
                );
              })}
            </div>

            {keywords.length > 0 && (
              <div className="mt-4 flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-xs font-medium text-slate-500">
                  Understood:
                </span>
                {keywords.map((kw) => (
                  <span
                    key={kw}
                    className="rounded-full bg-indigo-50 px-2.5 py-0.5 text-xs font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                  >
                    {kw}
                  </span>
                ))}
              </div>
            )}

            {readingPages.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {readingPages.map((p) => (
                  <span
                    key={p.url}
                    className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] ${
                      p.status === "ok"
                        ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                        : p.status === "thin"
                        ? "bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                        : p.status === "failed"
                        ? "bg-red-50 text-red-700 dark:bg-red-950/50 dark:text-red-300"
                        : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        p.status === "ok"
                          ? "bg-emerald-500"
                          : p.status === "thin"
                          ? "bg-amber-500"
                          : p.status === "failed"
                          ? "bg-red-500"
                          : "animate-pulse bg-indigo-500"
                      }`}
                    />
                    {p.label}
                  </span>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Filters */}
        {opportunities.length > 0 && (
          <section className="mt-8 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(["All", ...ALL_CATEGORIES.map((c) => c === "Internships" ? "Internship" : c === "Hackathons" ? "Hackathon" : c === "Competitions" ? "Competition" : c === "Scholarships" ? "Scholarship" : c === "Fellowships" ? "Fellowship" : "Open Source")] as (
                | "All"
                | OpportunityType
              )[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setFilterType(t)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    filterType === t
                      ? "bg-indigo-600 text-white"
                      : "bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50 dark:bg-slate-900 dark:text-slate-300 dark:ring-slate-800"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={closingSoonOnly}
                  onChange={(e) => setClosingSoonOnly(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                Closing soon (≤7d)
              </label>

              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as "fit" | "deadline")}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium dark:border-slate-800 dark:bg-slate-900"
              >
                <option value="fit">Sort: Best match</option>
                <option value="deadline">Sort: Deadline</option>
              </select>
            </div>
          </section>
        )}

        {/* Results Grid */}
        {filteredOpportunities.length > 0 ? (
          <section className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filteredOpportunities.map((opp, idx) => {
              const urgent = isWithin7Days(opp.deadline_iso);
              const scoreColor =
                opp.fit_score >= 8
                  ? "bg-emerald-100 text-emerald-700 ring-emerald-300 dark:bg-emerald-950 dark:text-emerald-300 dark:ring-emerald-800"
                  : opp.fit_score >= 5
                  ? "bg-amber-100 text-amber-700 ring-amber-300 dark:bg-amber-950 dark:text-amber-300 dark:ring-amber-800"
                  : "bg-slate-100 text-slate-600 ring-slate-300 dark:bg-slate-800 dark:text-slate-400 dark:ring-slate-700";

              return (
                <article
                  key={`${opp.title}-${idx}`}
                  className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-5 shadow-sm transition hover:shadow-md dark:border-slate-800 dark:bg-slate-900"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          TYPE_BADGE_COLORS[opp.type] ||
                          "bg-slate-100 text-slate-700"
                        }`}
                      >
                        {opp.type}
                      </span>
                      <div
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ring-1 ${scoreColor}`}
                        title="Fit score"
                      >
                        {opp.fit_score}
                      </div>
                    </div>

                    <h2 className="mt-3 text-base font-semibold leading-snug">
                      {opp.title}
                    </h2>
                    <p className="mt-0.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                      {opp.organization}
                    </p>

                    <div className="mt-3 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <div className="flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                        <span>
                          {opp.mode}
                          {opp.location ? ` · ${opp.location}` : ""}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Clock
                          className={`h-3.5 w-3.5 shrink-0 ${
                            urgent ? "text-red-500" : "text-slate-400"
                          }`}
                        />
                        {opp.deadline_iso || opp.deadline_text ? (
                          <span
                            className={
                              urgent
                                ? "font-semibold text-red-600 dark:text-red-400"
                                : ""
                            }
                          >
                            {opp.deadline_text || opp.deadline_iso}
                          </span>
                        ) : (
                          <span className="text-slate-400">
                            Deadline not listed - check link
                          </span>
                        )}
                      </div>

                      {opp.stipend_or_prize && (
                        <p className="font-medium text-emerald-700 dark:text-emerald-400">
                          {opp.stipend_or_prize}
                        </p>
                      )}

                      {opp.eligibility && (
                        <p className="text-slate-500 dark:text-slate-400">
                          {opp.eligibility}
                        </p>
                      )}
                    </div>

                    {opp.why_it_fits && (
                      <p className="mt-3 text-xs italic text-slate-600 dark:text-slate-300">
                        &ldquo;{opp.why_it_fits}&rdquo;
                      </p>
                    )}

                    {opp.keyword_matches?.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1">
                        {opp.keyword_matches.slice(0, 4).map((kw) => (
                          <span
                            key={kw}
                            className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                          >
                            {kw}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 dark:border-slate-800">
                    <span className="text-[11px] text-slate-400">
                      via {opp.source_name}
                    </span>
                    <a
                      href={opp.link}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition hover:bg-indigo-100 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
                    >
                      Apply / View
                      <ExternalLink className="h-3 w-3" />
                    </a>
                  </div>
                </article>
              );
            })}
          </section>
        ) : (
          hasSearched &&
          !isLoading &&
          !errorMsg && (
            <div className="mt-8 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center dark:border-slate-700 dark:bg-slate-900">
              <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                No currently open opportunities matched your filters.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Try broadening your keywords, selecting &ldquo;All&rdquo; categories, or unchecking &ldquo;Closing soon&rdquo;.
              </p>
            </div>
          )
        )}

        {/* Collapsible Sources Panel */}
        <section className="mt-10 rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
          <button
            type="button"
            onClick={() => setSourcesOpen((o) => !o)}
            className="flex w-full items-center justify-between px-5 py-3.5 text-left text-sm font-semibold"
          >
            <span>Trusted Sources ({sources.length})</span>
            {sourcesOpen ? (
              <ChevronUp className="h-4 w-4 text-slate-400" />
            ) : (
              <ChevronDown className="h-4 w-4 text-slate-400" />
            )}
          </button>

          {sourcesOpen && (
            <div className="grid gap-2 border-t border-slate-100 p-4 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-4">
              {sources.map((s) => (
                <div
                  key={s.name}
                  className="flex items-center justify-between rounded-xl bg-slate-50 px-3 py-2 text-xs dark:bg-slate-800/60"
                >
                  <div className="flex items-center gap-2 truncate">
                    <span
                      className={`h-2 w-2 shrink-0 rounded-full ${
                        s.status === "ok"
                          ? "bg-emerald-500"
                          : s.status === "thin"
                          ? "bg-amber-500"
                          : s.status === "failed"
                          ? "bg-red-500"
                          : "bg-slate-300 dark:bg-slate-600"
                      }`}
                    />
                    <span className="truncate font-medium">{s.name}</span>
                  </div>
                  <span className="ml-2 shrink-0 text-slate-400">
                    {s.opportunitiesFound}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </main>
    </div>
  );
}
