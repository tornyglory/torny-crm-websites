# Backend brief 165 — Self-serve `POST /clubs` + multi-sport v1

Spec brief off the back of brief 164's discovery round-trip. Scope
is additive and deliberately small: a signed-in user who searches
the directory and finds no match should be able to create a new
club outright, picking from the five sports we're about to seed.
Claim flow is untouched.

Related briefs for context:
- `164` — the discovery round-trip this spec answers.
- `03` — claim flow. **Untouched.** Still the path for seeded clubs.
- `88` — `POST /public/signup`. This brief's `POST /clubs` is the
  post-auth equivalent — same INSERT at the bottom, no Stripe.
- `73` / `85` — venue slots / capacity. Still bowls-only for v1;
  non-bowls clubs don't get venue bookings yet (explicit non-goal
  below).

---

## 1. Changes at a glance

Four backend deltas. All small; none touch the claim flow or the
Stripe signup path.

| # | Change | Shape |
|---|---|---|
| 1 | Seed `sports` lookup with 5 missing rows | Migration |
| 2 | New `POST /clubs` endpoint | New Lambda + route on CrmStack (or VenueStack — your call based on resource budget) |
| 3 | Extend `GET /me` to emit every owned/admin club | Patch existing handler |
| 4 | Extend `GET /clubs` directory response with `sport_name` | Add JOIN + field |

---

## 2. Migration — seed the `sports` lookup

Right now the lookup has one row (`sport_id=1, Lawn Bowls`). Add:

```sql
INSERT INTO sports (sport_id, name, description) VALUES
  (2, 'Tennis',   'A racket sport played on a court with a net.'),
  (3, 'Golf',     'A club-and-ball sport played across a course of holes.'),
  (4, 'Cricket',  'A bat-and-ball sport played between two teams.'),
  (5, 'Pétanque', 'A boules-style precision sport.'),
  (6, 'Croquet',  'A lawn sport played with mallets and balls through hoops.');
```

**Stable IDs.** 2-6 are suggestions — if your AUTO_INCREMENT
picks different numbers that's fine, just tell me the final mapping
so the FE's sport picker uses the right values.

---

## 3. `POST /clubs`

Authenticated self-serve create. Called from the CRM's
"no match → create a new club" branch of the `/claim` search flow.

### 3.1 Auth

- JWT in `Authorization: Bearer <token>`. Existing authorizer.
- Any signed-in user. No role gate — the caller becomes `owner` on
  the new row.

### 3.2 Rate limit

- **1 request per 60 s per user id.** Lower than the leads
  endpoint's IP-based limit because this creates infrastructure,
  not a lead row.
- Second request within the window → `429` with `retry_after`
  seconds (same shape as brief 162 / 163).

### 3.3 Request body

```jsonc
{
    "name":       "Thorndon Bowling Club",      // required, 2..200 chars
    "slug":       "thorndon-bowling-club",      // required, 2..60 chars, kebab-case, DB-unique
    "country":    "NZ",                          // required, ISO 3166-1 alpha-2, NZ | AU
    "sport_id":   1,                             // required, must FK-resolve against sports
    "timezone":   "Pacific/Auckland",            // optional, IANA tz; default derived from country
    "org_type":   "sports_and_recreation"        // optional, one of brief 88's enum
}
```

Reminder from §1.6 of the discovery: name is NOT unique on
`clubs_data` (duplicates exist in seed data) and we don't want it
to be — this is specifically the "user saw seeded X in the directory
and still chose create" path.

### 3.4 Response — success (201)

```jsonc
{
    "status": "success",
    "data": {
        "club": {
            "id":                 1462,
            "name":               "Thorndon Bowling Club",
            "slug":               "thorndon-bowling-club",
            "subdomain":          "thorndon-bowling-club",
            "primary_host":       "thorndon-bowling-club.torny.pro",
            "country":            "NZ",
            "sport":              1,
            "sport_name":         "Lawn Bowls",
            "timezone":           "Pacific/Auckland",
            "org_type":           "sports_and_recreation",
            "plan":               "starter",
            "subscription_status":"none",
            "signup_source":      "self_serve",
            "owner_user_id":      1111,
            "created_at":         "2026-12-11T09:30:00Z"
        },
        "auth_token": "eyJhbGci…"
    }
}
```

**`auth_token`** — refreshed JWT with the new club added to the
`clubs[]` claim so the FE doesn't need a sign-in round-trip.
Shape identical to what `POST /public/signup` returns today.

**No Stripe row created.** `subscription_status='none'`, no
`stripe_customer_id`, no `stripe_subscription_id`. Admin opts into
billing later via Settings → Billing.

### 3.5 Response — validation error (400)

Same shape as brief 162 §3:

```jsonc
{
    "status":  "error",
    "code":    "validation_failed",
    "message": "Please check the highlighted fields.",
    "fields":  { "slug": "invalid_format", "sport_id": "sport_not_found" }
}
```

Field-level codes (reuse the brief 162 set plus two new ones):

| code | meaning | fields that emit it |
|---|---|---|
| `required` | key missing or empty after trim | all required fields |
| `too_short` | below min length | `name`, `slug` |
| `too_long` | above max length | `name`, `slug`, `timezone`, `org_type` |
| `invalid_format` | regex failed | `slug` (kebab-case), `country` (ISO), `timezone` (IANA) |
| `invalid_enum` | not one of the accepted values | `country`, `org_type` |
| `sport_not_found` | `sport_id` doesn't resolve against `sports` | `sport_id` |
| `slug_unavailable` | slug violates `uniq_clubs_slug` | `slug` |

`slug_unavailable` lands in the `fields` dict rather than as a
top-level code so the FE can paint the slug input red with no
special handling.

### 3.6 Response — rate limited (429)

```jsonc
{
    "status":      "error",
    "code":        "rate_limited",
    "message":     "Give it a minute before creating another club.",
    "retry_after": 42
}
```

### 3.7 Response — auth (401)

```jsonc
{ "status": "error", "code": "unauthorized", "message": "Sign in required." }
```

### 3.8 Response — server error (500)

```jsonc
{ "status": "error", "code": "internal", "message": "Internal server error" }
```

Retryable. FE will show a generic error and let the user retry
once.

### 3.9 Side effects

On successful insert, in one transaction:

1. INSERT `clubs_data` with the body fields + `owner_user_id =
   current_user_id`, `signup_source = 'self_serve'`, `plan =
   'starter'`, `subscription_status = 'none'`.
2. INSERT `club_members` with `(club_id, user_id, role='owner')`.
3. Mint a fresh JWT with the updated `clubs[]` claim.

No notification email, no Stripe, no analytics event.

---

## 4. `GET /me` — emit every owned/admin club

Please audit the current `get-me` handler. If it only returns the
club the current JWT session is scoped to, extend it to include
every club where the caller is `owner` OR appears in
`club_members` with an admin-grade role.

### 4.1 Expected shape

```jsonc
{
    "user": {
        "id":    1111,
        "name":  "Sarah Whittaker",
        "email": "sarah@thorndonbowls.co.nz",
        "clubs": [
            { "id": 456, "name": "Thorndon Bowling Club",   "slug": "thorndon-bowling-club",   "sport": 1, "sport_name": "Lawn Bowls", "role": "owner" },
            { "id": 789, "name": "Island Bay Tennis Club",  "slug": "island-bay-tennis-club",  "sport": 2, "sport_name": "Tennis",     "role": "admin" }
        ]
    }
}
```

Fields the FE actually consumes right now: `id`, `name`, `slug`,
`sport`, `sport_name`, `role`. Anything else on the club subset is
fine but not needed.

### 4.2 Why

- Sidebar club-switcher in the CRM needs to render every club the
  user has rights on.
- Post-`POST /clubs` the FE needs the new row immediately visible
  without a full sign-out cycle. The refreshed JWT carries it; the
  `GET /me` extension makes it durable across sessions.
- Scopes properly to "clubs I can sign into the CRM for" — no
  player-only memberships; those stay on a different endpoint.

---

## 5. `GET /clubs` directory — add `sport_name`

Directory search already accepts `?sport=<id>`. The response rows
currently emit `sport` (int) but not the human-readable name. Add
`sport_name` via a `LEFT JOIN sports ON clubs_data.sport =
sports.sport_id`:

```jsonc
{
    "clubs": [
        {
            "id":         42,
            "name":       "Thorndon Bowling Club",
            "sport":      1,
            "sport_name": "Lawn Bowls",
            "country":    "NZ",
            "region":     "Wellington",
            "founded":    1952,
            // …existing fields
        }
    ]
}
```

Saves the FE a client-side sport_id → label map. One-line handler
change.

---

## 6. Side effects summary

- **New rows**: one `clubs_data` + one `club_members` per
  successful `POST /clubs`.
- **No email sent to the new owner.** This is the self-serve
  equivalent of brief 88's signup; the admin already has the CRM
  open, no confirmation email needed.
- **No Stripe interaction.** Billing deferred to Settings → Billing.
- **No sport-aware template seeding.** Non-bowls clubs get an
  empty honour board + membership tier list; they fill those in
  themselves. (Explicit non-goal — see §7.)
- **No audit log.** If we add one later it's a separate brief.

---

## 7. Non-goals

Keeping this brief tight on purpose. **Not** included:

- **Facilities table migration.** `greens` / `rinks` /
  `green_surface` stay as flat columns on `clubs_data` for bowls
  clubs. Non-bowls clubs don't write to them. A future brief
  introduces `club_facilities` keyed by sport.
- **Sport-aware honour category / membership tier template
  seeding on create.** Deferred to a follow-up once we see what
  non-bowls clubs actually configure.
- **Venue booking support for non-bowls clubs.** Slots model
  (brief 85) stays bowls-only. Tennis/golf/etc. clubs get the CRM
  without venue-bookings until we spec a sport-aware slots model.
- **Changing an existing club's sport.** Sport is frozen at
  creation. If a bowls club genuinely rebrands as tennis, they
  create a new club and migrate members manually. The spec brief
  for a sport-switch flow is deliberately not written.
- **Multi-code clubs** (e.g. bowls + croquet on the same site).
  Needs a sport_id on child rows. Out of scope.
- **Changes to the claim flow.** Zero. The claim-flow lives on
  untouched — both endpoints, both FE views, admin review queue.
- **Retiring `DEFAULT_SPORT_ID = 1` in the four public-signup /
  player handlers.** They can stay bowls-hardcoded for now; a
  multi-sport sign-up flow is a separate brief.

---

## 8. Verification checklist

Against a real signed-in user:

- [ ] `POST /clubs` with all required fields returns 201 +
      `{ data: { club, auth_token } }`. The new club appears in the
      refreshed JWT's `clubs[]` claim.
- [ ] `club_members` has a new `(club_id, user_id, 'owner')` row.
- [ ] `clubs_data.signup_source = 'self_serve'`,
      `plan = 'starter'`, `subscription_status = 'none'`,
      `stripe_customer_id IS NULL`.
- [ ] Missing `name` → 400 with `fields.name: "required"`.
- [ ] Missing `sport_id` → 400 with `fields.sport_id: "required"`.
- [ ] `sport_id = 99` (non-existent) → 400 with
      `fields.sport_id: "sport_not_found"`.
- [ ] Non-kebab-case `slug` → 400 with
      `fields.slug: "invalid_format"`.
- [ ] Reused slug → 400 with `fields.slug: "slug_unavailable"`.
- [ ] Two `POST /clubs` from the same user within 60 s → second
      returns 429 with `retry_after`.
- [ ] `GET /clubs/{id}/onboarding` for the new row returns an
      empty onboarding payload (the user then flows into the
      existing wizard).
- [ ] Unauthenticated → 401 `unauthorized`.
- [ ] Owner of two clubs: `GET /me` returns both in `clubs[]`.
- [ ] `GET /clubs?name=thorndon` directory response includes
      `sport_name` on each row.

---

## 9. Open from your side

Three things flagged in your reply that we agreed to defer but may
need resolving before ship:

9.1 **Stable `sport_id` values.** If AUTO_INCREMENT doesn't land
    on 2-6 as suggested above, send me the final mapping so the
    FE picks pre-select the right ID.

9.2 **`GET /me` current shape.** If your audit finds `clubs[]`
    already enumerates every owned/admin club, §4 collapses to a
    no-op and we skip it. Just confirm.

9.3 **Lambda budget.** You mentioned CrmStack + VenueStack are
    both near the CFN 500-resource cap. If `POST /clubs` wants its
    own stack (like TornyLeadsStack did for brief 162), I'm fine
    with that — same env-var-the-URL pattern on the FE either way.
