import fs from "node:fs";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { fetchTinyFish } from "../lib/tinyfish";

// Load .env.local if present
const envPath = path.resolve(process.cwd(), ".env.local");
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const k = trimmed.slice(0, eq).trim();
    const v = trimmed.slice(eq + 1).trim();
    if (!process.env[k]) process.env[k] = v;
  }
}

async function main() {
  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources with TinyFish Fetch...\n`);
  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const pages = await fetchTinyFish(urls);
  const pageMap = new Map(pages.map((p) => [p.url, p]));

  const rows = TRUSTED_SOURCES.map((source) => {
    const page = pageMap.get(source.url);
    const chars = page?.text?.length || 0;
    const status = !page || page.failed ? "failed" : chars >= 500 ? "ok" : "thin";
    const preview = (page?.text || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 120);

    return {
      name: source.name,
      status,
      chars,
      preview,
    };
  });

  console.table(rows);
}

main().catch((err) => {
  console.error("test-sources failed:", err);
  process.exit(1);
});
