# Backend brief 164 — Discovery: self-serve clubs create + multi-sport readiness

**This is a discovery brief, not a spec.** I want to add a self-serve
"create a club" path to the CRM, surfaced when the existing claim-flow
directory search returns no match. Claim stays as-is — the seeded
club data + player links we already have in prod are too valuable to
walk away from. Before I write the FE + brief any schema changes, I
need to know what's already in place server-side so we're not
duplicating work or asking for changes the data model already
accommodates.

Please answer each numbered question below. Short answers are
great — I'll follow up with a proper spec brief once I know the
starting state.

Related briefs for context:
- `03` — the claim flow. **Staying put.** The questions below are
  about adding a parallel self-serve path, not replacing it.
- `88` — public signup wizard (`POST /public/signup`) that creates
  user + club + Stripe atomically on the marketing site. The pivot
  below is for the CRM's self-serve path once the user is already
  signed in, not the marketing one.
- `162` — platform leads table (`platform_leads.sport` defaults to
  `'lawn_bowls'`) — the lead model already assumes a sport field,
  which hints the clubs schema does too.

---

## 0. The flow I'm building toward

For context so your answers can be opinionated:

```
Signed-in user hits /claim
├─ Step 1 — search the directory (unchanged)
├─ Match found → "This is my club"
│                → existing claim flow (role + evidence → admin review)
└─ No match → "Can't find it? Create a new club"
                → sport picker + basics
                → POST /clubs (NEW endpoint, self-serve, no admin review)
                → straight into the existing onboarding wizard
```

Two parallel ownership-grant paths — reviewed (claims, for seeded
clubs) and self-serve (create, for genuinely new clubs). Separate
by design: if the club isn't in the directory, there's nobody to
dispute ownership.

---

## 1. Clubs — self-serve create endpoint

1.1 **Does an authenticated `POST /clubs` endpoint exist today?**
    If yes: owner-only? What's the request shape? Does it accept
    a `sport` field? Does it auto-attach the caller as owner?

1.2 If no endpoint exists: **is the `clubs_data` schema set up for
    direct inserts without going through `/public/signup`'s Stripe
    path?** I.e. nothing required beyond `name, slug, country, sport`
    + the user who owns it? Or is a Stripe subscription row a hard
    FK that would block creation until billing kicks in?

1.3 **Can a single user own more than one club?** The sidebar
    currently shows "Claim another club" which implies yes — I want
    to confirm the data model allows a user → N clubs relationship
    and `GET /me` already returns all of them.

1.4 **Slug uniqueness** — I know `clubOnboarding.checkSubdomain()`
    exists for pre-signup slug validation. Is the same check
    reusable server-side on a CRM-side create endpoint, or is it
    scoped to the public/signup path?

1.5 **Trial / billing on create.** When a user creates a club via
    this CRM path (not the marketing signup wizard), what should
    happen to Stripe? Start a trial automatically? Defer billing
    until they explicitly pick a plan? Would a club row with
    `stripe_subscription_id = NULL` break downstream features?

1.6 **Collision with claims.** If a user creates a club called
    "Thorndon Bowling Club" and a seeded "Thorndon Bowling Club"
    exists in the directory, the create flow would run (because the
    user chose to create after search) but the two rows now share a
    name. Is that OK, or does the backend reject on name collision?
    I'd suggest allow — the user explicitly picked create after
    seeing the search results — but flag it if your model doesn't
    accommodate.

---

## 2. Sport — current model

Sport selection only applies to the **create** branch. Claim
inherits the seed club's existing sport.

2.1 **Does `clubs_data` have a `sport` column?** What type
    (enum / FK to a sports table / varchar)? What values are
    accepted today? The FE already sees `sport: number` on
    directory rows and sends `sport=1` in directory search — what
    is that enum ID → sport label mapping?

2.2 **Is there a `sports` lookup table?** If yes: what's in it
    (id, code, label, …)? Is it seeded with the full set I
    assume we'll support — bowls, tennis, golf, cricket, pétanque,
    croquet — or just lawn bowls?

2.3 **Is sport required on a club, or nullable?** I'd prefer it
    required on new clubs, with existing rows left alone if they
    all represent lawn bowls today.

2.4 **Downstream rows — are any of these sport-scoped in the DB?**
    - events_data
    - tournaments_data
    - honour_board_categories
    - member position groups (board / committee / coach / captain / …)
    - venue_bookings (greens vs courts vs holes)

    If yes, how is the scoping done — FK to `sports.id` directly,
    JSON column, or inferred from the parent club's sport?

2.5 **Hardcoded assumptions** — any places where backend code
    assumes lawn bowls (scoring, format codes, position labels,
    seeded templates) that'd need unwinding before we can ship
    create-with-other-sports?

2.6 **Directory search by sport** — the current directory already
    takes a `sport` query param. For a multi-sport future, should
    the claim-flow search be sport-scoped (user picks sport first,
    then searches only that sport's seeded clubs) or
    sport-agnostic (search all sports, show the sport on each
    result row)? I lean sport-agnostic for discoverability but
    want your read.

---

## 3. Facilities (greens / rinks / courts / holes / …)

The current onboarding wizard's `Step1BasicsView` has lawn-bowls-
specific fields (`greens`, `rinks`, `green_surface`). I'm leaning
toward stripping those out of Step 1 and moving facility config to
a later "Settings → Facilities" card that renders sport-aware fields
after the club is created. That way the onboarding wizard stays one
flow across sports and only the facilities card fans out.

3.1 **Where do greens / rinks / green_surface live today?** On
    `clubs_data` as columns, or on a separate facilities table?

3.2 **Can we deprecate the bowls-specific columns on `clubs_data`
    in favour of a generic `facilities` table or JSON column**
    keyed by sport? Or is that a bigger migration than we want to
    do for v1? If the latter, I'll just hide those fields on the
    FE for non-bowls clubs and leave the columns alone.

3.3 **For venue bookings** — the slot capacity model (brief 85)
    assumes greens × rinks. How does that generalise when a club
    is tennis (courts) or golf (holes / tee times)? Happy to
    leave this for a later brief if venue-bookings is out of scope
    for v1 non-bowls support.

---

## 4. Multi-sport — the longer-term question

This isn't blocking the create-flow work but shapes the brief I'll
write next. What's the backend's stance on:

4.1 **Separate sport-specific tables vs a generic model?** E.g.
    a `bowls_results` vs `tennis_results` fork, or one
    `event_results` with a sport-aware payload (JSON)?

4.2 **Content blocks + honour board categories** — are these
    pre-seeded per sport (templates for bowls categories vs tennis
    categories), or will the admin set up their own? The current
    bowls honour board has "Men's Singles / Mixed Pairs / Open
    Triples / …" — these aren't universal.

4.3 **Plan feature-gating** — if a club is cricket, do they get a
    different feature set? Or does the plan (Starter / Pro) stay
    sport-neutral?

---

## 5. Non-questions

Things I'm NOT asking you to decide — I'll handle these FE-side
once your answers are in:

- Which CRM screens surface sport. I'll audit `apps/crm/src/` once
  we agree on the data model.
- UX flow for the "no match → create" branch (modal vs route
  transition vs progressive disclosure).
- Copy on the create screen.
- Whether the sidebar's "Claim another club" link gets renamed to
  "Add a club" to cover both paths.

---

## 6. Format of your reply

Numbered answers against §1-4 are perfect. If anything in there is
"honestly, we don't know — depends on how you want it", flag that
and I'll lead with a proposal. The goal is to converge on a
starting state within one round-trip so the next brief can be
spec-shaped.
