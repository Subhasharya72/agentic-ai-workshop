# Opportunity Radar

**Opportunity Radar** helps Indian college students find **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

Powered by **TinyFish** (Search + Fetch APIs) and **Google Gemini** (`@google/genai`), with real-time Server-Sent Events (SSE) progress streaming.

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` (or edit `.env.local` directly) and add your keys:
   ```env
   TINYFISH_API_KEY=your_tinyfish_api_key_here
   GEMINI_API_KEY=your_gemini_api_key_here
   GEMINI_MODEL=gemini-2.5-flash
   ```

3. **Test the 20 trusted sources**
   ```bash
   npm run test:sources
   ```

4. **Start the development server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Adding or Removing Sources

All 20 trusted sources live in [`config/sources.ts`](config/sources.ts). Each entry has:
- `name`: Display name
- `url`: Listing page URL
- `domain`: Domain used for TinyFish Search filtering
- `category`: One of `Internships`, `Hackathons`, `Competitions`, `Scholarships`, `Fellowships`, `Open Source`
- `jsHeavy`: Whether the site relies heavily on client-side rendering

> **Note:** Sources marked `jsHeavy: true` (such as Hack2skill, DoraHacks, Unstop, Kaggle, and Buddy4Study) may return thin text with the TinyFish Fetch API and are candidates for the TinyFish Agent API in a future version.
