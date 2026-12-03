<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { RouterView, RouterLink, useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useClubStore } from '@/stores/club'
import { useClickOutside } from '@/composables/useClickOutside'
import { useCrmShellCompact } from '@/composables/useCrmShellCompact'
import { usePermissions } from '@/composables/usePermissions'
import { useClubSettingsStore } from '@/stores/clubSettings'
import { useToast } from '@/composables/useToast'
import {
  members as membersApi,
  applications as applicationsApi,
  enquiries as enquiriesApi,
  events as eventsApi,
  tournaments as tournamentsApi,
  venueBookings as venueBookingsApi,
  teamSelections as teamSelectionsApi,
  type VariantModules,
} from '@torny/api-client'
import { useHonourCategoriesStore } from '@/stores/honourCategories'
import { useNotificationsStore } from '@/stores/notifications'
import NotificationsDropdown from '@/components/NotificationsDropdown.vue'
import NewMenu from '@/components/NewMenu.vue'
import UserMenu from '@/components/UserMenu.vue'
import CrmToast from '@/components/CrmToast.vue'
import AccountSuspendedModal from '@/components/AccountSuspendedModal.vue'
import AccountBannedModal from '@/components/AccountBannedModal.vue'
import AdminImpersonationBanner from '@/components/admin/AdminImpersonationBanner.vue'

const auth = useAuthStore()
const club = useClubStore()
const settingsStore = useClubSettingsStore()
const { can, canAny, isPro, canManageTeam, plan } = usePermissions()
/** Badge next to the Torny wordmark — shows the active club's plan tier.
 *  Capitalised for the badge style. Falls back to the plan computed's default
 *  ('starter') if no club is active, so the badge never flashes empty. */
const planBadge = computed(() => (plan.value === 'pro' ? 'Pro' : 'Starter'))
const route = useRoute()
const router = useRouter()
const toast = useToast()

/** Fetch the club settings payload once on mount + when the active club
 *  changes. This is how the shell surfaces the persisted logo without
 *  relying on the CORS-blocked GET /clubs/:id endpoint. */
async function loadSettings() {
  const cid = club.current?.id
  if (typeof cid === 'number' && settingsStore.loadedClubId !== cid) {
    await settingsStore.fetch(cid)
  }
}
onMounted(loadSettings)
watch(() => club.current?.id, loadSettings)

/**
 * Re-hydrate the auth user on every CRM mount + watch for plan transitions.
 *
 * Without the refresh, a user who upgrades their plan or has their
 * permissions changed in another tab would be stuck on the cached
 * localStorage copy until they sign out + back in — their sidebar (which
 * gates by `plan` + `permissions[]`) would silently ignore the change.
 *
 * The plan-transition toast catches the webhook race: Stripe sends the user
 * back to /crm/settings/billing?result=updated before Stripe's webhook has
 * flipped `clubs_data.plan` — so SettingsView's existing "Subscription
 * updated" toast fires first, then the plan quietly promotes later. Here we
 * snapshot the plan before the refresh and toast specifically when it
 * transitions, so the admin gets confirmation when the Pro features
 * *actually* unlock on their session.
 */
onMounted(async () => {
  const activeClubId = club.current?.id
  const planBefore = activeClubId != null
    ? auth.user?.clubs.find((c) => c.id === activeClubId)?.plan ?? null
    : null

  await auth.refresh()

  // Propagate the fresh clubs[] to the club store — if the current club's
  // plan or permissions changed, downstream computeds re-evaluate on their
  // own, but any club-list drift (e.g. a membership removed in another tab)
  // should pick a new current club here.
  club.syncFromUserClubs(auth.user?.clubs)

  // Detect plan transition on the active club. Only toast when we have a
  // known previous value (so the initial login after sign-in doesn't fire).
  if (planBefore && activeClubId != null) {
    const planAfter = auth.user?.clubs.find((c) => c.id === activeClubId)?.plan ?? null
    if (planAfter && planAfter !== planBefore) {
      if (planAfter === 'pro' && planBefore === 'starter') {
        toast.success("You're on Pro — tournaments, venue hire, team selections and honour boards are unlocked.")
      } else if (planAfter === 'starter' && planBefore === 'pro') {
        toast.info('Your plan is now Starter. Pro-only sections are hidden.')
      }
    }
  }
})

/** Logo URL with fallback chain — settings payload wins, club store
 *  covers the pre-fetch moment (from a previous session's localStorage). */
const clubLogoUrl = computed<string | null>(
  () => settingsStore.data?.brand?.logo_url ?? club.current?.logoUrl ?? null,
)

/** Honour-board category count for the sidebar badge — reads from the
 *  shared store so mutations in the honour-board view keep it in sync. */
const honourCategoriesStore = useHonourCategoriesStore()
async function loadHonourCategoryCount() {
  const cid = club.current?.id
  if (typeof cid === 'number') await honourCategoriesStore.fetch(cid)
  else honourCategoriesStore.clear()
}
onMounted(loadHonourCategoryCount)
watch(() => club.current?.id, loadHonourCategoryCount)
const moreOpen = ref(false)
const notifsOpen = ref(false)
const newMenuOpen = ref(false)
const userMenuOpen = ref(false)
const drawerOpen = ref(false)
const clubMenuOpen = ref(false)

/** Compact-shell state — driven by both the user's toggle preference
 *  (persisted) and any view asking for it (e.g. live-preview mode).
 *  See useCrmShellCompact for the reasons counter that keeps them from
 *  stomping. */
const { compact: compactShell, toggle: toggleCompact } = useCrmShellCompact()

/** Mirror the compact flag onto <body data-shell-compact> so global
 *  stylesheets can expand view containers to use the ~176px of width
 *  the collapsed sidebar frees up. See
 *  apps/crm/src/styles/compact-shell.css for the per-view overrides. */
watch(compactShell, (v) => {
  if (typeof document === 'undefined') return
  if (v) document.body.setAttribute('data-shell-compact', '')
  else document.body.removeAttribute('data-shell-compact')
}, { immediate: true })
onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.body.removeAttribute('data-shell-compact')
})

/** Avatar menu — hover-triggered in compact mode so the admin can still
 *  reach their name, email, and sign-out without having to flip the
 *  sidebar open. Also opens on click for touch + keyboard. */
const avatarMenuOpen = ref(false)
function openAvatarMenu() { avatarMenuOpen.value = true }
function closeAvatarMenu() { avatarMenuOpen.value = false }
function toggleAvatarMenu() { avatarMenuOpen.value = !avatarMenuOpen.value }

/** Compact-mode popover positions. The sidebar's `overflow-x: hidden`
 *  (needed to kill the horizontal scroll from 240px menus trying to
 *  escape a 64px column) means absolute-positioned menus would be
 *  clipped. Fix: compute a fixed (viewport-relative) position when the
 *  menu opens, anchored to the trigger element.
 *
 *  Only applies in compact mode; expanded mode keeps its inline
 *  absolute positioning as before. */
const compactClubMenuStyle = ref<Record<string, string>>({})
const compactAvatarMenuStyle = ref<Record<string, string>>({})

function pinCompactMenu(
  trigger: HTMLElement | null,
  target: Ref<Record<string, string>>,
  align: 'top' | 'bottom',
) {
  if (!trigger) { target.value = {}; return }
  const rect = trigger.getBoundingClientRect()
  const left = `${Math.round(rect.right + 10)}px`
  if (align === 'top') {
    target.value = { position: 'fixed', top: `${Math.round(rect.top)}px`, left }
  } else {
    // Anchor the bottom of the menu to the bottom of the trigger so
    // the sign-out item lines up with the avatar.
    target.value = { position: 'fixed', bottom: `${Math.round(window.innerHeight - rect.bottom)}px`, left }
  }
}

const avatarEl = ref<HTMLElement | null>(null)

// ── Compact-mode nav tooltip ──────────────────────────────────
// Single shared tooltip rendered via Teleport to document.body so it
// escapes the sidebar's overflow-x: hidden. Nav links register their
// label + anchor element on mouseenter / focusin; the tooltip's style
// pins it to viewport coordinates computed from the anchor's rect.
const compactTip = ref<{ visible: boolean; label: string; top: number; left: number }>({
  visible: false, label: '', top: 0, left: 0,
})
function showCompactTip(label: string, el: HTMLElement | null) {
  if (!compactShell.value || !el) return
  const rect = el.getBoundingClientRect()
  compactTip.value = {
    visible: true,
    label,
    top: Math.round(rect.top + rect.height / 2),
    // 16px gap keeps the tooltip visually detached from the sidebar's
    // right edge — the 10px gap felt crowded against the icon column.
    left: Math.round(rect.right + 16),
  }
}
function hideCompactTip() { compactTip.value.visible = false }
watch(clubMenuOpen, (open) => {
  if (!compactShell.value) { compactClubMenuStyle.value = {}; return }
  if (open) pinCompactMenu(clubWrapRef.value, compactClubMenuStyle, 'top')
  else compactClubMenuStyle.value = {}
})
watch(avatarMenuOpen, (open) => {
  if (!compactShell.value) { compactAvatarMenuStyle.value = {}; return }
  if (open) pinCompactMenu(avatarEl.value, compactAvatarMenuStyle, 'bottom')
  else compactAvatarMenuStyle.value = {}
})

const userClubs = computed(() => auth.user?.clubs ?? [])

function toggleClubMenu() {
  clubMenuOpen.value = !clubMenuOpen.value
  if (clubMenuOpen.value) {
    notifsOpen.value = false
    newMenuOpen.value = false
    userMenuOpen.value = false
    moreOpen.value = false
  }
}

function pickClub(c: { id: number; name?: string }) {
  if (club.current?.id === c.id) {
    clubMenuOpen.value = false
    return
  }
  club.setCurrent({
    id: c.id,
    name: c.name ?? `Club #${c.id}`,
    slug: null,
    domain: null,
    brandPrimary: null,
    logoUrl: null,
  })
  // Full record (slug, brand, logo) backfills asynchronously via the store.
  void club.hydrateFull()
  clubMenuOpen.value = false
}

function toggleDrawer() {
  drawerOpen.value = !drawerOpen.value
  if (drawerOpen.value) {
    notifsOpen.value = false
    newMenuOpen.value = false
    userMenuOpen.value = false
    moreOpen.value = false
  }
}
function closeDrawer() {
  drawerOpen.value = false
}

// Close the drawer whenever the route changes — RouterLinks inside it
// otherwise leave the drawer open over the newly-navigated page.
watch(() => route.fullPath, closeDrawer)

// Escape key closes the drawer + club menu for keyboard users.
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (clubMenuOpen.value) clubMenuOpen.value = false
  else if (drawerOpen.value) closeDrawer()
}
// Click-outside for the club switcher — the other popovers manage their own.
// Close the club switcher popover when the click lands outside it.
const clubWrapRef = ref<HTMLElement | null>(null)
useClickOutside(clubWrapRef, () => { if (clubMenuOpen.value) clubMenuOpen.value = false })

if (typeof window !== 'undefined') {
  window.addEventListener('keydown', onKeydown)
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onKeydown)
  })
}

function toggleNotifs() {
  notifsOpen.value = !notifsOpen.value
  if (notifsOpen.value) { newMenuOpen.value = false; userMenuOpen.value = false }
}
function toggleNewMenu() {
  newMenuOpen.value = !newMenuOpen.value
  if (newMenuOpen.value) { notifsOpen.value = false; userMenuOpen.value = false }
}
function toggleUserMenu() {
  userMenuOpen.value = !userMenuOpen.value
  if (userMenuOpen.value) { notifsOpen.value = false; newMenuOpen.value = false }
}

const initials = computed(() => {
  if (!auth.user) return '—'
  return `${auth.user.firstName?.[0] ?? ''}${auth.user.lastName?.[0] ?? ''}`.toUpperCase()
})
const clubInitials = computed(() => {
  const name = club.current?.name ?? ''
  return name.split(/\s+/).map(w => w[0]).slice(0, 3).join('').toUpperCase() || '—'
})
const crumbTitle = computed(() => String(route.name ?? '').replace(/-/g, ' '))

type NavIcon =
  | 'dashboard' | 'members' | 'applications' | 'enquiries' | 'venue-bookings'
  | 'venue-packages'
  | 'website' | 'events' | 'teams' | 'honour' | 'tournaments'
  | 'communications' | 'site-settings' | 'settings'

interface NavItem {
  to: string
  label: string
  icon: NavIcon
  count?: number | string
  /** `accent` = draw-attention pill (unhandled items); `neutral` = informational. */
  countTone?: 'accent' | 'neutral'
  /** Hidden when the active club's `permissions[]` doesn't include this string.
   *  Owners have `*`, admins have an explicit full bundle, members have the
   *  stored bundle. Brief 94 §2.2. Omit for always-visible items. */
  permission?: string
  /** When true, also requires the active club to be on the Pro plan. Starter
   *  clubs hide the item entirely even if the permission is granted (brief 94
   *  §8 — plan gating comes first). */
  requiresPro?: boolean
  /** When true, visibility is owner+admin only (hard-coded, not permission-
   *  gated). Used for the Settings entry which contains sub-sections like
   *  Billing / Danger / Team access that are role-gated. */
  requiresTeamManager?: boolean
  /** Brief 105 — variant module key. When set and the club's variant
   *  config reports `modules[key] === false`, the item is hidden. Omit
   *  for items that aren't vertical-gated (Dashboard, Website, Settings). */
  module?: keyof VariantModules
}
// Live counts pulled once per active club. Falls back to '—' while loading
// so the sidebar never flashes stale numbers when the user switches clubs.
const memberCount = ref<number | null>(null)

async function loadMemberCount(clubId: number) {
  try {
    // limit=1 keeps the payload tiny — we only need counts.total which is
    // returned regardless of how many rows come back.
    const res = await membersApi.listRoster(clubId, { limit: 1, include_invites: false })
    memberCount.value = res.counts.total
  } catch {
    memberCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') loadMemberCount(id)
    else memberCount.value = null
  },
  { immediate: true },
)

// MembersView broadcasts the fresh count after every add / remove / update so
// the sidebar doesn't lag behind actions.
function onRosterCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') memberCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:roster-count', onRosterCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:roster-count', onRosterCountUpdate))
}

// ── Applications pending count ────────────────────────────────
// Sidebar badge shows how many applications need triage. Reads brief 38's
// list endpoint with limit=1 so we only pay for the counts envelope. Kept
// in sync by ApplicationsView broadcasting torny:applications-count after
// every load / approve / reject.
const applicationsPendingCount = ref<number | null>(null)
async function loadApplicationsCount(clubId: number) {
  try {
    const res = await applicationsApi.list(clubId, { status: 'pending', limit: 1 })
    applicationsPendingCount.value = res.counts.pending
  } catch {
    applicationsPendingCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadApplicationsCount(id)
    else applicationsPendingCount.value = null
  },
  { immediate: true },
)

function onApplicationsCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') applicationsPendingCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:applications-count', onApplicationsCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:applications-count', onApplicationsCountUpdate))
}

// ── Notifications (brief 40) ──────────────────────────────────
// The store handles the 60s poll + Page Visibility pause internally.
// We just start/stop it when the active club flips.
const notificationsStore = useNotificationsStore()
const unreadNotifications = computed(() => notificationsStore.unreadCount)

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') notificationsStore.startPolling(id)
    else notificationsStore.clear()
  },
  { immediate: true },
)
onBeforeUnmount(() => notificationsStore.stopPolling())

// ── Enquiries new count (brief 41) ────────────────────────────
// Cheap counts-only fetch — status='new' with limit=1 keeps the payload
// tiny. Broadcasts from EnquiriesView keep it live after mutations.
const enquiriesNewCount = ref<number | null>(null)
async function loadEnquiriesCount(clubId: number) {
  try {
    const res = await enquiriesApi.list(clubId, { status: 'new', limit: 1 })
    enquiriesNewCount.value = res.counts.new
  } catch {
    enquiriesNewCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadEnquiriesCount(id)
    else enquiriesNewCount.value = null
  },
  { immediate: true },
)

function onEnquiriesCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') enquiriesNewCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:enquiries-count', onEnquiriesCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:enquiries-count', onEnquiriesCountUpdate))
}

// ── Venue bookings pending count ──────────────────────────────
// Server returns authoritative counts in the list envelope. We only
// need the pending bucket; limit=1 keeps the payload tiny.
// VenueBookingsView broadcasts `torny:venue-bookings-count` after
// mutations so the sidebar badge stays in sync without a second fetch.
const venueBookingsNewCount = ref<number | null>(null)
async function loadVenueBookingsCount(clubId: number) {
  try {
    const res = await venueBookingsApi.list(clubId, { status: ['pending'], limit: 1 })
    venueBookingsNewCount.value = res.counts.pending
  } catch {
    venueBookingsNewCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadVenueBookingsCount(id)
    else venueBookingsNewCount.value = null
  },
  { immediate: true },
)

function onVenueBookingsCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') venueBookingsNewCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:venue-bookings-count', onVenueBookingsCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:venue-bookings-count', onVenueBookingsCountUpdate))
}

// ── Events upcoming count ─────────────────────────────────────
// One rolling year forward. EventsView dispatches torny:events-count after
// its own fetch so the sidebar doesn't refetch when the user is on Events.
const eventsUpcomingCount = ref<number | null>(null)
async function loadEventsCount(clubId: number) {
  try {
    const today = new Date().toISOString().slice(0, 10)
    const nextYear = new Date()
    nextYear.setFullYear(nextYear.getFullYear() + 1)
    const list = await eventsApi.list(clubId, { from: today, to: nextYear.toISOString().slice(0, 10) })
    eventsUpcomingCount.value = list.length
  } catch {
    eventsUpcomingCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadEventsCount(id)
    else eventsUpcomingCount.value = null
  },
  { immediate: true },
)

function onEventsCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') eventsUpcomingCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:events-count', onEventsCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:events-count', onEventsCountUpdate))
}

// ── Tournaments active count (brief 47) ───────────────────────
// "Active" = anything not in a terminal state. Cheap counts-only fetch
// (`limit=1`) uses the backend `counts` envelope. Kept fresh by
// TournamentsListView broadcasting `torny:tournaments-count` after its
// own load.
const tournamentsActiveCount = ref<number | null>(null)
async function loadTournamentsCount(clubId: number) {
  try {
    const res = await tournamentsApi.list(clubId, { limit: 1 })
    const c = res.counts
    tournamentsActiveCount.value =
      (c?.draft ?? 0) + (c?.published ?? 0) + (c?.entries_closed ?? 0) + (c?.in_progress ?? 0)
  } catch {
    tournamentsActiveCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadTournamentsCount(id)
    else tournamentsActiveCount.value = null
  },
  { immediate: true },
)

function onTournamentsCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') tournamentsActiveCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:tournaments-count', onTournamentsCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:tournaments-count', onTournamentsCountUpdate))
}

// ── Team selections upcoming count ────────────────────────────
// Sidebar badge shows how many upcoming selections (draft / confirmed /
// sent) the admin has in flight. Reads brief 74's list endpoint with
// `limit=1` so we only pay for the counts envelope.
const teamSelectionsUpcomingCount = ref<number | null>(null)
async function loadTeamSelectionsCount(clubId: number) {
  try {
    const res = await teamSelectionsApi.list(clubId, { scope: 'upcoming', limit: 1 })
    teamSelectionsUpcomingCount.value = res.total
  } catch {
    teamSelectionsUpcomingCount.value = null
  }
}

watch(
  () => club.current?.id,
  (id) => {
    if (id != null && typeof id === 'number') void loadTeamSelectionsCount(id)
    else teamSelectionsUpcomingCount.value = null
  },
  { immediate: true },
)

function onTeamSelectionsCountUpdate(e: Event) {
  const detail = (e as CustomEvent).detail
  if (typeof detail === 'number') teamSelectionsUpcomingCount.value = detail
}
if (typeof window !== 'undefined') {
  window.addEventListener('torny:team-selections-count', onTeamSelectionsCountUpdate)
  onBeforeUnmount(() => window.removeEventListener('torny:team-selections-count', onTeamSelectionsCountUpdate))
}

interface NavGroup {
  label: string
  items: NavItem[]
  /** Hidden from the mobile "More" sheet because the group is already
   *  represented by the bottom tabbar (Home + Members + Apps + Enquiries). */
  skipMobileMore?: boolean
}

const sidebarGroups = computed<NavGroup[]>(() => [
  {
    label: 'Overview',
    skipMobileMore: true,
    items: [
      { to: '/crm/dashboard', label: 'Dashboard', icon: 'dashboard' },
    ],
  },
  {
    label: 'People',
    skipMobileMore: true,
    items: [
      { to: '/crm/members', label: club.terminology.member_plural, icon: 'members', count: memberCount.value ?? '—', countTone: 'neutral', permission: 'members:read', module: 'members' },
      {
        to: '/crm/applications',
        label: club.terminology.application_plural,
        icon: 'applications',
        permission: 'applications:read',
        module: 'applications',
        ...(applicationsPendingCount.value != null
          ? { count: applicationsPendingCount.value, countTone: applicationsPendingCount.value > 0 ? 'accent' as const : 'neutral' as const }
          : {}),
      },
      {
        to: '/crm/enquiries',
        label: 'Enquiries',
        icon: 'enquiries',
        permission: 'enquiries:read',
        module: 'enquiries',
        ...(enquiriesNewCount.value != null
          ? { count: enquiriesNewCount.value, countTone: enquiriesNewCount.value > 0 ? 'accent' as const : 'neutral' as const }
          : {}),
      },
    ],
  },
  {
    label: 'Play',
    items: [
      {
        to: '/crm/events',
        label: 'Events',
        icon: 'events',
        permission: 'events:read',
        module: 'events',
        ...(eventsUpcomingCount.value != null
          ? { count: eventsUpcomingCount.value, countTone: 'neutral' as const }
          : {}),
      },
      {
        to: '/crm/teams',
        label: 'Team selections',
        icon: 'teams',
        permission: 'team_selections:read',
        requiresPro: true,
        module: 'team_selections',
        ...(teamSelectionsUpcomingCount.value != null
          ? { count: teamSelectionsUpcomingCount.value, countTone: 'neutral' as const }
          : {}),
      },
      {
        to: '/crm/tournaments',
        label: 'Tournaments',
        icon: 'tournaments',
        permission: 'tournaments:read',
        requiresPro: true,
        module: 'tournaments',
        ...(tournamentsActiveCount.value != null
          ? { count: tournamentsActiveCount.value, countTone: tournamentsActiveCount.value > 0 ? 'accent' as const : 'neutral' as const }
          : {}),
      },
      {
        to: '/crm/honour-board',
        label: 'Honour board',
        icon: 'honour',
        permission: 'honour_board:read',
        requiresPro: true,
        module: 'honour_board',
        ...(honourCategoriesStore.loadedClubId != null
          ? { count: honourCategoriesStore.count, countTone: 'neutral' as const }
          : {}),
      },
    ],
  },
  {
    label: 'Venue',
    items: [
      {
        to: '/crm/venue-bookings',
        label: 'Venue bookings',
        icon: 'venue-bookings',
        permission: 'venue_bookings:read',
        requiresPro: true,
        module: 'venue_bookings',
        ...(venueBookingsNewCount.value != null
          ? { count: venueBookingsNewCount.value, countTone: venueBookingsNewCount.value > 0 ? 'accent' as const : 'neutral' as const }
          : {}),
      },
      { to: '/crm/venue-packages', label: 'Venue packages', icon: 'venue-packages', permission: 'venue_packages:read', requiresPro: true, module: 'venue_packages' },
    ],
  },
  {
    label: 'Reach',
    items: [
      { to: '/crm/website', label: 'Website', icon: 'website', permission: 'website:view' },
      { to: '/crm/communications', label: 'Communications', icon: 'communications', permission: 'communications:read', module: 'communications' },
    ],
  },
  {
    label: 'Settings',
    items: [
      // Settings top-level is visible if the user can reach ANY sub-section.
      // Billing / Danger / Team access are role-gated (owner/admin) and aren't
      // in the permissions[] allowlist, so we also pass if canManageTeam is true.
      { to: '/crm/settings', label: 'Settings', icon: 'settings' },
    ],
  },
])

const SETTINGS_SUBSECTION_PERMS = [
  'settings:brand',
  'settings:membership',
  'settings:hours',
  'settings:enquiries',
  'settings:integrations',
]

/** Filter sidebar items by the active club's permission bundle + plan + the
 *  variant config's module map. Empty groups collapse out so the user doesn't
 *  see orphan section headers. */
const visibleSidebarGroups = computed<NavGroup[]>(() =>
  sidebarGroups.value
    .map((g) => ({
      ...g,
      items: g.items.filter((item) => {
        // Settings top-level: visible when caller can reach any sub-section OR
        // is owner/admin (billing/danger/team access are role-gated).
        if (item.to === '/crm/settings') {
          return canManageTeam.value || canAny(...SETTINGS_SUBSECTION_PERMS)
        }
        if (item.requiresPro && !isPro.value) return false
        if (item.permission && !can(item.permission)) return false
        // Brief 105: hide items whose variant module is disabled. All
        // true for the `club` vertical so this is a no-op today.
        if (item.module && !club.modules[item.module]) return false
        return true
      }),
    }))
    .filter((g) => g.items.length > 0),
)

/** Mobile "More" sheet excludes groups already reachable from the
 *  bottom tabbar (Overview, People). */
const mobileMoreGroups = computed<NavGroup[]>(() =>
  visibleSidebarGroups.value.filter((g) => !g.skipMobileMore),
)

async function signOut() {
  closeDrawer()
  auth.clearSession()
  club.clear()
  await router.push({ name: 'sign-in' })
}

interface TabItem { to: string; label: string; count?: number; icon: 'home' | 'members' | 'apps' | 'enquiries' | 'more'; permission?: string; module?: keyof VariantModules }
const bottomTabs = computed<TabItem[]>(() => {
  // Mobile tab labels stay short — use the terminology singular rather
  // than cramming the plural (e.g. "Contact" over "Contacts" if a future
  // vertical ships longer labels). Members stays as the plural because
  // the icon slot is already wide enough for it.
  const all: TabItem[] = [
    { to: '/crm/dashboard', label: 'Home', icon: 'home' },
    { to: '/crm/members', label: club.terminology.member_plural, icon: 'members', count: memberCount.value ?? undefined, permission: 'members:read', module: 'members' },
    { to: '/crm/applications', label: club.terminology.application_plural, count: applicationsPendingCount.value ?? undefined, icon: 'apps', permission: 'applications:read', module: 'applications' },
    { to: '/crm/enquiries', label: 'Enquiries', count: enquiriesNewCount.value ?? undefined, icon: 'enquiries', permission: 'enquiries:read', module: 'enquiries' },
  ]
  return all.filter((t) => {
    if (t.permission && !can(t.permission)) return false
    if (t.module && !club.modules[t.module]) return false
    return true
  })
})
</script>

<template>
  <!-- Brief 123 §6.1 — impersonation banner outside .shell so the shell's
       flex-row layout isn't disrupted. Banner is only visible during an
       active impersonation session; otherwise renders nothing. -->
  <AdminImpersonationBanner />
  <div class="shell">
    <!-- Backdrop for the mobile / tablet drawer. -->
    <div
      v-if="drawerOpen"
      class="drawer-backdrop"
      aria-hidden="true"
      @click="closeDrawer"
    />

    <!-- Sidebar. Sticky column on desktop (≥1024). Off-canvas drawer
         with a slide-in transform below that, opened by the hamburger. -->
    <aside class="sidebar" :class="{ 'is-open': drawerOpen, 'is-compact': compactShell }">
      <div class="sidebar__brand">
        <!-- Brand row.
               Expanded: blue dot + "Torny" wordmark + plan tag.
               Compact: single-letter T + blue dot (wordmark + tag hide
               via CSS).
             Dot is the consistent brand touchpoint across both modes;
             in compact mode the T leads so the mark reads "T •" with
             the dot acting as a trailing accent rather than a prefix. -->
        <span class="sidebar__brand-inner">
          <span class="sidebar__brand-letter" aria-hidden="true">T</span>
          <span class="sidebar__dot" />
          <span class="sidebar__wordmark">Torny</span>
          <span class="sidebar__tag">{{ planBadge }}</span>
        </span>

        <button
          class="sidebar__close"
          type="button"
          aria-label="Close menu"
          @click="closeDrawer"
        >
          <svg viewBox="0 0 12 12" fill="none" width="12" height="12" aria-hidden="true">
            <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
          </svg>
        </button>
      </div>

      <div ref="clubWrapRef" class="sidebar__club-wrap">
        <button
          type="button"
          class="sidebar__club"
          :class="{ 'sidebar__club--open': clubMenuOpen }"
          :aria-expanded="clubMenuOpen ? 'true' : 'false'"
          :title="compactShell ? (club.current?.name ?? 'Select a club') : undefined"
          @click="toggleClubMenu"
        >
          <div class="sidebar__club-badge" :class="{ 'sidebar__club-badge--logo': !!clubLogoUrl }">
            <img
              v-if="clubLogoUrl"
              :src="clubLogoUrl"
              :alt="`${club.current?.name ?? 'Club'} logo`"
              class="sidebar__club-logo"
            />
            <span v-else>{{ clubInitials }}</span>
          </div>
          <div class="sidebar__club-info">
            <div class="sidebar__club-label">Current club</div>
            <div class="sidebar__club-name">{{ club.current?.name ?? 'Select a club' }}</div>
          </div>
          <svg viewBox="0 0 16 16" fill="none" width="16" height="16" aria-hidden="true" class="sidebar__club-chev">
            <path d="M6 4l4 4-4 4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>

        <div v-if="clubMenuOpen" class="club-menu" :style="compactClubMenuStyle" @click.stop>
          <div class="club-menu__label">Your clubs</div>
          <div class="club-menu__list">
            <button
              v-for="c in userClubs"
              :key="c.id"
              type="button"
              class="club-menu__item"
              :class="{ 'is-active': club.current?.id === c.id }"
              @click="pickClub(c)"
            >
              <span class="club-menu__item-name">{{ c.name ?? `Club #${c.id}` }}</span>
              <span v-if="club.current?.id === c.id" class="club-menu__check" aria-hidden="true">
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                  <path d="M3 8.5L6.5 12L13 4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
                </svg>
              </span>
            </button>
            <div v-if="userClubs.length === 0" class="club-menu__empty">You're not on any clubs yet.</div>
          </div>
          <div class="club-menu__divider" />
          <RouterLink to="/claim" class="club-menu__action" @click="clubMenuOpen = false">
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" />
            </svg>
            <span>Claim another club</span>
          </RouterLink>
        </div>
      </div>

      <nav class="sidebar__nav">
        <template v-for="group in visibleSidebarGroups" :key="group.label">
          <div class="sidebar__section-label">{{ group.label }}</div>
          <RouterLink
            v-for="item in group.items"
            :key="item.to"
            :to="item.to"
            class="sidebar__link"
            active-class="is-active"
            @mouseenter="(e: MouseEvent) => showCompactTip(item.label, e.currentTarget as HTMLElement)"
            @mouseleave="hideCompactTip"
            @focusin="(e: FocusEvent) => showCompactTip(item.label, e.currentTarget as HTMLElement)"
            @focusout="hideCompactTip"
          >
            <span class="sidebar__link-icon" aria-hidden="true">
              <svg v-if="item.icon === 'dashboard'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M3 3h5v5H3zM10 3h5v5h-5zM3 10h5v5H3zM10 10h5v5h-5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'members'" width="18" height="18" viewBox="0 0 18 18" fill="none"><circle cx="7" cy="6" r="3" stroke="currentColor" stroke-width="1.5"/><path d="M13 5a2.5 2.5 0 1 1 0 5M2 15v-1a4 4 0 0 1 4-4h2a4 4 0 0 1 4 4v1M14 10a3 3 0 0 1 3 3v1" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <svg v-else-if="item.icon === 'applications'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M11 2H5a1.5 1.5 0 0 0-1.5 1.5v11A1.5 1.5 0 0 0 5 16h8a1.5 1.5 0 0 0 1.5-1.5V5.5L11 2z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M11 2v3.5h3.5M6.5 9.5h5M6.5 12h5M6.5 7h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <svg v-else-if="item.icon === 'enquiries'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M2.5 4a1.5 1.5 0 0 1 1.5-1.5h10a1.5 1.5 0 0 1 1.5 1.5v7a1.5 1.5 0 0 1-1.5 1.5H7l-3.5 3v-3H4A1.5 1.5 0 0 1 2.5 11V4z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'events'" width="18" height="18" viewBox="0 0 18 18" fill="none"><rect x="2.5" y="4" width="13" height="11" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M2.5 7.5h13M6 2.5v3M12 2.5v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <svg v-else-if="item.icon === 'teams'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M6 3.5h6a1.5 1.5 0 0 1 1.5 1.5v10a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 15V5A1.5 1.5 0 0 1 6 3.5z" stroke="currentColor" stroke-width="1.5"/><path d="M7 2.5h4v2H7zM7 8h4M7 11h3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <svg v-else-if="item.icon === 'tournaments'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M5.5 3v1.5C5.5 6.5 7 8 9 8s3.5-1.5 3.5-3.5V3h-7z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M5.5 3H3v2c0 1 .5 2 2.5 2M12.5 3H15v2c0 1-.5 2-2.5 2M7 11h4l.5 3.5h-5L7 11zM9 8v3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'honour'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 1.5L11.16 6.15L16.2 6.9L12.6 10.5L13.44 15.6L9 13.2L4.56 15.6L5.4 10.5L1.8 6.9L6.84 6.15L9 1.5Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'venue-bookings'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M3 4.5h12v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M3 7.5h12M6 2.5v3M12 2.5v3M6 10.5h3M6 12.5h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>
              <svg v-else-if="item.icon === 'venue-packages'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 2.5l6 3v7l-6 3-6-3v-7l6-3z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M3 5.5l6 3 6-3M9 8.5v7" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'website'" width="18" height="18" viewBox="0 0 18 18" fill="none"><circle cx="9" cy="9" r="6.5" stroke="currentColor" stroke-width="1.5"/><path d="M2.5 9h13M9 2.5c1.8 2.2 2.7 4.3 2.7 6.5s-.9 4.3-2.7 6.5C7.2 13.3 6.3 11.2 6.3 9S7.2 4.7 9 2.5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'communications'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M15.5 3.5 8 11M15.5 3.5l-4.5 12L8 11 3.5 8l12-4.5z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>
              <svg v-else-if="item.icon === 'site-settings'" width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><circle cx="6" cy="5" r="1.5" fill="var(--color-ground)" stroke="currentColor" stroke-width="1.5"/><circle cx="12" cy="9" r="1.5" fill="var(--color-ground)" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="13" r="1.5" fill="var(--color-ground)" stroke="currentColor" stroke-width="1.5"/></svg>
              <svg v-else-if="item.icon === 'settings'" width="18" height="18" viewBox="0 0 18 18" fill="none"><circle cx="9" cy="9" r="2.5" stroke="currentColor" stroke-width="1.5"/><path d="M14.8 10.5a6 6 0 0 0 0-3l1.4-1-1.3-2.3-1.6.5a6 6 0 0 0-2.6-1.5L10.3 1.5h-2.6L7.3 3.2a6 6 0 0 0-2.6 1.5L3.1 4.2 1.8 6.5l1.4 1a6 6 0 0 0 0 3l-1.4 1 1.3 2.3 1.6-.5a6 6 0 0 0 2.6 1.5l.4 1.7h2.6l.4-1.7a6 6 0 0 0 2.6-1.5l1.6.5 1.3-2.3-1.4-1z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/></svg>
            </span>
            <span class="sidebar__link-label">{{ item.label }}</span>
            <span
              v-if="item.count !== undefined"
              class="sidebar__link-count"
              :class="`sidebar__link-count--${item.countTone ?? 'neutral'}`"
            >{{ item.count }}</span>
          </RouterLink>
        </template>
      </nav>

      <!-- Expand/collapse toggle lives above the avatar so the top
           square stays dedicated to the brand mark. Hidden in the
           mobile drawer (the × close button handles that mode). -->
      <button
        class="sidebar__toggle"
        type="button"
        :aria-label="compactShell ? 'Expand sidebar' : 'Collapse sidebar'"
        :title="compactShell ? 'Expand sidebar' : 'Collapse sidebar'"
        :aria-pressed="compactShell"
        @click="toggleCompact"
      >
        <svg v-if="!compactShell" viewBox="0 0 12 12" fill="none" width="12" height="12" aria-hidden="true">
          <path d="M7.5 3L4.5 6l3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <svg v-else viewBox="0 0 12 12" fill="none" width="12" height="12" aria-hidden="true">
          <path d="M4.5 3l3 3-3 3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
        </svg>
        <span v-if="!compactShell" class="sidebar__toggle-label">Collapse</span>
      </button>

      <!-- Avatar + hover menu. Opens on hover (desktop) or click
           (touch/keyboard); menu has name, email, role, and Sign out.
           Replaces the always-visible "name + email + button" strip so
           the sidebar stays tidy in compact mode. -->
      <div
        class="sidebar__user"
        @mouseenter="openAvatarMenu"
        @mouseleave="closeAvatarMenu"
      >
        <button
          ref="avatarEl"
          type="button"
          class="sidebar__user-avatar"
          :aria-label="`${auth.user?.firstName ?? ''} ${auth.user?.lastName ?? ''} account menu`"
          :aria-expanded="avatarMenuOpen"
          @click="toggleAvatarMenu"
          @focus="openAvatarMenu"
          @blur="closeAvatarMenu"
        >
          <img v-if="auth.user?.avatarUrl" :src="auth.user.avatarUrl" :alt="`${auth.user.firstName ?? ''} avatar`" />
          <span v-else>{{ initials }}</span>
        </button>
        <div
          v-if="avatarMenuOpen"
          class="sidebar__user-menu"
          :style="compactAvatarMenuStyle"
          role="menu"
          @mouseenter="openAvatarMenu"
          @mouseleave="closeAvatarMenu"
        >
          <div class="sidebar__user-menu-head">
            <div class="sidebar__user-menu-name">{{ auth.user?.firstName }} {{ auth.user?.lastName }}</div>
            <div v-if="auth.user?.email" class="sidebar__user-menu-email">{{ auth.user.email }}</div>
            <div v-if="auth.role" class="sidebar__user-menu-role">{{ auth.role }}<template v-if="club.current?.name"> · {{ club.current.name }}</template></div>
          </div>
          <button
            type="button"
            class="sidebar__user-menu-item"
            role="menuitem"
            @click="signOut"
          >
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M6.5 2.5H4A1.5 1.5 0 0 0 2.5 4v8A1.5 1.5 0 0 0 4 13.5h2.5M10 5l3 3-3 3M13 8H6.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
            </svg>
            <span>Sign out</span>
          </button>
        </div>
      </div>
    </aside>

    <!-- Compact-mode nav tooltip. Teleported to <body> so it escapes
         the sidebar's overflow: hidden. Shared single element — nav
         links swap its label + position via showCompactTip(). -->
    <Teleport to="body">
      <div
        v-if="compactTip.visible"
        class="compact-tip"
        :style="{ top: `${compactTip.top}px`, left: `${compactTip.left}px` }"
        role="tooltip"
      >{{ compactTip.label }}</div>
    </Teleport>

    <div class="main">
      <!-- Mobile top nav. Brand on the left; bell + hamburger on the
           right. Account info + sign-out live inside the drawer. -->
      <header class="mobile-top">
        <div class="mobile-top__brand">
          <span class="mobile-top__dot" aria-hidden="true"></span>
          <span class="mobile-top__wordmark">Torny</span>
          <span class="mobile-top__tag">{{ planBadge }}</span>
        </div>
        <div class="mobile-top__actions">
          <button
            class="mobile-top__bell"
            data-notif-anchor
            aria-label="Notifications"
            @click="toggleNotifs"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="18" height="18">
              <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
              <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
            </svg>
            <span v-if="unreadNotifications > 0" class="mobile-top__bell-dot" :aria-label="`${unreadNotifications} unread notifications`" />
          </button>
          <button
            class="hamburger hamburger--mobile"
            type="button"
            aria-label="Open navigation menu"
            :aria-expanded="drawerOpen"
            @click="toggleDrawer"
          >
            <svg viewBox="0 0 18 18" fill="none" width="18" height="18" aria-hidden="true">
              <path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <!-- Desktop / tablet topbar. Brand shows at ≤1023px; hamburger
           shows at ≤1023px as the last action so it mirrors mobile. -->
      <!-- The <header> keeps its white background spanning the full
           main-column width so it reads as anchored to the top. The
           inner .topbar__row caps + centres the brand / search /
           actions so they line up with the content column below on
           ultrawide screens. -->
      <header class="topbar">
        <div class="topbar__row">
        <div class="topbar__brand">
          <span class="topbar__brand-dot" aria-hidden="true"></span>
          <span class="topbar__brand-wordmark">Torny</span>
          <span class="topbar__brand-tag">{{ planBadge }}</span>
        </div>
        <div class="topbar__crumbs">
          <span class="topbar__crumb-muted">{{ club.current?.name ?? '' }}</span>
          <span class="topbar__crumb-divider">/</span>
          <span class="topbar__crumb-strong">{{ crumbTitle }}</span>
        </div>
        <div class="topbar__search">
          <svg class="topbar__search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">
            <circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" />
          </svg>
          <input class="topbar__search-input" placeholder="Search members, events, pages…" />
          <span class="topbar__search-kbd">⌘K</span>
        </div>
        <div class="topbar__actions">
          <button
            class="topbar__bell"
            data-notif-anchor
            aria-label="Notifications"
            @click="toggleNotifs"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="16" height="16">
              <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
              <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
            </svg>
            <span v-if="unreadNotifications > 0" class="topbar__bell-dot" :aria-label="`${unreadNotifications} unread notifications`" />
          </button>
          <button
            class="topbar__new"
            data-newmenu-anchor
            :aria-expanded="newMenuOpen"
            @click="toggleNewMenu"
          >
            + New
            <span class="topbar__new-kbd" aria-hidden="true">⌘N</span>
          </button>
          <button
            class="topbar__avatar"
            data-usermenu-anchor
            :aria-expanded="userMenuOpen"
            aria-label="Account menu"
            @click="toggleUserMenu"
          >
            <img v-if="auth.user?.avatarUrl" :src="auth.user.avatarUrl" :alt="`${auth.user.firstName ?? ''} avatar`" />
            <span v-else>{{ initials }}</span>
          </button>
          <button
            class="hamburger hamburger--topbar"
            type="button"
            aria-label="Open navigation menu"
            :aria-expanded="drawerOpen"
            @click="toggleDrawer"
          >
            <svg viewBox="0 0 18 18" fill="none" width="18" height="18" aria-hidden="true">
              <path d="M3 5h12M3 9h12M3 13h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
            </svg>
          </button>
        </div>
        </div>
      </header>

      <!-- Shared notifications dropdown — mounted at shell level so both
           the mobile bell and the desktop bell can open it. -->
      <NotificationsDropdown v-model:open="notifsOpen" />
      <!-- Quick-create menu anchored to the "+ New" button. -->
      <NewMenu v-model:open="newMenuOpen" />
      <!-- Account menu anchored to the avatar (desktop) or mobile top strip. -->
      <UserMenu v-model:open="userMenuOpen" />
      <!-- Global toast — any view can call useToast().success(...) etc. -->
      <CrmToast />
      <!-- Brief 123 §6.3 — blocking modal when any CRM write hits a
           suspended club. Mounted once here so every route inherits. -->
      <AccountSuspendedModal />
      <!-- Brief 126 §6.3 — same shape but for a platform-level user ban. -->
      <AccountBannedModal />

      <div class="page">
        <RouterView />
      </div>

      <!-- Mobile bottom tab nav -->
      <nav class="tabbar">
        <RouterLink v-for="tab in bottomTabs" :key="tab.to" :to="tab.to" class="tabbar__item" active-class="is-active">
          <div class="tabbar__icon">
            <svg v-if="tab.icon === 'home'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M3 12l9-9 9 9" /><path d="M5 10v10h14V10" /></svg>
            <svg v-else-if="tab.icon === 'members'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><circle cx="9" cy="8" r="4" /><path d="M17 11a3 3 0 1 0 0-6" /><path d="M3 21v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2" /></svg>
            <svg v-else-if="tab.icon === 'apps'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" /><path d="M14 2v6h6" /></svg>
            <svg v-else viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
            <span v-if="tab.count" class="tabbar__badge">{{ tab.count }}</span>
          </div>
          <span class="tabbar__label">{{ tab.label }}</span>
        </RouterLink>
        <button class="tabbar__item" :class="{ 'is-active': moreOpen }" @click="moreOpen = !moreOpen">
          <div class="tabbar__icon">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" width="20" height="20"><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></svg>
          </div>
          <span class="tabbar__label">More</span>
        </button>
      </nav>

      <!-- Mobile "More" sheet -->
      <div v-if="moreOpen" class="sheet" @click.self="moreOpen = false">
        <div class="sheet__inner">
          <div class="sheet__grabber" />
          <template v-for="group in mobileMoreGroups" :key="group.label">
            <div class="sheet__section-label">{{ group.label }}</div>
            <RouterLink v-for="item in group.items" :key="item.to" :to="item.to" class="sheet__link" @click="moreOpen = false">
              <span>{{ item.label }}</span>
              <span v-if="item.count !== undefined" class="sheet__link-count">{{ item.count }}</span>
            </RouterLink>
          </template>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* `--imp-banner-h` is set on :root by AdminImpersonationBanner while
   an impersonation session is active (brief 123 §6.1). Unset otherwise
   so the shell layout is untouched. */
.shell { display: flex; min-height: calc(100vh - var(--imp-banner-h, 0px)); }

/* -------- Sidebar (desktop only) -------- */
.sidebar { width: 240px; background: #fff; border-right: 1px solid var(--color-hairline); display: flex; flex-direction: column; position: sticky; top: var(--imp-banner-h, 0px); height: calc(100vh - var(--imp-banner-h, 0px)); z-index: 30; transition: width 160ms ease; }

/* ── Compact mode (desktop only) ───────────────────────────────
   Driven by useCrmShellCompact. User-driven via the toggle button in
   the brand row, or auto-forced by views that need the screen width
   (today: the Website editor's live-preview mode). Collapses to 64px
   — icons only, labels hidden, custom tooltip pops next to each icon
   on hover via the [data-tip] attribute.

   Scoped to ≥1024px because the mobile breakpoint turns the sidebar
   into an off-canvas drawer: a user who tapped the hamburger wants
   the nav *with* labels, not a 64px icon strip. Keeping compact
   desktop-only means the mobile drawer always opens at the full
   296px drawer width with labels visible, regardless of the stored
   compact preference. */
@media (min-width: 1024px) {
  .sidebar.is-compact { width: 64px; overflow-x: hidden; overflow-y: auto; }
  .sidebar.is-compact .sidebar__wordmark,
  .sidebar.is-compact .sidebar__tag,
  .sidebar.is-compact .sidebar__section-label,
  .sidebar.is-compact .sidebar__link-label,
  .sidebar.is-compact .sidebar__link-count,
  .sidebar.is-compact .sidebar__club-info,
  .sidebar.is-compact .sidebar__club-chev { display: none; }
  /* Compact brand row: keep the blue dot visible (shrinks to 6px to fit
     inside the 64px column), reveal the single T letter. The old
     .sidebar__brand-inner wrapper becomes dot-only in compact. */
  .sidebar.is-compact .sidebar__brand-inner { gap: 6px; }
  .sidebar.is-compact .sidebar__dot { width: 6px; height: 6px; }
  .sidebar.is-compact .sidebar__brand-letter { display: inline-flex; }
  /* Compact brand cell — fixed 64px square (same as the sidebar width)
     so it reads as a single logo tile that lines up with the topbar
     below. Bottom border matches .topbar's own border for the clean
     intersection where sidebar meets topbar. */
  .sidebar.is-compact .sidebar__brand {
    height: 64px;
    padding: 0;
    justify-content: center;
    align-items: center;
    border-bottom: 1px solid var(--color-hairline);
    flex-direction: row;
    gap: 0;
  }
  .sidebar.is-compact .sidebar__brand-inner {
    justify-content: center;
    align-items: center;
    gap: 6px;
  }
  /* Compact: shrink the toggle to just the chevron, centered. Sits in
     its footer row above the avatar. */
  .sidebar.is-compact .sidebar__toggle {
    margin: 0 12px;
    padding: 10px 0;
    justify-content: center;
  }
  /* Club chooser in compact mode — just the club logo chip, centered.
     The label + name + chevron collapse (hidden above). The menu that
     pops when clicked is repositioned to the right of the sidebar so it
     doesn't try to squeeze into 64px. */
  .sidebar.is-compact .sidebar__club-wrap {
    padding: 8px 0;
    display: flex;
    justify-content: center;
    margin: 0;
  }
  .sidebar.is-compact .sidebar__club {
    width: 44px;
    margin: 0;
    padding: 4px;
    justify-content: center;
    border: 1px solid transparent;
    background: transparent;
  }
  .sidebar.is-compact .sidebar__club:hover,
  .sidebar.is-compact .sidebar__club--open {
    background: var(--color-surface);
    border-color: var(--color-hairline);
  }
  .sidebar.is-compact .club-menu {
    left: calc(100% + 10px);
    right: auto;
    top: 0;
    width: 240px;
    box-shadow: 0 16px 36px -16px rgba(0, 0, 0, 0.22);
  }
  .sidebar.is-compact .sidebar__nav { padding: 8px 0; }
  .sidebar.is-compact .sidebar__link { padding: 10px 0; justify-content: center; gap: 0; }
  .sidebar.is-compact .sidebar__user { padding: 12px 0; justify-content: center; }
  .sidebar.is-compact .sidebar__user-avatar { margin: 0; }
}

/* Brand letter for compact mode — plain uppercase T next to the blue
   dot. Hidden by default; the compact-mode rules above turn it on.
   No background or ring — reads as part of the brand wordmark, just
   shortened to one letter. */
.sidebar__brand-letter {
  display: none;
  align-items: center;
  justify-content: center;
  font-family: var(--font-display);
  font-weight: 700;
  font-size: 18px;
  line-height: 1;
  letter-spacing: -0.02em;
  color: var(--color-ink);
}

/* Collapse toggle — footer-aligned row above the avatar. In expanded
   mode shows "◂ Collapse" label; in compact mode just the chevron.
   Hidden in the mobile drawer (the × close button handles that mode). */
.sidebar__toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0 16px;
  padding: 10px 12px;
  background: transparent;
  border: 0;
  border-radius: 8px;
  color: var(--color-fog);
  cursor: pointer;
  font-family: var(--font-body);
  font-size: 12px;
  font-weight: 600;
  transition: background-color 120ms ease, color 120ms ease;
}
.sidebar__toggle:hover { background: var(--color-surface); color: var(--color-ink); }
.sidebar__toggle-label { line-height: 1; }
@media (max-width: 1023px) {
  .sidebar__toggle { display: none; }
}

/* Tooltip for compact-mode nav labels is handled via the native
   `title` attribute. A previous version used a styled ::after pseudo-
   element that escaped the sidebar's right edge, but it either got
   clipped (when overflow was hidden) or forced a horizontal scroll
   (when overflow was visible). The 64px column has no room for inline
   labels, so native tooltips are the simplest reliable solution. If
   we want styled tooltips later, Teleport to body + absolute
   positioning would be the right pattern. */

/* ── Avatar + hover menu ────────────────────────────────────────── */
.sidebar__user { position: relative; }
.sidebar__user-avatar {
  cursor: pointer;
  border: 0;
  padding: 0;
  background: transparent;
}
.sidebar__user-menu {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 12px;
  min-width: 220px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 10px;
  box-shadow: 0 16px 36px -16px rgba(0, 0, 0, 0.22);
  padding: 4px;
  z-index: 50;
}
.sidebar.is-compact .sidebar__user-menu { left: calc(100% + 10px); bottom: 0; }
.sidebar__user-menu-head {
  padding: 10px 12px 12px;
  border-bottom: 1px solid var(--color-hairline);
  margin-bottom: 4px;
}
.sidebar__user-menu-name {
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 600;
  color: var(--color-ink);
}
.sidebar__user-menu-email {
  font-family: var(--font-body);
  font-size: 11px;
  color: var(--color-fog);
  margin-top: 2px;
}
.sidebar__user-menu-role {
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-fog);
  margin-top: 6px;
}
.sidebar__user-menu-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 8px 12px;
  background: transparent;
  border: 0;
  border-radius: 6px;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  cursor: pointer;
  text-align: left;
}
.sidebar__user-menu-item:hover { background: var(--color-surface); }
.sidebar__brand-inner { display: inline-flex; align-items: baseline; gap: 8px; }
.sidebar__close { display: none; width: 32px; height: 32px; border-radius: 999px; border: 0; background: var(--color-surface); color: var(--color-ink); cursor: pointer; align-items: center; justify-content: center; padding: 0; }
.sidebar__close:hover { background: var(--color-hairline); }
.sidebar__club-chev { color: var(--color-fog); flex-shrink: 0; }

.sidebar__link { text-decoration: none; }
.sidebar__link-icon { width: 20px; height: 20px; display: inline-flex; align-items: center; justify-content: center; color: var(--color-graphite); flex-shrink: 0; }
.sidebar__link.is-active .sidebar__link-icon { color: #fff; }

.sidebar__link-count { padding: 2px 8px; border-radius: 999px; font-family: var(--font-mono); font-size: 10px; font-weight: 600; letter-spacing: 0.02em; flex-shrink: 0; }
.sidebar__link-count--neutral { background: var(--color-surface); color: var(--color-graphite); }
.sidebar__link-count--accent { background: var(--color-accent-soft); color: var(--color-accent); font-weight: 700; }
.sidebar__link.is-active .sidebar__link-count--neutral { background: rgba(255, 255, 255, 0.14); color: rgba(255, 255, 255, 0.82); }
.sidebar__link.is-active .sidebar__link-count--accent { background: rgba(255, 255, 255, 0.16); color: #fff; }

/* -------- Hamburger + drawer backdrop -------- */
.hamburger { width: 36px; height: 36px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 10px; color: var(--color-ink); cursor: pointer; display: flex; align-items: center; justify-content: center; padding: 0; }
.hamburger:hover { background: var(--color-surface); }
.hamburger:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }
.hamburger--topbar { display: none; margin-right: 4px; }

.drawer-backdrop { position: fixed; inset: 0; background: rgba(10, 10, 11, 0.4); z-index: 25; animation: drawer-fade 0.15s ease-out; }
@keyframes drawer-fade {
  from { opacity: 0; }
  to   { opacity: 1; }
}
.sidebar__brand { padding: 18px 20px 14px; display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sidebar__dot { width: 10px; height: 10px; border-radius: 999px; background: var(--color-accent); }
.sidebar__wordmark { font-family: var(--font-display); font-size: 18px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); }
.sidebar__tag { font-family: var(--font-body); font-size: 11px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; margin-left: 4px; }

.sidebar__club-wrap { position: relative; }
.sidebar__club { margin: 4px 16px 8px; padding: 12px 14px; display: flex; align-items: center; gap: 12px; border: 1px solid var(--color-hairline); border-radius: 16px; background: var(--color-surface); cursor: pointer; text-align: left; color: var(--color-ink); font: inherit; width: calc(100% - 32px); }
.sidebar__club:hover { border-color: var(--color-mute); }
.sidebar__club--open { border-color: var(--color-ink); }
.sidebar__club--open .sidebar__club-chev { transform: rotate(90deg); }
.sidebar__club-chev { transition: transform 0.15s ease; }
.sidebar__club-badge { width: 36px; height: 36px; border-radius: 10px; background: var(--color-accent); color: #fff; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-display); font-size: 12px; font-weight: 700; flex-shrink: 0; overflow: hidden; }
.sidebar__club-badge--logo { background: #fff; border: 1px solid var(--color-hairline); }
.sidebar__club-logo { width: 100%; height: 100%; object-fit: contain; padding: 4px; box-sizing: border-box; }
.sidebar__club-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.sidebar__club-label { font-family: var(--font-body); font-size: 9px; font-weight: 600; letter-spacing: 0.14em; color: var(--color-fog); text-transform: uppercase; }
.sidebar__club-name { font-family: var(--font-display); font-size: 15px; font-weight: 600; color: var(--color-ink); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; letter-spacing: -0.01em; }

/* Club switcher popover */
.club-menu {
  position: absolute;
  z-index: 20;
  left: 16px;
  right: 16px;
  top: calc(100% + 4px);
  padding: 8px;
  background: #fff;
  border: 1px solid var(--color-hairline);
  border-radius: 12px;
  box-shadow: 0 12px 32px -12px rgba(15, 23, 42, 0.18);
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.club-menu__label {
  padding: 6px 10px 4px;
  font-family: var(--font-body);
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.14em;
  text-transform: uppercase;
  color: var(--color-fog);
}
.club-menu__list { display: flex; flex-direction: column; gap: 2px; }
.club-menu__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  font-family: var(--font-body);
  font-size: 13px;
  color: var(--color-ink);
  cursor: pointer;
  text-align: left;
}
.club-menu__item:hover { background: var(--color-surface); }
.club-menu__item.is-active { background: var(--color-surface); font-weight: 600; }
.club-menu__item-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.club-menu__check { color: var(--color-accent); flex-shrink: 0; }
.club-menu__empty { padding: 8px 10px; font-family: var(--font-body); font-size: 12px; color: var(--color-fog); }
.club-menu__divider { height: 1px; background: var(--color-hairline); margin: 4px 0; }
.club-menu__action {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  font-family: var(--font-body);
  font-size: 13px;
  font-weight: 500;
  color: var(--color-ink);
  text-decoration: none;
}
.club-menu__action:hover { background: var(--color-surface); }
.club-menu__action svg { color: var(--color-fog); }

.sidebar__nav { flex: 1; overflow-y: auto; padding-bottom: 12px; }
.sidebar__section-label { padding: 12px 20px 6px; font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-mute); text-transform: uppercase; }
.sidebar__link { margin: 0 8px 1px; padding: 9px 12px; display: flex; align-items: center; gap: 10px; border-radius: 8px; font-family: var(--font-body); font-size: 13px; color: var(--color-ink); text-decoration: none; }
.sidebar__link.is-active { background: var(--color-ink); color: #fff; font-weight: 600; }
.sidebar__link-label { flex: 1; }
.sidebar__link-count { font-family: var(--font-mono); font-size: 10px; color: var(--color-fog); }
.sidebar__link.is-active .sidebar__link-count { color: rgba(255,255,255,0.7); }

.sidebar__user { padding: 12px; border-top: 1px solid var(--color-hairline); display: flex; align-items: center; gap: 10px; }
.sidebar__user-avatar { width: 32px; height: 32px; border-radius: 999px; background: var(--color-graphite); color: #fff; display: flex; align-items: center; justify-content: center; font-family: var(--font-body); font-size: 11px; font-weight: 700; overflow: hidden; flex-shrink: 0; }
.sidebar__user-avatar img { width: 100%; height: 100%; object-fit: cover; }

.main { flex: 1; display: flex; flex-direction: column; min-width: 0; }

/* -------- Desktop topbar -------- */
/* Topbar — full-width white sticky bar. The inner .topbar__row caps at
 * the same max-width as the view container below so brand / search /
 * actions align with the content column on ultrawide screens.
 *
 * `--crm-content-max` is the single source of truth. Compact-shell CSS
 * bumps it; ultrawide rules below cap the maximum. Everything downstream
 * (topbar, view containers) just reads the variable. */
:root { --crm-content-max: 1280px; }
.topbar { display: flex; justify-content: center; padding: 14px 32px; border-bottom: 1px solid var(--color-hairline); background: #fff; position: sticky; top: var(--imp-banner-h, 0px); z-index: 5; }
.topbar__row { display: flex; align-items: center; gap: 24px; width: 100%; max-width: var(--crm-content-max); }
.topbar__brand { display: none; align-items: baseline; gap: 8px; flex-shrink: 0; }
.topbar__brand-dot { width: 10px; height: 10px; border-radius: 999px; background: var(--color-accent); align-self: center; }
.topbar__brand-wordmark { font-family: var(--font-display); font-size: 18px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); line-height: 100%; }
.topbar__brand-tag { font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.topbar__crumbs { font-family: var(--font-body); font-size: 11px; display: flex; gap: 8px; align-items: center; letter-spacing: 0.14em; text-transform: uppercase; flex-shrink: 0; }
.topbar__crumb-muted { color: var(--color-fog); }
.topbar__crumb-divider { color: var(--color-hairline); }
.topbar__crumb-strong { color: var(--color-ink); font-weight: 600; }
.topbar__search { flex: 1; max-width: 520px; position: relative; display: flex; align-items: center; }
.topbar__search-icon { position: absolute; left: 14px; color: var(--color-fog); pointer-events: none; }
.topbar__search-input { width: 100%; padding: 9px 44px 9px 40px; border: 1px solid var(--color-hairline); border-radius: 10px; font-family: var(--font-body); font-size: 13px; background: var(--color-surface); color: var(--color-ink); }
.topbar__search-input:focus { outline: none; border-color: var(--color-accent); background: #fff; box-shadow: 0 0 0 3px var(--color-accent-soft); }
.topbar__search-kbd { position: absolute; right: 12px; font-family: var(--font-mono); font-size: 10px; color: var(--color-fog); padding: 2px 6px; border: 1px solid var(--color-hairline); border-radius: 4px; background: #fff; }
.topbar__actions { display: flex; align-items: center; gap: 10px; flex-shrink: 0; margin-left: auto; }
.topbar__bell { position: relative; width: 34px; height: 34px; background: transparent; border: 1px solid var(--color-hairline); border-radius: 10px; color: var(--color-ink); cursor: pointer; display: flex; align-items: center; justify-content: center; }
.topbar__bell-dot { position: absolute; top: 6px; right: 6px; width: 7px; height: 7px; border-radius: 999px; background: var(--color-danger); border: 2px solid #fff; }
.topbar__new { display: inline-flex; align-items: center; gap: 8px; padding: 8px 10px 8px 14px; background: var(--color-ink); color: #fff; border: none; border-radius: 999px; font-family: var(--font-body); font-size: 13px; font-weight: 600; cursor: pointer; transition: background-color 0.15s ease; }
.topbar__new:hover { background: var(--color-graphite); }
.topbar__new-kbd { font-family: var(--font-mono); font-size: 10px; padding: 2px 6px; border-radius: 5px; background: rgba(255, 255, 255, 0.14); color: rgba(255, 255, 255, 0.7); letter-spacing: 0.02em; }
.topbar__avatar { width: 34px; height: 34px; border-radius: 999px; background: var(--color-ink); color: #fff; border: 0; padding: 0; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-family: var(--font-body); font-size: 12px; font-weight: 700; transition: background-color 0.15s ease; overflow: hidden; }
.topbar__avatar img { width: 100%; height: 100%; object-fit: cover; }
.topbar__avatar:hover { background: var(--color-graphite); }
.topbar__avatar:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px; }

/* -------- Mobile top nav -------- */
.mobile-top { display: none; padding: 10px 16px; background: #fff; border-bottom: 1px solid var(--color-hairline); align-items: center; justify-content: space-between; gap: 10px; position: sticky; top: var(--imp-banner-h, 0px); z-index: 5; }
.mobile-top__brand { display: inline-flex; align-items: baseline; gap: 8px; }
.mobile-top__dot { width: 10px; height: 10px; border-radius: 999px; background: var(--color-accent); align-self: center; }
.mobile-top__wordmark { font-family: var(--font-display); font-size: 18px; font-weight: 700; letter-spacing: -0.02em; color: var(--color-ink); line-height: 100%; }
.mobile-top__tag { font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-fog); text-transform: uppercase; }
.mobile-top__actions { display: flex; align-items: center; gap: 8px; }
.hamburger--mobile { width: 40px; height: 40px; border-radius: 12px; }
.mobile-top__bell { position: relative; width: 40px; height: 40px; background: #fff; border: 1px solid var(--color-hairline); border-radius: 12px; color: var(--color-ink); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0; padding: 0; }
.mobile-top__bell:hover { background: var(--color-surface); }
.mobile-top__bell-dot { position: absolute; top: 6px; right: 6px; width: 8px; height: 8px; border-radius: 999px; background: var(--color-danger); border: 2px solid #fff; }
.mobile-top__avatar { width: 40px; height: 40px; border-radius: 999px; background: var(--color-graphite); color: #fff; border: 0; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-family: var(--font-body); font-size: 12px; font-weight: 700; cursor: pointer; flex-shrink: 0; }
.mobile-top__avatar:hover { background: var(--color-ink); }

/* -------- Page area -------- */
.page { flex: 1; padding: 32px 40px 32px 24px; background: var(--color-surface); }

/* -------- Bottom tabbar -------- */
.tabbar { display: none; position: sticky; bottom: 0; background: #fff; border-top: 1px solid var(--color-hairline); padding: 8px 4px calc(8px + env(safe-area-inset-bottom, 0)); z-index: 5; justify-content: space-around; }
.tabbar__item { display: flex; flex-direction: column; align-items: center; gap: 3px; padding: 6px 10px; text-decoration: none; color: var(--color-fog); background: transparent; border: none; cursor: pointer; flex: 1; }
.tabbar__item.is-active { color: var(--color-ink); }
.tabbar__icon { position: relative; display: flex; align-items: center; justify-content: center; height: 22px; }
.tabbar__label { font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.06em; text-transform: uppercase; }
.tabbar__badge { position: absolute; top: -4px; right: -8px; min-width: 15px; height: 15px; padding: 0 4px; border-radius: 999px; background: var(--color-accent); color: #fff; font-family: var(--font-body); font-size: 9px; font-weight: 700; display: flex; align-items: center; justify-content: center; border: 2px solid #fff; }

/* -------- Sheet (mobile More menu) -------- */
.sheet { position: fixed; inset: 0; background: rgba(10, 10, 11, 0.4); z-index: 20; display: flex; align-items: flex-end; }
.sheet__inner { width: 100%; background: #fff; border-radius: 20px 20px 0 0; padding: 12px 20px 32px; max-height: 70vh; overflow-y: auto; }
.sheet__grabber { width: 40px; height: 4px; background: var(--color-hairline); border-radius: 999px; margin: 0 auto 12px; }
.sheet__section-label { padding: 12px 0 6px; font-family: var(--font-body); font-size: 10px; font-weight: 600; letter-spacing: 0.16em; color: var(--color-mute); text-transform: uppercase; }
.sheet__link { display: flex; align-items: center; justify-content: space-between; padding: 12px 4px; border-bottom: 1px solid var(--color-hairline); font-family: var(--font-body); font-size: 15px; color: var(--color-ink); text-decoration: none; }
.sheet__link-count { font-family: var(--font-mono); font-size: 12px; color: var(--color-fog); }

/* -------- Responsive breakpoints -------- */

/* Tablet + mobile: sidebar becomes an off-canvas drawer opened by the
   hamburger button in the top bar. */
@media (max-width: 1023px) {
  .sidebar {
    position: fixed;
    left: 0;
    top: 0;
    width: 296px;
    height: 100dvh;
    border-right: 0;
    border-top-right-radius: 24px;
    border-bottom-right-radius: 24px;
    transform: translateX(-100%);
    transition: transform 0.22s cubic-bezier(0.32, 0.72, 0, 1);
    box-shadow: 12px 0 40px rgba(10, 10, 11, 0.24);
    /* `display: none` would kill the transition — keep it in flow but
       slide it out. Content inside is still keyboard-reachable when
       open; when closed the transform hides it visually and we could
       set `visibility: hidden` on close, but the transform alone stops
       tab focus from landing on it in every browser we support. */
  }
  .sidebar.is-open {
    transform: translateX(0);
  }
  .sidebar__close { display: inline-flex; }

  .topbar__crumbs { display: none; }
  .topbar__avatar { display: none; }
  .topbar__brand { display: inline-flex; }
  .hamburger--topbar { display: inline-flex; }
}

/* Mobile-only: switch to the compact top strip + bottom tabbar. */
@media (max-width: 767px) {
  .topbar { display: none; }
  .mobile-top { display: flex; }
  .tabbar { display: flex; }
  .page { padding: 20px 16px 24px; background: var(--color-surface); }
}

/* Desktop: sidebar is in-flow so backdrop / drawer state doesn't apply. */
@media (min-width: 1024px) {
  .drawer-backdrop { display: none; }
}
</style>

<!-- Global styles for teleported elements that can't reach the scoped
     block above. Keep this surface tiny. -->
<style>
.compact-tip {
  position: fixed;
  transform: translateY(-50%);
  padding: 6px 10px;
  background: var(--color-ink, #0a0a0b);
  color: #fff;
  font-family: var(--font-body, system-ui, sans-serif);
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;
  border-radius: 6px;
  box-shadow: 0 6px 14px -4px rgba(0, 0, 0, 0.24);
  pointer-events: none;
  z-index: 60;
  animation: compact-tip-in 80ms ease-out;
}
@keyframes compact-tip-in {
  from { opacity: 0; transform: translateY(-50%) translateX(-4px); }
  to   { opacity: 1; transform: translateY(-50%) translateX(0); }
}
</style>
