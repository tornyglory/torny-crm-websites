# Backend brief 162 — platform_leads table + `POST /public/leads`

The CRM isn't ready for live clubs yet, so the marketing site's live
signup flow (brief 88 → `POST /public/signup` → Stripe) is being gated
behind a "Register your interest" page. We need a place to catch those
leads so sales can follow up when the CRM is production-ready.

Related briefs:
- `88` — the live signup flow being paused.
- `95` — invite upgrades existing player row (reference for how
  leads later get converted to users, if that pattern repeats).

---

## 1. Scope

**One endpoint**, one table. No admin UI yet — I'll read the table
directly from psql or build a tiny ops view later. Primary consumer is
the marketing site (`torny.co/register-interest`), which POSTs the form
from an unauthenticated public visitor.

---

## 2. `platform_leads` table

```sql
CREATE TABLE platform_leads (
    id                  SERIAL PRIMARY KEY,
    club_name           VARCHAR(200) NOT NULL,
    contact_name        VARCHAR(200) NOT NULL,
    email               VARCHAR(255) NOT NULL,
    phone               VARCHAR(50),
    region              VARCHAR(100),          -- free-text for now: "Wellington", "Taranaki", etc.
    members_estimate    VARCHAR(20),           -- one of 'under_50' | '50_to_150' | '150_to_500' | '500_plus'
    sport               VARCHAR(50) DEFAULT 'lawn_bowls',
    notes               TEXT,                  -- 1000 char max
    source              VARCHAR(100),          -- query param carrier, e.g. 'marketing-home', 'register-redirect'
    ip_address          INET,                  -- for rate-limit audit trail
    user_agent          TEXT,
    status              VARCHAR(20) NOT NULL DEFAULT 'new', -- 'new' | 'contacted' | 'converted' | 'rejected'
    created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    contacted_at        TIMESTAMPTZ,
    converted_club_id   INTEGER REFERENCES clubs_data(id) ON DELETE SET NULL
);

CREATE INDEX idx_platform_leads_email ON platform_leads(email);
CREATE INDEX idx_platform_leads_status_created ON platform_leads(status, created_at DESC);
```

**Rationale:**
- `status` + `converted_club_id` give a clear funnel: new → contacted
  → converted. When a lead becomes a real club, link back so the sales
  thread survives.
- `ip_address` + `user_agent` are for abuse review — not for display.
  Never surface them in any API response.
- `members_estimate` is a bucket not a number, because leads don't
  know their real headcount and asking for one creates friction.

---

## 3. `POST /public/leads`

Unauthenticated. IP rate-limit: **1 request per 60 s per IP**, cold
cache. A second request within the window returns 429 with
`retry_after` in seconds (same pattern as brief 163's custom-hostname
rate-limit).

### 3.1 Request body

```jsonc
{
    "club_name":        "Kapiti Island Bowling Club",   // required, 2..200 chars
    "contact_name":     "Jane Example",                  // required, 2..200 chars
    "email":            "jane@kapitibowls.co.nz",        // required, valid email
    "phone":            "021 234 5678",                  // optional, free text, 50 chars max
    "region":           "Wellington",                    // optional, 100 chars max
    "members_estimate": "50_to_150",                     // optional, one of the enum values
    "sport":            "lawn_bowls",                    // optional, defaults 'lawn_bowls'
    "notes":            "Looking to switch from...",     // optional, 1000 chars max
    "source":           "marketing-home"                 // optional, 100 chars max, no validation
}
```

### 3.2 Response — success

```jsonc
{
    "status": "success",
    "data": { "id": 42 }
}
```

### 3.3 Response — validation error

```jsonc
{
    "status":  "error",
    "code":    "validation_failed",
    "message": "Please check the highlighted fields.",
    "fields":  { "email": "invalid_format", "club_name": "required" }
}
```

Field-level codes the FE already handles: `required`, `too_short`,
`too_long`, `invalid_format`, `invalid_enum`.

### 3.4 Response — rate limited

```jsonc
{
    "status":      "error",
    "code":        "rate_limited",
    "message":     "You've just sent this — give it a minute before trying again.",
    "retry_after": 42
}
```

### 3.5 Response — duplicate

If the same `email` already has a `new` or `contacted` row in the last
24 hours, return 200 but with `data.deduplicated: true`. Don't create
a second row:

```jsonc
{
    "status": "success",
    "data":   { "id": 42, "deduplicated": true }
}
```

Keeps the FE UX friendly (visitor doesn't get an error for clicking
Submit twice) while stopping obvious spam from flooding the table.

---

## 4. Side effects

On successful insert (not deduplicated), send ONE notification email
to a backend-configured address (env var: `LEADS_NOTIFY_EMAIL`,
fallback `felicity@seadigital.co.nz`). Subject:

```
New Torny lead — {club_name} ({region})
```

Body: plain-text dump of every column. No HTML template needed — this
is an internal sales notification, not a user-facing email.

---

## 5. Non-goals

- **No admin UI.** I'll query the table directly or build a tiny
  ops page later.
- **No confirmation email to the lead.** The FE already shows a
  "thanks, we'll be in touch" state. Adding a confirmation email
  invites the lead to reply before sales has a response ready.
- **No webhook broadcast.** Email is enough until volumes grow.
- **No conversion automation.** When a lead becomes a real club,
  sales manually sets `status='converted'` + `converted_club_id` in
  psql. If conversion volume picks up, build an admin endpoint then.

---

## 6. Verification checklist

- [ ] `POST /public/leads` with all fields returns 200 +
      `{ data: { id } }`.
- [ ] `POST /public/leads` with just required fields returns 200.
- [ ] Missing `club_name` returns 400 with `fields.club_name:
      "required"`.
- [ ] Invalid `email` returns 400 with `fields.email:
      "invalid_format"`.
- [ ] Two POSTs from the same IP within 60 s → second returns 429
      with `retry_after`.
- [ ] Two POSTs with the same `email` → second returns 200 with
      `data.deduplicated: true` and the table has only one row.
- [ ] Notification email arrives at `LEADS_NOTIFY_EMAIL` on first
      insert.
