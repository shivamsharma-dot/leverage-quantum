// Central registry of lazy-loaded page chunks, used by App.jsx's React.lazy()
// calls AND by Sidebar.jsx to warm a chunk on hover before the user clicks.
// Keeping one source of truth means a hover-prefetch and the route's own
// lazy() import resolve to the exact same chunk (browser module cache dedupes
// the network fetch either way).
import { prefetchOverallCsv } from './overallPrefetch'
export const COMPONENT_IMPORTS = {
  DashboardHome: () => import('../pages/DashboardHome'),
  OverallDashboard: () => import('../pages/OverallDashboard'),
  ROASDashboard: () => import('../pages/ROASDashboard'),
  RevenueDashboard: () => import('../pages/RevenueDashboard'),
  OrganicSocialDashboard: () => import('../pages/OrganicSocialDashboard'),
  LeadQualificationDashboard: () => import('../pages/LeadQualificationDashboard'),
  HumanQLDetailDashboard: () => import('../pages/HumanQLDetailDashboard'),
  AIQLDetailDashboard: () => import('../pages/AIQLDetailDashboard'),
  HumanUnassignedDashboard: () => import('../pages/HumanUnassignedDashboard'),
  AIUnassignedDashboard: () => import('../pages/AIUnassignedDashboard'),
  FutworkErrorsDashboard: () => import('../pages/FutworkErrorsDashboard'),
  LeadQualificationSchemaDashboard: () => import('../pages/LeadQualificationSchemaDashboard'),
  WhatsAppDashboard: () => import('../pages/WhatsAppDashboard'),
  MTDDashboard: () => import('../pages/MTDDashboard'),
  MetaAdsDashboard: () => import('../pages/MetaAdsDashboard'),
  LeverageCareersDashboard: () => import('../pages/LeverageCareersDashboard'),
  AppsDashboard: () => import('../pages/AppsDashboard'),
  GoogleAdsDashboard: () => import('../pages/GoogleAdsDashboard'),
  ReferralDashboard: () => import('../pages/ReferralDashboard'),
  LeadsAssignedDashboard: () => import('../pages/LeadsAssignedDashboard'),
  LeadSquaredDashboard: () => import('../pages/LeadSquaredDashboard'),
  LiveQLsDashboard: () => import('../pages/LiveQLsDashboard'),
  NotAttemptedDashboard: () => import('../pages/NotAttemptedDashboard'),
  CoachNpsDashboard: () => import('../pages/CoachNpsDashboard'),
  TeamMappingDashboard: () => import('../pages/TeamMappingDashboard'),
  SuperTrackerDashboard: () => import('../pages/SuperTrackerDashboard'),
  AskAI: () => import('../pages/AskAI'),
  AgentsDashboard: () => import('../pages/AgentsDashboard'),
  MarketingPerformanceReport: () => import('../pages/MarketingPerformanceReport'),
  CeoB2CDashboard: () => import('../pages/CeoB2CDashboard'),
  ManagerEbitdaDashboard: () => import('../pages/ManagerEbitdaDashboard'),
  MarketingReviewDashboard: () => import('../pages/MarketingReviewDashboard'),
  SalesDataCheckDashboard: () => import('../pages/SalesDataCheckDashboard'),
  SettingsPage: () => import('../pages/SettingsPage'),
}

// Route path (no query string) -> component key above.
const ROUTE_COMPONENT = {
  '/': 'DashboardHome',
  '/dashboard/overall': 'OverallDashboard',
  '/dashboard/overall-bigquery': 'OverallDashboard',
  '/dashboard/roas': 'ROASDashboard',
  '/dashboard/mtd': 'MTDDashboard',
  '/dashboard/revenue': 'RevenueDashboard',
  '/dashboard/organic-social': 'OrganicSocialDashboard',
  '/dashboard/lq-ops': 'LeadQualificationDashboard',
  '/dashboard/lq-ops-monthly': 'LeadQualificationDashboard',
  '/dashboard/lq-ops-detail': 'HumanQLDetailDashboard',
  '/dashboard/lq-ops-ai-detail': 'AIQLDetailDashboard',
  '/dashboard/lq-ops-human-unassigned': 'HumanUnassignedDashboard',
  '/dashboard/lq-ops-ai-unassigned': 'AIUnassignedDashboard',
  '/dashboard/futwork-errors': 'FutworkErrorsDashboard',
  '/dashboard/lq-field-schema': 'LeadQualificationSchemaDashboard',
  '/dashboard/referral': 'ReferralDashboard',
  '/dashboard/leads-assigned': 'LeadsAssignedDashboard',
  '/dashboard/leadsquared': 'LeadSquaredDashboard',
  '/dashboard/coach-nps': 'CoachNpsDashboard',
  '/dashboard/team-mapping': 'TeamMappingDashboard',
  '/dashboard/super-tracker': 'SuperTrackerDashboard',
  '/dashboard/whatsapp': 'WhatsAppDashboard',
  '/dashboard/meta-ads': 'MetaAdsDashboard',
  '/dashboard/leverage-careers': 'LeverageCareersDashboard',
  '/dashboard/apps': 'AppsDashboard',
  '/dashboard/live-qls': 'LiveQLsDashboard',
  '/dashboard/not-attempted': 'NotAttemptedDashboard',
  '/dashboard/google-ads': 'GoogleAdsDashboard',
  '/ask-ai': 'AskAI',
  '/dashboard/agents': 'AgentsDashboard',
  '/dashboard/marketing-performance': 'MarketingPerformanceReport',
  '/dashboard/ceo-b2c-pnl': 'CeoB2CDashboard',
  '/dashboard/ceo-b2c-cashflow': 'CeoB2CDashboard',
  '/dashboard/manager-ebitda': 'ManagerEbitdaDashboard',
  '/dashboard/marketing-review': 'MarketingReviewDashboard',
  '/dashboard/sales-data-check': 'SalesDataCheckDashboard',
  '/settings': 'SettingsPage',
  '/settings/reports/email': 'SettingsPage',
  '/settings/reports/slack': 'SettingsPage',
}

const warmed = new Set()

// Which page code a route needs (query string ignored), or null.
export function routeCodeKey(path) {
  const base = String(path || '').split('?')[0]
  return ROUTE_COMPONENT[base] || null
}

// Start downloading the current route's page code at app start, in parallel with the
// sign-in check, instead of only after it (2026-12-12). Code only, never data: page
// code is the same public bundle for everyone, so this needs no sign-in.
export function prefetchRouteCode(path) {
  const key = routeCodeKey(path)
  if (!key || warmed.has(key)) return
  warmed.add(key)
  COMPONENT_IMPORTS[key]().catch(() => { warmed.delete(key) })
}

// Warm a single route's chunk (e.g. on sidebar hover/focus). Safe to call
// repeatedly - only fetches once per session.
export function prefetchRoute(path) {
  const base = (path || '').split('?')[0]
  const key = ROUTE_COMPONENT[base]
  if (!key || warmed.has(key)) return
  warmed.add(key)
  COMPONENT_IMPORTS[key]().catch(() => { warmed.delete(key) })
  // Overall's Sheet-mode CSV is a real, ~43MB, network-bound cost that only
  // starts once the page actually mounts -- warming the JS chunk alone (above)
  // does not touch it. Deliberately scoped to the plain Sheet route only, not
  // '/dashboard/overall-bigquery' (a different data source entirely, reading
  // from a Supabase-cached BigQuery table, not this sheet).
  if (base === '/dashboard/overall') prefetchOverallCsv()
}

let allWarmed = false

// Warm every page chunk in the background (idle time) so most navigations
// never hit the Suspense fallback at all, even without a hover first.
export function prefetchAllRoutes() {
  if (allWarmed) return
  allWarmed = true
  Object.entries(COMPONENT_IMPORTS).forEach(([key, load]) => {
    if (warmed.has(key)) return
    warmed.add(key)
    load().catch(() => { warmed.delete(key) })
  })
}
