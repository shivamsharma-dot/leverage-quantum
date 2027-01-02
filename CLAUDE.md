# LEVERAGE QUANTUM — Claude Context File

> Auto-read by Claude at every session start. Last updated: September 9, 2026. Older dated changelog entries (pre-2026-09-04) live in `docs/CHANGELOG_ARCHIVE.md`, not here.

## >>> START HERE — EXTENSION / SESSION HANDOFF (2026-07-28, latest) <<<

**This block supersedes the older `SESSION RESUME / EXTENSION HANDOFF` section further down the file** — that one still names the retired `rename-ask-ai` branch and an old HEAD. We push straight to `main` now.

**Paste-this prompt for a fresh Claude extension session:**

> Resume work on Leverage Quantum. Read CLAUDE.md first — the START HERE handoff block at the top of it is the current state. Repo is `shivamsharma-dot/leverage-quantum`, live at `quantum.leverageedu.com`, branch `main`, push straight to `main`, Vercel auto-deploys in about 50s. Do code work in the GitHub Codespace ("fictional telegram", terminal at `/workspaces/leverage-quantum`) so you can run `npm run build` before pushing; read source fast from `raw.githubusercontent.com/shivamsharma-dot/leverage-quantum/main/<path>` rather than scrolling the editor. Follow the PER-CHANGE SUB-WORKFLOW in this file: build before push, verify live on the real site after, then log the change back into CLAUDE.md as a dated entry at the bottom. Brand colours only (navy #1F3C84, blue #1C9FD4, cyan #29B9C3, green #4CAE6F, grey/slate for muted text — never amber, orange, red, yellow or purple). Never commit or discard `src/pages/DashboardHome.jsx`. No new files in `api/` — Vercel Hobby is at 12/12 functions. Any `.js` inside `api/` must `await import('../lib/auth.mjs')` inside the handler, never at top level, or production throws ERR_REQUIRE_ESM. Keep access control in sync across `lib/auth.mjs` canAccessDashboard, `src/App.jsx` canAccess and `Sidebar.jsx` canSee. Consider mobile responsiveness on every change. Reply short. Then pick up the OPEN ITEMS below.

**State at handoff:** working tree clean, nothing in flight. Last feature commit `72645aa` (deployed and live-verified), followed by docs commits `a2ff925` and the one that added this block. Run `git log --oneline -5` for the exact current HEAD.

**What just shipped** (full detail in the dated entry at the bottom of this file, 2026-07-28 later): Settings > Reports "Send to Slack" for the Overall funnel table now uploads a PNG of the whole table plus a CSV of all 24 columns as ONE Slack message under a summary comment, instead of a truncated markdown code block. Touched `src/lib/slackShare.js` (new), `src/components/ExportButton.jsx` (optional `slackRich` prop), `src/pages/OverallDashboard.jsx` (`buildSlackTableShare`, lifts `rowLimit` to `all` for the capture then restores it), `api/send-report.js` (`slack_export_image` branch plus `handleSlackExportImage`). Verified live: test post rendered all 24 columns + TOTAL + 13 source rows, nothing truncated.

**OPEN ITEMS — pick up here:**

1. `Main channel` in Settings > Reports is still EMPTY, so only the test channel works. Get the channel ID from the owner, save it, and invite the bot into that channel before any CEO-facing send. Slack app is "PM Analyst" / "Sheet Reporter" with `chat:write`, `channels:read`, `files:write` already granted (adding a scope later needs Reinstall to Workspace).
2. **Agreed in principle, NOT built — the owner said on 2026-07-28 that he would pick this up himself the next day.** Make the Slack image a CEO view rather than the full analyst grid: render roughly ten decision columns (Source, Spend, Leads, Total QLs, CPQL, Applications, Offers, Deposits, Est. SR Revenue, Est. ROAS) with the TOTAL row pinned and every source row kept, while the CSV keeps all 24 columns so nothing is lost. About 15 lines in `buildSlackTableShare` — a `ceoCols` subset handed to the capture; no API change. Same pass: delete the redundant italic footer line ("Full table attached as an image ... shared by ..."), since Slack already renders "Shared by" and the file names, and only show the `Source:` / `Corridor:` chips when a filter is actually applied instead of printing "All".
3. The legacy text / code-block Slack export path still truncates to 2,900 chars AFTER the closing code fence has been appended, so the slice eats the fence and Slack renders a broken half-table. Fix is to slice the body first and append the fence last.
4. Owner's standing requirements for anything CEO-facing: visually attractive, and never incomplete data.

**Unresolved security note raised 2026-07-28:** this repository is public while the "Credentials & Keys" section of this file contains real secrets, and `app_preferences` rows (including `slack_webhook_url`, which is itself a posting credential) are readable with the public anon key. Rotate those and move them to Vercel environment variables. `SLACK_BOT_TOKEN` must live in Vercel env only, never in `app_preferences`.

---

## ENGINEERING, TESTING AND DESIGN RULES (adopted 2026-12-12, apply to every feature)

1. **TDD first.** Write the test cases before the implementation, edge cases included. Every function, component or module gets unit tests; a task is not done until they pass. Write and run integration tests too (modules, APIs and components working together).
2. **Frontend resilience.** Write component tests (Vitest + React Testing Library) before the component: interactions, props, rendered states. Every screen handles and tests: loading (skeleton or spinner, never a blank flash), empty (`[]` / `null`), error (clear message + retry), and boundary data (very long text, missing images, zero / negative / huge numbers). Run end-to-end tests (Playwright) for full flows: form submits, auth redirects, API state updates, routing.
3. **UI/UX.** Use design tokens (4px/8px spacing grid, type scale, radii, semantic colours), not arbitrary hex values or margins. Generous whitespace; never two high-emphasis buttons side by side; short, scannable copy. Stress-test layouts with real data (long names, big numbers, missing avatars). Every interactive element has hover, focus-visible, active and disabled states, with 150-250ms transitions.
4. **Current standards.** No deprecated APIs or patterns. Check `package.json` versions and the library's current docs before coding; check the latest stable version before adding a library. Prefer modern CSS (grid, flex `gap`, container queries, CSS variables, `dvh`) and native elements (`<dialog>`, `<details>`) over JS workarounds and heavy libraries.
5. **Red-team after finishing.** Once a feature is built and its tests pass, critique it as (a) security / penetration tester: XSS, exposed tokens, logic holes, unhandled edges, performance; (b) chaos QA: double-clicks, Back/Forward mid-request, slow 3G, mobile/tablet overflow, keyboard and focus traps, `useEffect` cleanup leaks; (c) principal product designer: clutter, alignment, contrast, touch targets under 40px, friction. **Do not fix these yet: list every finding as bullets so they can be reviewed and resolved one by one together.**

**How these apply to this codebase (where the rules assume a different stack):**
- The stack is React 18 + Vite 7, plain JSX, inline styles / CSS modules, Vercel serverless functions in `api/` (JS/ESM). There is no TypeScript, no Tailwind and no Server Actions; do not introduce them as part of a feature without asking first.
- **No test tooling exists yet** (no test files, no `test` script). The first feature built under these rules starts by adding Vitest + React Testing Library + jsdom (unit / component), testing `api/` handlers with mocked `fetch` / `supabaseAdmin` (integration), and Playwright (E2E). E2E cannot sign in with real Google OAuth, so it needs a test-only session (a signed cookie for a test account, local or staging only, never production credentials).
- Brand rules still win: the colour palette is navy / blue / cyan / green, and the KPI Card Standard and Design Rules below stay in force. A "destructive" token here maps to a brand-safe treatment, not new red/amber, unless the owner approves an exception (Live QLs' misassignment flag is the one documented red).
- Existing custom dropdowns / modals stay; native `<dialog>` / `<details>` are for new components.
- Live verification on quantum.leverageedu.com after deploy (PER-CHANGE SUB-WORKFLOW) is still required; tests add to it, they do not replace it.

---

> !! CRITICAL KNOWN ISSUE (check FIRST if Ask AI chat shows "Error") !!
> The Ask AI agent (`api/ask-ai.js`) calls the Anthropic API. If chat returns an "Error" bubble
> or "Your credit balance is too low to access the Anthropic API", the ANTHROPIC ACCOUNT IS OUT OF
> CREDITS. This is NOT a code bug -- do NOT debug the code or make changes. The owner must top up
> credits at the Anthropic Console (Plans & Billing). Confirmed root cause July 12, 2026.
> Any Ask AI code change cannot be live-verified until credits are refilled.

---


## History and session log

The dated session log ("Recent Work" and every dated entry, Sep – Dec 2026) is in `docs/SESSION_LOG.md`, word for word. Grep it for a page, feature, date or commit before changing something with history. The untouched original file is `docs/CLAUDE.full-backup-2026-12-17.md`.

## What is Quantum?

**Leverage Quantum** is an internal analytics dashboard for Leverage Edu (Indian edtech, study abroad vertical).
Aggregates Meta Ads performance, cross-channel metrics, lead qualification data, and AI-driven reporting into one internal tool.

- **Live URL:** `quantum.leverageedu.com`
- **Repo:** `shivamsharma-dot/leverage-quantum` (public, default branch `main`)
- **Owner/Admin:** Shivam Sharma (`shivam.sharma@leverageedu.com`)

---

## Credentials & Keys

| What | Value |
|---|---|
| **GitHub PAT** | `ghp_[REDACTED — check Claude chat history or GitHub settings]` |
| **GitHub Repo** | `shivamsharma-dot/leverage-quantum` |
| **Supabase Project ID** | `tsyekthwthxszmsgqfej` |
| **Supabase URL** | `https://tsyekthwthxszmsgqfej.supabase.co` |
| **Supabase Anon Key** | `[SUPABASE_ANON_KEY — check Vercel env or Supabase dashboard]` |
| **Meta Ad Account** | `act_641914389215638` |
| **Resend API Key** | `re_[REDACTED — check Resend dashboard]` |
| **Google Sheets (Referral)** | `https://docs.google.com/spreadsheets/d/1r-e6pBCN5ysfeD3Eq6sxgLmf97mdeTtloMPylqnx6Ew/gviz/tq?tqx=out:csv&sheet=Referral` |
| **Google Sheets (QL Ops daily)** | Same spreadsheet, `sheet=Qlops` |
| **Google Sheets (WhatsApp)** | Same spreadsheet, `sheet=whatsapp` |
| **Google Sheets (FB Leads)** | Same spreadsheet, `sheet=FBleads` (used by `api/crm-leads.js`) |
| **Google Sheets (QL Snapshot / Monthly QLs)** | Same spreadsheet, `sheet=QLSnapshot` |
| **Google Sheets (Leads Assigned)** | Same spreadsheet, `sheet=Leadassigned` (used by `LeadsAssignedDashboard.jsx`) |
| **Google Sheets base doc ID (all above)** | `1r-e6pBCN5ysfeD3Eq6sxgLmf97mdeTtloMPylqnx6Ew` (gviz/tq CSV export, per-sheet via `sheet=` name, not "publish to web") |

**Note:** GitHub token lacks `workflow` scope — cannot push `.github/workflows/` via API. Use GitHub web UI for workflow files.

---

## Stack

| Layer | Tech |
|---|---|
| Frontend | React 18 + Vite, deployed on Vercel |
| Serverless API | Vercel `/api` functions (`.mjs` / `.js`) |
| Auth | Server-side Google OAuth + HttpOnly JWT cookies |
| Database | Supabase (`tsyekthwthxszmsgqfej`) |
| Email | Resend (`re_[REDACTED — check Resend dashboard]`), domain `leverageedu.com` — verification pending |
| AI (chat) | Anthropic Claude Sonnet (`claude-sonnet-4-5`) via `ANTHROPIC_API_KEY` — Ask AI chat |
| AI (reports) | Groq (`llama-3.3-70b-versatile`) via `VITE_GROQ_API_KEY` — email reports |
| Meta Ads | Meta Graph API v19, account `act_641914389215638` |
| Sheets | Google Sheets CSV (published) |

**Font:** Plus Jakarta Sans everywhere
**Brand colors:** Navy `#1F3C84`, Blue `#1C9FD4`, Cyan `#29B9C3`, Green `#4CAE6F`
**No violet/purple anywhere**

---

## Repo Structure

```
/
├── api/                        # Vercel serverless functions
│   ├── auth.mjs                 # Google OAuth + session (?action=google|logout|me) -- consolidated from api/auth/{google,logout,me}.mjs on 2026-07-13 to free a function slot
│   ├── users.mjs               # User CRUD (allowed_users table)
│   ├── preferences.mjs         # GET/POST app_preferences (hidden_pages etc)
│   ├── send-report.js          # Email report trigger
│   ├── ask-ai.js            # Ask AI chat — Claude Sonnet + Meta tool use (SSE streaming)
│   ├── img-proxy.js            # Image proxy for Meta creative thumbnails
│   ├── refresh-meta.mjs        # Meta token refresh
│   ├── google-ads.mjs          # Google Ads data
│   └── bing-ads.mjs            # Bing Ads (Microsoft Advertising) data + async Reporting
├── src/
│   ├── components/
│   │   ├── Sidebar.jsx         # Nav sidebar (PAGE_LIST is source of truth)
│   │   ├── Sidebar.module.css
│   │   ├── KPICard.jsx         # SHARED KPI card component — all pages must use this
│   │   ├── ExportButton.jsx
│   │   ├── CompareMode.jsx
│   │   └── SkeletonLoader.jsx
│   ├── pages/
│   │   ├── DashboardHome.jsx
│   │   ├── MetaAdsDashboard.jsx
│   │   ├── ROASDashboard.jsx
│   │   ├── MTDDashboard.jsx
│   │   ├── LeadQualityDashboard.jsx
│   │   ├── ChannelMixDashboard.jsx
│   │   ├── RevenueDashboard.jsx
│   │   ├── LeadQualificationDashboard.jsx  # QL Ops (Futwork + Superbot)
│   │   ├── WhatsAppDashboard.jsx
│   │   ├── AskAI.jsx          # Chat page — SSE streaming, conv history in Supabase
│   │   └── SettingsPage.jsx
│   ├── hooks/
│   │   ├── useAuth.jsx         # Auth context + logout (overlay + hard redirect)
│   │   └── usePresence.jsx     # Live presence (heartbeat every 45s → Supabase)
│   ├── data/
│   │   └── aiContext.js        # Cross-channel sheet data for AI reports
│   ├── App.jsx
│   ├── main.jsx
│   └── index.css
└── .github/
    └── workflows/
        ├── claude.yml           # Claude Code GitHub Action (@claude mentions)
        └── report.yml           # Daily report cron (9:30 AM IST)
```

---

## Supabase Tables

| Table | Purpose |
|---|---|
| `allowed_users` | Who can log in, role (`admin`/`viewer:page1,page2`), job_title, department, receive_reports |
| `app_preferences` | Global settings — `key: 'hidden_pages', value: []` (JSON array of page IDs) |
| `meta_tokens` | Shared Meta access token so scheduled reports + viewers work without user being online |
| `presence` | Live presence heartbeats — shown as stacked avatar circles with green dots in header |
| `ask_ai_memories` | Ask AI persistent memory |
| `ask_ai_conversations` | Ask AI chat history — conversation list (id, user_id, title, message_count, created_at, updated_at). SHARED across all users. Created June 2026. |
| `ask_ai_messages` | Ask AI chat history — one row per conversation, full thread as JSON `messages` text (conv_id, user_id, messages, updated_at). Created June 2026. |
| `activity_log` | User activity — email, action, page, `detail` (text), created_at. action ∈ view/click/tab/login/logout/leave/search/export. RLS off, `detail` column exists. |
| `report_logs` | Email report send history |

> NOTE: chat tables are `ask_ai_conversations` / `ask_ai_messages` (NOT `chat_conversations`/`chat_messages` — that older name is obsolete). All have RLS DISABLED (anon key read/write), matching every other Quantum table.

### SQL to create Ask AI chat tables (if missing):
```sql
CREATE TABLE IF NOT EXISTS public.ask_ai_conversations (
  id TEXT PRIMARY KEY, user_id TEXT, title TEXT, message_count INT DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now(), updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.ask_ai_messages (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  conv_id TEXT, user_id TEXT, messages TEXT, updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ask_ai_msg_conv ON public.ask_ai_messages(conv_id);
ALTER TABLE public.ask_ai_conversations DISABLE ROW LEVEL SECURITY;
ALTER TABLE public.ask_ai_messages DISABLE ROW LEVEL SECURITY;
```
> When pasting this in Supabase SQL editor, the popup asks "Run" vs "Enable RLS" — click **Run** (RLS must stay OFF, like all other tables).

### SQL to create app_preferences (if missing):
```sql
CREATE TABLE IF NOT EXISTS public.app_preferences (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL DEFAULT 'null'::jsonb,
  updated_by TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE public.app_preferences DISABLE ROW LEVEL SECURITY;
INSERT INTO public.app_preferences (key, value, updated_by)
VALUES ('hidden_pages', '[]'::jsonb, 'system')
ON CONFLICT (key) DO NOTHING;
```

---

## Auth & RBAC

- **Auth:** Server-side Google OAuth, HttpOnly JWT cookie, restricted to `@leverageedu.com`
- **Roles:**
  - `admin` — full access to all pages + Settings
  - `viewer` — read-only, no Settings, no Ask AI sidebar, no Disconnect
  - `viewer:page1,page2` — viewer with explicit page list (stored in `allowed_users.role`)
- **Session expiry:** 8 hours
- **Env vars required:** `SESSION_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GOOGLE_CLIENT_ID`, `ANTHROPIC_API_KEY`, `VITE_GROQ_API_KEY`
- **Logout:** Instant white overlay → fetch `/api/auth/logout` → `window.location.replace('/login')` (no React flicker)
- **Meta token:** Shared via Supabase `meta_tokens` table — viewers auto-load it on mount without connecting themselves

---

## Page List (PAGE_LIST in Sidebar.jsx)

`Sidebar.jsx` exports `PAGE_LIST` — **single source of truth** for all pages. Adding a page here auto-propagates to nav, `idMap`, and Settings access checkboxes.

| ID | Label | Route |
|---|---|---|
| `summary` | Summary | `/` |
| `meta-ads` | Meta Ads | `/dashboard/meta-ads` |
| `google-ads` | Google Ads | `/dashboard/google-ads` |
| `roas` | ROAS | `/dashboard/roas` |
| `mtd` | MTD | `/dashboard/mtd` |
| `lead-quality` | Lead Quality | `/dashboard/lead-quality` |
| `channel-mix` | Channel Mix | `/dashboard/channel-mix` |
| `revenue` | Revenue | `/dashboard/revenue` |
| `lq-ops` | QL Ops | `/dashboard/lq-ops` |
| `whatsapp` | WhatsApp | `/dashboard/whatsapp` |
| `chat` | Chat (Ask AI) | `/dashboard/chat` |
| `settings` | Settings | `/settings` |

---

## Data Sources

| Source | What |
|---|---|
| Meta Graph API | Campaigns, ads, creatives, spend, leads (INR direct — never multiply by FX) |
| Google Sheets CSV (gid=0) | QL Ops data (Futwork + Superbot) |
| Google Sheets CSV (gid=1222628502) | WhatsApp data |
| `aiContext.js` | Cross-channel sheet data fed to Groq for AI reports |

**Meta API rules:**
- Use `onsite_conversion.lead_grouped` (not `action_type: lead`) to match Ads Manager "Results"
- Indian accounts return spend in INR directly — **never multiply by FX rate**
- Use `insights.date_preset(last_7d)` syntax for nested insights on campaign/ad endpoints
- Passing `time_range` to nested insights causes 400 errors
- Ads fetch uses `graphGetAll()` — cursor-paginated, follows `paging.next` until all ads fetched  **Connector rule (MANDATORY for any new source data):** Before wiring a new external data source (Google Sheet, API, etc.) into any dashboard page, first register it in Settings → Data → Data Sources — add an entry to `DATA_SOURCES` in `SettingsPage.jsx` and a matching key in `SHEET_PREF_KEYS` in `src/lib/dataSources.js`, then read it via `resolveSheetUrl()`. This makes every source admin-editable/reconnectable from Settings without a code deploy. Never hard-code a new sheet/API URL directly inside a dashboard page only.  - **Google Ads CRM Leads Sheet** (`sheet=googleleads`, same base spreadsheet) — columns `lead_created_date` (`DD-Mon-YYYY`), `lead_created_month`, `opp_first_campaign_name` (matches Google Ads campaign name exactly), `leads` (count). Registered as `googleLeads` / `sheet_url_googleleads`. Used by `GoogleAdsDashboard.jsx` for the Leads KPI + per-campaign Leads column on the Campaigns tab.**Connector rule (MANDATORY for any new source data):** Before wiring a new external data source (Google Sheet, API, etc.) into any dashboard page, first register it in Settings → Data → Data Sources — add an entry to `DATA_SOURCES` in `SettingsPage.jsx` and a matching key in `SHEET_PREF_KEYS` in `src/lib/dataSources.js`, then read it via `resolveSheetUrl()`. This makes every source admin-editable/reconnectable from Settings without a code deploy. Never hard-code a new sheet/API URL directly inside a dashboard page only.

---

## Ask AI Chat Architecture

`api/ask-ai.js` — upgraded June 2026 with full Meta tool use:

- **AI Model:** Claude Sonnet (`claude-sonnet-4-5`) via `ANTHROPIC_API_KEY`
- **Streaming:** SSE (`text/event-stream`) — frontend reads `data: {delta:"..."}` chunks
- **Meta token:** Uses client-provided token first, falls back to Supabase `meta_tokens` table
- **`query_meta_ads` tool:** Claude calls this live during chat to fetch any Meta data:
  - Any date range (`last_7d`, `this_month`, `{"since":"2025-05-01","until":"2025-05-31"}`, etc.)
  - Any level (account / campaign / adset / **ad**)
  - Any breakdown (age, gender, placement, device, country, region)
  - Up to 5 tool calls per message (agentic loop)
- **Initial context (pre-loaded each session):** Last 30d account + campaigns + adsets + QL Ops sheet + WhatsApp sheet
- **Chat history:** Persisted to Supabase `chat_conversations` + `localStorage`
- **Memories:** Persisted to Supabase `ask_ai_memories`

---

## KPI Card Standard (MANDATORY — NEVER CHANGE)

All KPI cards across every page use the **shared `KPICard.jsx` component**:

```
padding: 16px 20px 14px
label: 12px / 700 / #94A3B8 / uppercase / letterSpacing 0.08em
value: 26px / 800 / #0F172A / letterSpacing -1px
sub: 12.5px / 400 / #94A3B8
delta: 12px / 700 / #16A34A (good) or #DC2626 (bad) / NO pill background
border: 0.5px solid #E2E8F0
borderRadius: 12px
boxShadow: 0 1px 4px rgba(15,23,42,0.04)
NO colored top border. NO colored icon squares. NO tinted backgrounds.
```

> **Revised 2026-08-03 (type-scale pass).** label 10 -> 12, sub 11.5 -> 12.5, delta 10.5 -> 12. **value stays 26px.** The runtime source of truth is `src/ui/kpiVariants.jsx` (`KPICard.jsx` delegates to it); keep this block and the "Type scale" section of `DESIGN_SYSTEM.md` in sync with that file.

**Never define a local KPICard component in a page.** Always import from `../components/KPICard`.

---

## Design Rules

1. **KPI cards** — always use shared `KPICard.jsx`, exact spec above
2. **PAGE_LIST** — adding a page must be done in `Sidebar.jsx` PAGE_LIST only
3. **No inline React components** — never define components inside JSX. Always named module-level constants
4. **React TDZ rule** — verify no forward references, all module-level consts in dependency order
5. **Colors** — `#22C55E` → `#4CAE6F`, `#059669` → `#4CAE6F`, `#38BDF8` → `#1C9FD4`, no violet/purple
6. **Charts** — use brand palette: navy `#1F3C84`, blue `#1C9FD4`, cyan `#29B9C3`, green `#4CAE6F`
7. **Font** — Plus Jakarta Sans everywhere, no Inter, no system fonts
8. **Dropdowns** — always custom-styled, never native `<select>`
9. **"i" tooltip rule** — every dashboard page must include an information tooltip explaining metric calculations. Keep in sync when metrics change.
10. **Design quality** — production-grade on every element: custom dropdowns, styled tooltips, proper spacing, hover states on all interactive elements. Nothing default or plain.
11. **Currency symbol** — use `₹` (the actual rupee sign), never `Rs`, `Rs.`, or `INR`, anywhere revenue/spend/cost/currency is displayed (dashboards, Ask AI answers, reports, emails). In HTML output (emails especially) prefer the numeric entity `&#8377;` over the raw UTF-8 character for reliability across mail clients/encodings. **Not yet retroactively applied** — existing code still uses `Rs` in many places (`fmtINR()` helpers in `api/ask-ai.js`/`api/send-report.js`, most dashboard pages, the Ask AI system prompt's FORMAT RULES). Added 2026-07-17 when building the Ask AI "email this answer" feature; apply going forward, and do a full find-and-replace sweep across the app if/when asked.
12. **Instant page-load standard (MANDATORY for every new page)** — the moment a new dashboard page does its first real data fetch, it must use `src/lib/sessionLoad.js`'s `getSession`/`setSession` so navigating away and back shows the last-known data instantly instead of a blank skeleton. Full pattern, the exact bug to avoid, and which pages are deliberately exempt: **`docs/PAGE_LOADING_STANDARD.md`** — read it before wiring up any new page's data fetch.

---

## Settings Page Architecture

**Tabs:** Data / User Access / Activity Log / Appearance / Profile

### User Access tab
- **Global Page Visibility** card at top → saves to `app_preferences.hidden_pages` in Supabase
- Per-user table with role/page chips below
- Globally-hidden pages shown as greyed/locked in per-user edit panel
- Per-user pages stored in `allowed_users.role` as `viewer:page1,page2`
- `receive_reports` boolean toggle per user for email report opt-in

### Appearance tab (admin only)
- Theme (Light/Dark/Navy Depth/Stone) — via `data-theme` on `<html>`
- KPI Card Icons — `localStorage['lq_kpi_icons']`
- Sidebar Layout (Compact/Default/Wide)
- Number Format (Indian/International/Compact)
- Default Date Range
- Table Density — via `data-density` on `<html>`

### localStorage keys
| Key | What |
|---|---|
| `lq_hidden_pages` | Cache of server-side hidden pages (source of truth is Supabase) |
| `lq_theme` | Active theme |
| `lq_kpi_icons` | KPI icon selections per category |
| `lq_sidebar_mode` | compact/default/wide |
| `lq_sidebar_collapsed` | true/false |
| `lq_number_format` | indian/international/compact |
| `lq_default_date` | default date range preset |
| `lq_table_density` | compact/comfortable/spacious |
| `lq_sr_fee` | SR fee per RAU for revenue calc |
| `lq_meta_token` | Cached Meta access token |
| `lq_ask_ai_convs` | Ask AI conversation list |

---

## Responsive Layout

- **≥1025px:** Full 232px sidebar
- **769–1024px:** Sidebar auto-collapses to icon-only (52px) via `matchMedia`
- **≤768px:** Sidebar hidden, mobile top bar with hamburger + slide-in drawer

CSS classes used in pages:
- `.lq-page-shell` — outer wrapper div (gets `padding-top: 52px` on mobile)
- `.lq-mobile-topbar` — fixed top bar on mobile
- `.lq-kpi-grid` — KPI card grid (2-col on mobile, 1-col on small)

---

## Email Reports

- **Trigger:** GitHub Actions cron, 9:30 AM IST daily (`report.yml`)
- **API:** `POST /api/send-report`
- **Content:** Last 30 Days + Current Month MTD sections, each with Meta API data + `aiContext.js` sheet data → Groq single prompt
- **Template:** High-end HTML email with Quantum logo (wordmark + icon — 3 bars: green/cyan/blue)
- **From:** `noreply@leverageedu.com` (Resend, domain verification **still pending**)
- **Recipients:** Users with `receive_reports: true` in Supabase `allowed_users`
- **AI:** Groq `llama-3.3-70b-versatile`

---

## MTD Dashboard

- **Month dropdown:** `onChange={v=>setSel(Number(v))}` — receives numeric index, NOT month name
- **Dropdown display:** `options.find(o=>o.value===value)?.label ?? value`
- **Delta rule for volume metrics** (Total Leads, Total Revenue, FW Qualified, Applications, Est. RAU): use per-day running-average vs prev month (current run-rate/day vs previous month's average/day) — NOT total vs total
- **Delta rule for cost/ratio metrics** (CPL, CPQL, ROAS, spend, QL%): use total vs total

---

## Meta Ads — Creatives Tab

- `graphGetAll()` — paginates through all ads (follows `paging.next` cursors, limit 200/page)
- First page renders immediately, remaining fetched in background
- Per-ad `previewLink` logic:
  1. `instagram_permalink_url` → Instagram post (IG pill badge)
  2. `object_story_id` parts → Facebook post (FB pill badge)
  3. Fallback → Ads Library URL (AD LIB badge)
- Fatigue scoring: week-over-week CTR comparison (primary) + frequency (secondary). Score 0–20 healthy, 21–45 moderate, 46+ high
- Creative cards: coloured top borders by health status (green/amber/red)
- Multi-account picker: switches between ~10 ad accounts on the token

---

## QL Ops Dashboard

- File: `src/pages/LeadQualificationDashboard.jsx`
- Data: Google Sheets CSV `gid=0`
- Providers: Futwork (human calling agents) and Superbot (automated IVR)
- Header must include: bell icon, send/report icon, presence avatars
- Filters: date range, provider, source

---

## API Patterns

```js
// Supabase service role fetch (from API functions)
import { supabaseAdmin } from '../lib/auth.mjs'
const r = await supabaseAdmin('table_name?select=*', { method: 'GET' })
const data = await r.json()

// Auth check in API
const me = getSessionUser(req)
if (!me) return res.status(401).json({ error: 'Not signed in' })
if (me.role !== 'admin') return res.status(403).json({ error: 'Admin only' })
```

---

## GitHub API Pattern (primary push mechanism)

```python
import urllib.request, json, base64

TOKEN = "ghp_[REDACTED — check Claude chat history or GitHub settings]"
REPO  = "shivamsharma-dot/leverage-quantum"

# 1. ALWAYS re-fetch SHA immediately before PUT (stored SHAs go stale → HTTP 409)
req = urllib.request.Request(
    f'https://api.github.com/repos/{REPO}/contents/{PATH}',
    headers={'Authorization': f'token {TOKEN}', 'Accept': 'application/vnd.github+json'}
)
with urllib.request.urlopen(req) as r:
    sha = json.loads(r.read())['sha']

# 2. Validate JSX before pushing
# npx esbuild@0.21.5 /tmp/file.jsx --bundle=false --outfile=/tmp/o.js

# 3. Push
with open('/tmp/file.js', 'rb') as f:
    content = base64.b64encode(f.read()).decode()

payload = json.dumps({'message': 'feat: ...', 'content': content, 'sha': sha}).encode()
req2 = urllib.request.Request(
    f'https://api.github.com/repos/{REPO}/contents/{PATH}',
    data=payload, method='PUT',
    headers={'Authorization': f'token {TOKEN}', 'Content-Type': 'application/json'}
)
with urllib.request.urlopen(req2) as r:
    result = json.loads(r.read())
    print('Pushed:', result['commit']['sha'][:12])
```

**Force redeploy (empty commit):**
```python
# GET /git/ref/heads/main → HEAD sha
# GET /git/commits/{sha} → tree sha
# POST /git/commits with same tree + parent = HEAD sha → new commit sha
# PATCH /git/refs/heads/main with new commit sha
```

---

## Critical Bugs Fixed (don't reintroduce)

| Bug | Fix |
|---|---|
| Meta Ads showed only 100 ads | `graphGetAll()` with cursor pagination |
| MTD filter broken | `onChange` received index, was calling `findIndex(name===index)` |
| Logout flicker | White overlay DOM-injected before React unmounts, `window.location.replace` |
| Page visibility same-tab sync | `CustomEvent('lq:hidden-pages-changed')` — `storage` event only fires cross-tab |
| Sidebar not filtering hidden pages | Full sidebar nav (L284) was missing `isPageVisible()` |
| Creative badge broken icon | SVG with single-quote attrs in JSX → replaced with text pill (IG/FB/AD LIB) |
| WhatsApp header missing grey border | Added `background:#F8FAFC, border:0.5px solid #E5E7EB, borderRadius:12, padding:6px 10px` to filter controls wrapper |
| Meta spend wrong (FX multiply) | Meta returns INR directly — never multiply by 83 or any FX rate |
| Meta API 400 on nested insights | Use `insights.date_preset(last_7d)` syntax, not `time_range` in nested insights |
| Ask AI no live queries | Upgraded `ask-ai.js` with `query_meta_ads` tool — Claude fetches live Meta data mid-chat |
| QL Ops header missing bell/send/presence | Header must include all standard header elements |
| Ask AI history kept disappearing | ROOT CAUSE: `ask_ai_conversations`/`ask_ai_messages` tables never existed → all SB writes silently failed (caught), history only in localStorage. Created tables June 2026. |
| Ask AI history not showing even after tables created | `saveMessages` used PATCH on `ask_ai_conversations` — PATCH updates 0 rows when the row was never inserted (typed convs only POST via `newConv`, not `send`). Fixed: upsert via `POST` + `Prefer: resolution=merge-duplicates`. |

---

## Deployment

- **Platform:** Vercel (auto-deploy on push to `main`)
- **Validate before pushing:** `npx esbuild@0.21.5 /tmp/file.jsx --bundle=false`
- **Force redeploy without code change:** Push empty commit via GitHub API
- **GitHub token lacks `workflow` scope** — use GitHub web UI for `.github/workflows/` files

---

## Development Workflow

1. Check live page via Browser MCP **first** before touching GitHub (Browser = first check)
2. Read file from GitHub → edit in `/tmp/` → validate with esbuild → push
3. After push, wait ~65s for Vercel deploy
4. Verify on live page

---

## Pending / In Progress

- Resend domain verification for `noreply@leverageedu.com` — required for email delivery
- BigQuery integration -- DONE 2026-08-01, see the entry at the bottom of this file. Live at `/api/crm-leads?source=bigquery` with `lib/bigquery.mjs`; connection is testable from Settings -> Data Sources.
- `app_preferences` Supabase table — needs manual SQL creation if not done
- Google Ads dashboard — connected but data source is live
- Ask AI memories / chat persistence improvements
- Meta Ads numbers investigation vs Business Manager discrepancy

---

---


## 2026-12-21 -- B2C P&L: SR revenue counts only FY26-27 intakes (sheet query only, no app change)

Shubham Bansal's call: SR revenue in the B2C P&L counts only intakes up to 31 Mar 2027; deposits for intakes from 1 Apr 2027 onward (next financial year) are left out. Standing rule until changed. Done only in Finance's B2C workbook: the Connected Sheets query behind PM!N:U (data source `1688028373`, "sr_revenue.c") now has `AND DATE(intake_date) < '2027-04-01'` (was only `> '2026-03-31'`). Edited through the sheet UI (the Sheets connector gets "Permission denied" on this workbook). No Quantum code changed; the page, Slack report and Daily Report trigger all read the Daily P&L tab, which reads PM.
- Removed 14 deposits (₹36.75 L): Apr'27 2, May'27 4, Sep'27 8 (all filed by the data team as "Sep'2027"). Daily P&L SR from 1 Oct: Oct 97 to 96, Nov 97 to 92, Dec (1-19) 52 to 47. H1 (typed 30 Sep lump) unchanged.
- Feb and Mar 2027 intakes are kept (filed as "Jan'2027").
- Manager EBITDA is NOT changed: its SR Deposits query counts every intake by deposit date, so its SR can be higher than the P&L's. The EBITDA GSheet chat was told.
- Re-sent the 18 Dec report (review copy, Approve + PIN) to #b2c-leverage-core on 21 Dec (P&L ts 1797834626.361139) with a thread note tagging Shubham Bansal and Manish Singh. Vs the 19 Dec post: SR MTD 1.31 to 1.21 Cr, H2 6.41 to 6.14 Cr, YTD 27.41 to 27.14 Cr; Cash Flow identical.
- Change-log line added to the B2C workbook's Process!A2 (newest first).

## 2026-12-21 (later) -- B2C Daily Report: Cash Flow picture missing after Approve, fixed by running a migration

After Approve + PIN, the Cash Flow picture never reached #b2c-leverage-core (only the table did); the review copy in #dashboard-testing had it in its thread. Cause: `supabase/sql/b2c_pending_reports_add_image.sql` had never been run, so `b2c_pending_reports` had no `image_png_base64` / `image_csv` / `image_filename` columns; `savePendingB2CReport` falls back to saving without the picture (warning only), so every approved Cash Flow went out without it. The direct path (Slack trigger) never used this table, which is why those posts had the picture. Ran the migration in the Supabase SQL editor on 21 Dec and confirmed the columns exist. No code change. Note: on approval the picture is posted as its own top-level message ("B2C Student Mobility - Cash Flow"), not in the table's thread. The 21 Dec 18:24 approved post (through 20 Dec) went out without its picture.
Follow-up, same day (commit `ffde23a`): the Cash Flow picture now goes in the Cash Flow table's thread in both real-channel paths (Approve + PIN in `handleSlackViewSubmission`, and the direct send in `tryB2CDirectPost`), uploaded with `threadTs` = the table message's ts instead of as its own top-level message. Deployed (Ready). Not yet seen on a real post: check the next Daily Report.

## 2026-12-26 -- B2C P&L: fixed costs count for the whole month (commit `a3cc072`)

Owner's rule: People, Offline Cost, Corp. Overheads and Corp. Salary are fixed costs, so MTD / H1 / H2 / YTD carry the full month of them; revenue, Performance Marketing (N) and Product Operating Cost (O) still stop at yesterday. Last Day unchanged.
- Sheet (B2C workbook, Daily P&L, rows 247-277 = 1-31 Dec): M filled to 31 Dec; P, Q, R for all of December changed from monthly/30 to monthly/31 (December only, earlier months untouched). Daily fixed = 20,91,092; month = 6.48 Cr. Q cells carry a harmless trailing newline in the formula.
- Code: `shared/b2cFixedCost.mjs` (`b2cFixedRestOfMonth`, from 2026-12) adds fixed-only rows for the days after the cut-off; used by `lib/b2cServerContext.mjs` (Slack report) and `CeoB2CDashboard.jsx` (Month view, P&L only; Cash Flow and LD/L7D/custom windows untouched). Tests in `tests/unit/b2cFixedCost.test.js`.
- Live preview through 25 Dec: People MTD 2.77 Cr, Offline 31.57 L, Corp OH 2.50 Cr, Corp Salary 90 L; Total Cost MTD 10.80 Cr; EBITDA MTD -3.60 Cr.
- Cloud reminder jobs told via Rough sheet 'P&L reminder log'!P15 (standing instruction): future M/P/Q/R are correct; a new month's fixed costs need filling to month end with that month's day count, ask Shivam.

## 2026-12-29 -- B2C P&L new format (FYTD + JFM), sheet only, first post by hand

Akshay Chaturvedi asked (via Bharti Singh) for a separate B2C P&L format; the current Daily P&L report is unchanged. Lines: Revenue (SR, AC, Leverage One, Upskilling, Ancillary) -> 1 Product cost -> 2 Offline -> 3 Marketing (Performance; Organic and branding, no referral cost) -> 4 Cost of sales (People; People support (tools, devices, Futwork)) -> 5 Cost of servicing (Servicing team, Student success, Application team, QC, Uni Ops, SOP) -> Total cost -> Contribution profit -> Corp overheads -> Corp salary -> EBITDA. Columns: FYTD and JFM (Jan-Mar 2027 estimate), each with % of revenue.
- B2C workbook tabs: "Cost Split (Bharti)" (gid 554592475, Bharti's monthly split Apr-Mar; her helper "Sheet19" takes 25% of Uni Ops/SOP/Application/QC as B2C) and "New P&L" (gid 135834626, all formulas). Revenue, product cost, performance marketing from Daily P&L to the last filled day (H1); offline to month end (H2); sales, servicing, corp OH, corp salary from Bharti's tab (FYTD = Apr-Dec, JFM = Jan-Mar). Branding B13 = marketing_table_v1 with the Spends query rule (H1 43.28 L, Oct 36.97 L, Nov 37.54 L, Dec 0 as of 29 Dec). JFM performance marketing = 1.5 Cr x 3 (Shivam).
- Bharti's split, not Finance's 52% corp salary / 65% corp OH shares (Shivam's call): People support = direct costs moved out of corp OH; corp salary split per person. Apr-Sep EBITDA ~3.95 Cr better than the current P&L by design.
- 29 Dec: FYTD-only image (1 Apr to 27 Dec, EBITDA -30.86 Cr, -26.5%) posted by hand as Shivam to #dashboard-testing, then #b2c-leverage-core (ts 1798520994.014259) with "Will close JFM in the second half". No Quantum code yet.
- Open: JFM revenue (Manish), JFM offline and branding estimates; build the Approve + PIN version in Quantum. Found, not changed: Daily P&L Nov/Dec People (M) use Oct's 'Historical Data (Apr-Jul)'!I11 (2.77 Cr), while Nov's own I12 is 2.58 Cr.

## 2026-12-29 (later) -- B2C P&L new format: separate Quantum report with Cash Flow (commit `83c4aff`)

Separate from the Daily Report, which keeps going as before. Posts the new-format P&L (native table: Line item | FYTD | % | JFM est. | % | FY 2026-27 (est.) | %, picture in its thread) plus the usual Cash Flow job (table, picture in thread) as review copies in #dashboard-testing; Approve + PIN sends each to #b2c-leverage-core (statement `pnl_new` in `b2c_pending_reports`).
- Data: B2C workbook tab "New P&L" (formulas; A1:G40 table, I1:J2 helper dates "Revenue to" / "Fixed cost to"), read by `fetchB2CNewPnlCsv` in `api/crm-leads.js` (gviz, headers=0). FY 2026-27 columns F:G = FYTD + JFM, added 29 Dec; helper dates moved from G:H to I:J.
- Code: `shared/b2cNewPnl.mjs` (parse + Slack message), `lib/b2cNewPnlImage.mjs` (picture), `lib/b2cNewPnlReport.mjs` (job); `api/send-report.mjs` `buildB2CNewPnlJobs` / `postB2CNewPnlReview` / `handleB2CNewPnlReport`.
- Trigger: POST `/api/send-report` `{type:'b2c_new_pnl_report'}` (`dryRun:true`, `includeImage:true` to check first), or DM the Quantum app "send b2c new pnl" (same allowed users as the Daily Report trigger). Always a review copy, never direct. No schedule yet.
- Tests use made-up numbers only (public repo): `tests/unit/b2cNewPnl*.test.js`, `tests/integration/b2cNewPnlReport.test.js`.
- Open: JFM questions with Bharti (AC / Leverage One net or gross of refund allowance; JFM corp overheads); how often it should go.

## 2026-12-30 -- B2C: old Daily Report by DM only, new format daily to #b2c-leverage-core (commits `66eb08c`, `c1cd098`)

Shivam's call: the old Daily Report (Daily P&L + Cash Flow) goes ONLY by DM from the bot to Shubham Bansal and Aayush Juneja, no longer to #b2c-leverage-core; the core channel gets only the new-format report (FYTD / JFM est. / FY 2026-27 + Cash Flow), through the same daily automation.
- `app_preferences.b2c_daily_dm_users` = `[{id, name}]` (set 30 Dec to Shubham Bansal U0BKWELHAJH, Aayush Juneja U0CN0U278LS). Set = the Daily Report's statements `pnl` / `cashflow` go to those DMs, both on the direct send (`tryB2CDirectPost`) and on Approve + PIN; unset = the channel, as before. Helpers in `lib/b2cDailyDm.mjs` (tests `tests/unit/b2cDailyDm.test.js`). The bot needs `im:write` (if missing, Quantum's reply says it could not DM and the review copy lands in #dashboard-testing).
- New format: its Cash Flow job is now statement `cashflow_new`, so its Approve always goes to the channel. The Slack trigger "send b2c new pnl" now posts straight to the approval channel once a day (`sendB2CNewPnlDaily`), when the Daily Report's sheet checks pass and the New P&L tab's "Revenue to" equals the checked day (`newPnlDirectProblems`); otherwise review copy + reasons. POST `type:'b2c_new_pnl_report'` from the page still makes a review copy only.
- Cloud jobs ("B2C Daily Reporting" and the 7:30 PM final) told via Rough sheet 'P&L reminder log'!P16: send two triggers once the pre-check is clean, 'send b2c daily report' then 'send b2c new pnl'.
- 30 Dec (later, commit `828ed7c`): admin catch-up send POST `type:'b2c_daily_dm_resend'` `{throughDate, dryRun}` sends the old Daily Report through that day to the DM recipients (same sheet checks; logged 'b2c daily report (dm resend)', which the once-a-day guard ignores). Used 30 Dec to send the 28 Dec report to Shubham Bansal and Aayush Juneja: both delivered (so the bot's DM permission works).
- 30 Dec (later, commit `e5636df`): Slack never shows anyone else a bot's DMs, not even the app's owner. To see what the bot sent someone, POST `type:'slack_channel_history'` with `channel` = the person's user id (U...): it opens the bot's DM with them and reads it with the bot's `im:history` (admin only, read only); `withReplies:true` also lists the files in each thread. Checked 30 Dec: both DMs hold the 28 Dec P&L (16 rows) and Cash Flow (20 rows) with the Cash Flow picture in its thread.
- 30 Dec (later, commit `1e93334`): Shivam (U08NNBB7FBP) added as a third recipient in `b2c_daily_dm_users`, so he gets the same daily DM in his chat with the Quantum app. `b2c_daily_dm_resend` takes `only:[userId]`; used to send him the 28 Dec copy.
- 30 Dec (later): Manish Singh wanted the current month too. Code (this commit) reads an optional MTD column: if the New P&L tab has numbers in its 8th column, the layout is MTD | % | FYTD | % | JFM | % | FY | % (message, table and picture get MTD first); otherwise the old 7-column layout. Ranges widened to A1:I40 and I1:L2, and "Revenue to" is found by its label. The sheet has NOT got an MTD column yet, so the daily report is unchanged until one is added. One-time picture with MTD (1 to 29 Dec) built locally and DMed to Manish as Shivam (D0D11FBU006). Fixed in the B2C workbook: 'Cost Split (Bharti)'!J7:M7 (Student success, Dec to Mar) were text, so SUMs skipped them; retyped as numbers (same values).

## 2026-12-31 -- B2C: MTD version of the new-format P&L by DM (commits `593884d`, `c89ff8d`)

Shivam's call: the version Manish Singh got on 30 Dec (MTD | FYTD | JFM est. | FY 2026-27) goes daily by DM; #b2c-leverage-core keeps the FYTD | JFM | FY report unchanged; the old Daily Report goes by DM to Shubham Bansal and Shivam only (Aayush Juneja removed).
- Sheet: B2C workbook 'New P&L' got MTD (B) and % of rev (C) columns, formulas; helper dates moved to K1:L2 ('Revenue to' = L1). MTD rules = FYTD's: revenue, product cost (O), performance marketing (N) from the 1st to 'Revenue to'; offline (P) to month end; branding 0; Bharti's lines from 'Cost Split (Bharti)' current month via INDEX(..., MOD(MONTH($L$1)-4,12)+1).
- Code: `buildNewPnlJob(src, { withMtd })` (lib/b2cNewPnlReport.mjs): the channel job always drops MTD; withMtd builds statement `pnl_new_mtd` and throws if the tab has no MTD columns. `buildB2CNewPnlJobs` returns `mtdJob`; `sendB2CMtdDms` DMs it to `app_preferences.b2c_mtd_dm_users` right after the new-format report reaches the channel (direct send in `sendB2CNewPnlDaily`, or Approve + PIN on `pnl_new`, where it is skipped if the sheet moved to another day). The 'send b2c new pnl' reply ends with 'MTD version sent by DM: ...'. Admin POST `type:'b2c_mtd_dm_send'` `{dryRun, only, includeImage}` for a test / catch-up (same checks; logged 'b2c new pnl mtd (dm manual)').
- Prefs set 31 Dec: `b2c_daily_dm_users` = Shubham Bansal, Shivam; `b2c_mtd_dm_users` = Shivam (test, delivered with picture in thread), to add Manish Singh U0B523VSA9Z, Aayush Juneja U0CN0U278LS, Shubham Bansal U0BKWELHAJH after Shivam's OK.
- Cloud jobs told via Rough sheet 'P&L reminder log'!P18 (same two triggers; MTD DMs ride on 'send b2c new pnl').
- 31 Dec (later, commit `88cabd1`): MTD DMs go once a day per person. `sendB2CMtdDms` reads today's (IST) report_logs for the MTD types and skips anyone already listed as 'slack-dm:<id>'; logs now list only delivered people. The admin dry run (`b2c_mtd_dm_send` `dryRun:true`) shows `alreadySentToday` and `dailySendWouldGoTo`. Checked live 31 Dec: all four already had it, so the core-channel send today would DM nobody.

## 2027-01-02 -- B2C: December close posted with MTD to #b2c-leverage-core (commit `716e51e`)

Shivam's call: the report through 31 Dec goes to the core channel with the MTD column (MTD | FYTD | JFM est. | FY 2026-27), this once only; from the next report the channel goes back to FYTD | JFM | FY and the MTD DMs continue.
- New admin POST `type:'b2c_new_pnl_channel_once'` `{part:'pnl'|'cashflow', withMtd, throughDate, dryRun, includeImage}`: posts one part straight to the approval channel after the usual sheet checks (P&L part also needs 'Revenue to' = the checked day). No MTD DMs, no once-a-day guard; logged 'b2c new pnl <part> (manual channel)'. Helpers `pickOnceJob` / `onceProblems` in lib/b2cNewPnlReport.mjs (tests tests/unit/b2cNewPnlOnce.test.js).
- 2 Jan 13:05: P&L with MTD (1 to 31 Dec, ts 1798875349.952319) and Cash Flow (MTD 1 Dec to 31 Dec, ts 1798875353.997219) posted to #b2c-leverage-core; old report through 31 Dec DMed to Shubham Bansal and Shivam (`b2c_daily_dm_resend`).
- Fixed in the B2C workbook: Daily P&L J277 (Upskilling, 31 Dec) was text '11,50,000', so L277 showed #VALUE! and MTD/FYTD left it out; retyped as a number. Change log in Process!A2.
- Cloud jobs told via Rough sheet 'P&L reminder log'!P19: no report triggers on 2 Jan; normal from 4 Jan.
- Watch: the 'New P&L' MTD follows 'Revenue to' (last day with AC filled), so once 1 Jan is filled it shows January.
