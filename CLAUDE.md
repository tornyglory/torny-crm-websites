# Torny — Claude Code project instructions

This file is loaded automatically at the start of every Claude Code session in this repo. It encodes the project's conventions, the feedback loop, and the gotchas that burn time.

---

## What this repo is

A pnpm + turborepo monorepo:

- `apps/crm` — Vue 3 + Vite CRM for club admins. **Dev server: port 5174.** The surface area most of the work lands on.
- `apps/club-sites` — Nuxt public club websites, rendered from the content-blocks package.
- `apps/torny-web` — marketing site.
- `packages/api-client` — typed resource layer wrapping the CRM API + bulk-email endpoints. Every FE call goes through here, not raw `fetch`.
- `packages/content-blocks` — Vue component library shared between the CRM editor and the club sites renderer.
- `packages/design-tokens` — CSS variables for brand (`--color-ink`, `--color-accent`, `--font-body`, radii, etc).

`docs/backend-briefs/` holds every brief written for the backend team. New briefs follow the numbered format (see brief 65 for a recent template).

---

## Emergencies / rollback

If prod is broken (Sentry spike, user report of "can't sign in," blank page after a deploy):

- **CRM:** run `./bin/rollback-crm.sh` from the repo root. Dry-runs by default; shows which commit(s) would be reverted. Requires `--yes` to actually revert and push. Agent protocol = always dry-run first and wait for human confirmation before `--yes`.
- **Full runbook** with signal → decide → execute → coordinate → verify per deploy surface (CRM Azure SWA, club-sites Cloudflare, torny-web Cloudflare), plus a revert-vs-hotfix decision table: `docs/runbook/rollback.md`.

Direct `git revert` + push works too (admin bypass of branch protection is on), but the script catches common foot-guns (dirty tree, wrong branch, out-of-sync local main) that would otherwise push a wrong revert.

---

## The feedback loop (default to this every time)

**After any CRM UI change:**

1. `pnpm --filter @torny/crm typecheck` — catches type regressions. Fast.
2. `pnpm --filter @torny/crm test` — vitest unit suite.
3. `pnpm --filter @torny/crm test:e2e` — Playwright smoke tests. Boots the dev server automatically.

If any step fails, **fix and re-run** before reporting back. Don't claim a task is done on a red suite. If a test fails for a reason unrelated to the change, say so explicitly and offer a plan rather than silently editing the test to pass.

**For visual / interactive debugging** when a test is failing or the behaviour is hard to reason about from code alone, use the Playwright MCP (`mcp__playwright__*` tools): navigate the running dev server, read the console, take screenshots, inspect the DOM live. Prefer this over guessing from logs.

**Console-error policy.** The smoke tests fail on any un-whitelisted `console.error` or page error. This caught the OPEN RATE hero regression (ink-on-ink text) by refusing to pass "silently renders but broken" UI. Keep it strict. If a legitimate warning starts firing in dev (e.g. Vite HMR noise), filter it in `apps/crm/e2e/smoke.spec.ts:isAllowedConsoleMessage` with a comment explaining why — never by relaxing the equality check.

---

## Running things

```sh
# Dev
pnpm dev:crm                           # Vite on :5174 (CRM)
pnpm dev:sites                         # Nuxt (club sites)

# Checks
pnpm --filter @torny/crm typecheck     # vue-tsc --noEmit
pnpm --filter @torny/crm test          # vitest
pnpm --filter @torny/crm test:e2e      # Playwright, headless
pnpm --filter @torny/crm test:e2e:ui   # Playwright, interactive UI
pnpm lint                              # turbo lint

# Build
pnpm build                             # turbo build (all apps)
```

The Playwright `webServer` config reuses an existing dev server when it finds one on 5174, so you can leave `pnpm dev:crm` running in another terminal and the E2E suite still works.

---

## Project conventions worth knowing

### UI

- **Native `<select>` is banned in CRM views.** Use `apps/crm/src/components/TornySelect.vue` (single) or `TornyMultiSelect.vue` (multi-value). The browser-painted dropdown doesn't honour the design system and can't be styled. Both components already handle right-edge overflow (flip the menu leftwards when it would spill past the viewport).
- **Views don't set their own outer padding.** The `CrmShell` layout owns the shell's padding. Setting `padding: 32px 32px 48px` on `.comms` or similar stacks on top of the shell's padding and looks visibly off compared to sibling pages. Views should only set `max-width` and internal `gap`.
- **Max width convention:** 1280px for most content views (Members, Applications, Communications, Templates). Dashboard is 1200px. Don't invent new widths without a reason.
- **Pills, not rounded rectangles.** Primary action buttons use `border-radius: 999px`. If a button in the top-bar or action row looks like a rounded square, assume it's a regression and fix it.
- **Hero cards on dark backgrounds.** When adding a dark-surfaced tile, remember `.stat__value` et al default to `color: var(--color-ink)`. Hero overrides MUST set `color: #fff` or inherit explicitly. This bit us on the OPEN RATE card.

### Content blocks — the theme contract

Every block in `packages/content-blocks/src/blocks/` must honour the shared theme system so admins can pick a Site Style, Theme preset, Type personality, Section density, Card direction, and tone and see those settings reflected everywhere. A block that doesn't speak the contract looks "frozen" against the rest of the site when a setting changes.

The canonical list of what a block must wire — Props shape, template hooks, role-token CSS, mobile breakpoints, BlockRenderer registration, CRM seed config, backend brief triggers — lives in `.claude/agents/block-builder.md`. **Use the `block-builder` agent any time you're creating a new block or asking why an existing block doesn't respond to a theme setting.** It knows the full checklist and the scaffold.

Quick pointers for when the agent isn't in play:

- **Three standard pickers every block ships to admins** (defined on the Props type AND wired as a `<select>` in the block's inspector panel in `WebsiteEditorView.vue`):
  1. `tone?: 'light' | 'dark'` — flips to a dark panel.
  2. `background?: 'ground' | 'surface'` — which light-mode surface token the block paints on.
  3. `headingSize?: SectionHeadingSize` (or `HeroHeadingSize`) — picks `sm/md/lg/xl` from the shared scale.

  Every content prop also needs a control. A prop with no editor control is dead code — either wire it or delete it.

- **Tone** → `:data-block-tone="tone"` on the root. Token swap lives in `packages/content-blocks/src/styles/tone.css` — no per-block dark CSS needed for the baseline.
- **Background** → `.xx--bg-ground { background: var(--surface-page); }` + `.xx--bg-surface { background: var(--surface-raised); }` applied via computed class. Dark tone overrides via the token swap so these rules keep working.
- **Heading size** → non-hero blocks use `<h2 :data-sh="headingSize">` (don't set `font-size` in scoped CSS — the shared `section-heading-size.css` wins with `!important`). Hero-pattern blocks use the `--h` ladder + `calc(var(--h, Npx) * var(--type-scale-factor, 1))`.
- **Never use `tone` for anything other than light/dark.** If your block has a visual-treatment selector (CtaBanner's accent/ink/surface, VenueSpaces' tangerine/mint/violet), name it `background`, `variant`, or `cardTone`.
- **Colours** → role tokens only (`var(--text-primary)`, `var(--surface-page)`, `var(--accent)`, etc.). Hardcoded hex is fine for feature colours (mint/violet/tangerine) but never for themeable surfaces.
- **Radii** → `var(--radius-xs/sm/md/lg/pill)` with the current value as fallback. Buttons use `var(--btn-radius)`.
- **Vertical rhythm** → full-bleed blocks' outer padding uses `var(--section-density, 72px)` so Compact / Standard / Airy biases the whole site.
- **Inputs** → focus ring = `border-color: var(--accent)` + `box-shadow: 0 0 0 3px color-mix(in oklab, var(--accent) 20%, transparent)`. Mirrors TornySelect.
- **Native `<select>` is banned** in blocks. Use `packages/content-blocks/src/components/TornySelect.vue`.
- **Data-hydrated blocks** → prefer `ctx.clubSubdomain` over `ctx.clubSlug` (brief 110).

### Data

- **Rate values from the API are 0..1 decimals, not 0..100.** Multiply by 100 at render. The `pct()` helper in `CommunicationsView.vue` is the reference pattern.
- **Season attribution** is server-authoritative. When presenting a "pick a season" affordance, default to the club's current season (null on the wire → server attaches to current). Explicit ids are for admins back-dating or accepting into a future season.
- **Payment status → UI dues label.** `paid` → "Paid"; `unpaid`/`partial` → "Due"; `overdue` → "Overdue"; `waived` → "Waived". Don't invent new buckets.

### Backend-first discipline

- Every FE change that assumes a new field, endpoint, or behaviour must have a matching brief in `docs/backend-briefs/`. Use the next free number. Briefs include: §1 the ask, §2+ the behaviour, verification checklist, non-goals. Mirror the shape of brief 65 for approve-with-season / welcome email.
- Don't invent error codes in the FE. If a case needs a new code, add it to the brief and the corresponding type in `packages/api-client`.

### Commit style

Sweep-style commits are fine when the surface is cohesive. Keep the subject line short (<80 chars); detail belongs in the body. Recent examples (see `git log`): `WIP sweep: logoInHeader toggle, approve-into-season, click/unsub tracking, TornySelect` or `CRM sweep: auth flow refresh, TornySelect propagation, SES delivery warning`.

---

## When something looks "silently broken"

Not every regression throws. If the user says "the number isn't showing" or "the modal pushed off-screen" and the code looks correct, check:

1. **Console errors** — run the Playwright smoke test, or open the running dev server with the Playwright MCP.
2. **Contrast / colour tokens** — dark surface + default ink text = invisible but structurally fine.
3. **Overflow / viewport spill** — dropdowns and popovers past the right edge of the viewport. `TornySelect` auto-flips; custom popovers often don't.
4. **Stacked padding** — a view adding padding on top of `CrmShell`'s.
5. **Backend contract drift** — a field renamed or newly nullable upstream. Rate-related fields are a repeat offender; prefer client-side derive (`numerator / delivered`) as a fallback.

If none of these fit, don't guess. Open the page with the Playwright MCP, inspect the live DOM, and screenshot.

### "Flashes on every page change" — verify SPA nav FIRST

If the user reports *anything* flashing/reloading/re-initialising on each page click (fonts, colours, scroll position, hydration warnings), the first thing to check is whether nav is actually SPA or secretly a full page load. One canary beats a day of theorising:

```js
// Before click
window.__spaCanary = true
// After click
window.__spaCanary  // if undefined, the page reloaded
```

Nuxt 3 does **not** auto-intercept plain `<a href="/path">` — only `<NuxtLink>` does client-side routing. Chrome and blocks in `@torny/content-blocks` render plain anchors because the package is shared with the CRM preview (where `NuxtLink` doesn't exist). The club-sites layout owns a global click interceptor (`layouts/default.vue`) that catches internal same-origin clicks and routes them via `router.push`. If you add a new link-emitting surface anywhere in the public sites, confirm the interceptor still catches it — opt out only with `data-no-spa` on the anchor.

Burned on this fixing a "font thin→bold on every page change" bug. Latching, body-node style tags, `display=optional`, `cssCodeSplit: false` — all helped on the margins, none would have been needed if I'd canary-tested SPA nav up front.

---

## Non-goals / anti-patterns

- Don't add E2E tests that require a seeded backend DB until we have a test-data strategy. The current suite is static-rendering smoke only. Full-flow tests (sign in → navigate → submit) need a plan first.
- Don't `--no-verify` on commits.
- Don't invent `?new=1` style query handshakes without wiring the target view's watcher. `NewMenu.vue` and the three target views (Members, Events, Website) are the reference pattern.
- Don't propagate `TornySelect` into dropdowns that are deliberately native for accessibility reasons (e.g. date pickers that currently use `<input type="date">`). When in doubt, ask.
