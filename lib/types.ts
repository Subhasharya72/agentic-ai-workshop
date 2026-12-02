import type { OpportunityCategory } from "@/config/sources";

export type OpportunityType =
  | "Internship"
  | "Hackathon"
  | "Competition"
  | "Scholarship"
  | "Fellowship"
  | "Open Source";

export type OpportunityMode =
  | "Online"
  | "In-person"
  | "Hybrid"
  | "Remote"
  | "Unknown";

export interface Opportunity {
  title: string;
  organization: string;
  type: OpportunityType;
  mode: OpportunityMode;
  location: string;
  deadline_text: string | null;
  deadline_iso: string | null;
  eligibility: string;
  stipend_or_prize: string | null;
  link: string;
  evidence: string;
  keyword_matches: string[];
  fit_score: number;
  why_it_fits: string;
  source_name: string;
}

export interface UnderstandResult {
  categories: OpportunityCategory[];
  keywords: string[];
  skills: string[];
  level: string;
  location_preference: string;
  search_queries: string[];
}

export type SourceStatusValue = "ok" | "thin" | "failed" | "unused";

export interface SourceStatus {
  name: string;
  domain: string;
  category: OpportunityCategory;
  status: SourceStatusValue;
  opportunitiesFound: number;
  chars?: number;
}

export type PipelineStepId =
  | "understand"
  | "search"
  | "read"
  | "match"
  | "done";

export type RadarSSEEvent =
  | { type: "step"; step: PipelineStepId; message: string }
  | { type: "keywords"; keywords: string[]; categories: OpportunityCategory[] }
  | { type: "reading"; pages: { url: string; label: string }[] }
  | { type: "page_done"; url: string; status: "ok" | "thin" | "failed"; count: number }
  | {
      type: "result";
      opportunities: Opportunity[];
      sources: SourceStatus[];
      droppedExpired: number;
    }
  | { type: "error"; message: string };
