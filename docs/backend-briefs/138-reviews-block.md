# Brief 138 — Club reviews: admin CRUD + public "leave a review" + aggregate on `/site`

**Status:** proposed.

**Feature:** persist member / visitor / tournament testimonials per club, with an aggregate star score the public Reviews content block reads on page load. Admins type reviews into the CRM today; a public "leave a review" form POSTs new submissions into a pending moderation queue. External sources (Google Business, Facebook) are out of scope for this brief — the shape is ready for them (`source` + `source_label`) but a separate brief wires the OAuth.

**Why now:** we shipped the Reviews content block in the content-blocks package (CRM Website editor → Reviews). It renders fine with inline-authored data today — admins paste reviews directly into the block's `reviews[]` prop and the block computes an aggregate from there. The problem that drove this brief: reviews collected outside the editor (via a public "leave a review" form, or a one-off member survey) have no home. Adding them to the block JSON means re-editing + publishing every page edit; worse, the aggregate score drifts from the actual review count whenever reviews move between blocks. The fix: lift reviews off the block JSON into their own table, expose them plus an aggregate on `/site`, and give the public FE a submit endpoint that lands in a moderation queue.

**Prereq:** none. VENUE_BASE stack (brief 132 is where new routes have been landing since CrmStack hit the CFN 500-resource cap).

**Related briefs:**
- Brief 132 — image library. Same stack, same "paginated list + admin delete" pattern.
- Brief 100 — analytics on `/site`. Same "write + revalidate + echo on /site" rhythm.
- Brief 137 — club coordinates. Same `/site` payload extension approach.

---

## 1. Scope

**In scope**

- `club_reviews` table + migration.
- Admin CRUD: list (paginated + filterable by status), create, update, delete.
- Public submit endpoint — spam-resistant, lands as `pending`.
- Aggregate (average + count) computed over `published` reviews, served on `/site`.
- `/site` payload extension — `reviews` block with up to N most-recent published reviews so the public FE can render without a second fetch.
- Revalidate the public site cache on any write that would change the public shape (new published review, status change in or out of published, edit of a published review, delete of a published review).

**Out of scope**

- External review sources (Google Business API, Facebook Graph, Trustpilot). The `source` column is a forward-compat enum; wiring OAuth happens in a later brief.
- Replies / threading on a review. One-level, not a conversation.
- Review-request email automation ("rate your visit"). Separate brief.
- Rich-text formatting in the body. Plain text only in v1.
- Admin "pin" / "feature" flag for curating the 3 cards the block shows. V1 picks the most recent `published` reviews; brief later if admins ask.

---

## 2. Data model

```sql
CREATE TABLE club_reviews (
    id                   BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    club_id              BIGINT UNSIGNED NOT NULL,
    author               VARCHAR(120) NOT NULL,
    author_role          VARCHAR(120) NULL,
    author_email         VARCHAR(255) NULL,
    author_avatar_url    VARCHAR(500) NULL,
    pull_quote           VARCHAR(240) NULL,
    body                 TEXT NOT NULL,
    -- 1..5 integer or half-step (stored as DECIMAL(2,1) to allow 4.5).
    -- NULL = testimonial without a numeric rating.
    rating               DECIMAL(2, 1) NULL,
    source               ENUM('admin','public_form','google','facebook','torny') NOT NULL DEFAULT 'admin',
    source_label         VARCHAR(40) NULL,
    review_date          DATE NULL,
    status               ENUM('pending','published','hidden') NOT NULL DEFAULT 'published',
    date_label           VARCHAR(80) NULL,
    created_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at           TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_club_reviews_club FOREIGN KEY (club_id) REFERENCES clubs_data(id) ON DELETE CASCADE,
    INDEX idx_club_reviews_club_status (club_id, status, review_date DESC),
    INDEX idx_club_reviews_public (club_id, status, created_at DESC)
);
```

Notes:

- `club_id` FK + cascade — deleting a club removes its reviews cleanly.
- Composite index `(club_id, status, review_date DESC)` serves the admin list + aggregate query in one shot.
- Second index `(club_id, status, created_at DESC)` serves the public "latest 3" lookup when a club author hasn't backfilled `review_date`.
- `source` defaults to `admin` because CRM-authored is the common case; the public form sets `public_form` explicitly.
- `status` defaults to `published` so admin-created reviews go live immediately. Public form submissions override to `pending`.
- `pull_quote` is intentionally short (240 chars) — it's the bolded one-liner; long quotes belong in `body`.

---

## 3. Endpoints

All reviews endpoints land on **VENUE_BASE** (TornyVenueStack). Same JWT + authorizer as every other authed endpoint.

### 3.1 Admin list

```
GET /clubs/{club_id}/reviews
    ?status=published|pending|hidden|all   // default: all
    &cursor=<opaque>
    &limit=20                              // default: 20, max: 100
    &search=<case-insensitive>             // matches author + body
```

**Auth:** any authed member of the club. `player` → 403.

**Response:**

```jsonc
{
    "status": "success",
    "data": {
        "reviews": [ /* ClubReview[] — see §5 for the shape */ ],
        "aggregate": {
            "average_rating": 4.8,
            "review_count":   127
        },
        "nextCursor": "eyJpZCI6NDIsInRzIjoiMjAyNi0xMi0wMyJ9"
    }
}
```

**`aggregate`** is always computed over `status = 'published'` regardless of the `status` filter on the list — the admin sees the moderation queue in `reviews[]`, but the aggregate reflects what the public site shows. `average_rating` is NULL when no published review has a `rating`.

### 3.2 Admin create

```
POST /clubs/{club_id}/reviews
Content-Type: application/json

{
    "author":            "Elena M.",
    "author_role":       "New member",
    "author_email":      null,
    "author_avatar_url": null,
    "pull_quote":        "The best introduction to bowls I could have asked for.",
    "body":              "Rocked up to the open day not knowing a soul…",
    "rating":            5,
    "source":            "admin",
    "source_label":      "Google",
    "review_date":       "2026-11-14",
    "date_label":        "3 weeks ago",
    "status":            "published"
}
```

**Auth:** any authed member of the club. `player` → 403.

**Response:** full `ClubReview` row (201). See §4 for validation and §5 for shape.

**Side effect:** when `status === 'published'`, revalidate the public site cache (§3.6).

### 3.3 Public submit

```
POST /public/clubs/{slug}/reviews
Content-Type: application/json

{
    "author":       "Elena M.",
    "author_email": "elena@example.com",
    "body":         "Had a wonderful first visit…",
    "rating":       5,
    "hp":           ""                         // honeypot — see below
}
```

**Auth:** none (public). Rate-limited by IP: 3 submissions per IP per hour per club. Exceeded → `429 { code: "rate_limited" }`.

**Honeypot:** `hp` is a hidden form field. Any non-empty value → the backend returns `422 { code: "spam_rejected" }`. The FE catches this and shows the same "thanks for your feedback" state as a real submission so bots don't learn the filter's shape (the api-client's `reviews.submit()` already normalises this).

**Server overrides (regardless of client input):**

- `source` → `'public_form'`
- `status` → `'pending'`
- `review_date` → today
- `author_role`, `pull_quote`, `source_label`, `date_label` → NULL (admin fills during moderation)

**Response (201):**

```jsonc
{
    "status": "success",
    "data": {
        "id":     1042,
        "status": "pending"
    }
}
```

**No cache revalidation** — pending reviews aren't on the public site, so there's nothing to invalidate.

### 3.4 Admin update

```
PATCH /clubs/{club_id}/reviews/{id}
Content-Type: application/json

{
    "status":       "published",     // common moderation flow
    "pull_quote":   "…",             // promoting a line from the body
    "date_label":   "3 weeks ago"
}
```

**Auth:** any authed member of the club. `player` → 403.

**Partial-patch semantics** — absent = no-op, null = clear, value = set. Mirrors brief 136.

**Response:** full updated `ClubReview` row (200).

**Side effect:** revalidate when the update changes `status` in or out of `published`, or edits any public-visible field (author, pull_quote, body, rating, source_label, date_label) on a currently-published row.

### 3.5 Admin delete

```
DELETE /clubs/{club_id}/reviews/{id}
```

**Auth:** any authed member of the club. `player` → 403.

**Response:** 204 No Content.

**Side effect:** revalidate when the deleted row was `published`. Deleting a `pending` or `hidden` row doesn't affect the public site.

### 3.6 Public site payload

`GET /public/clubs/{slug}/site` → `data.reviews` extends to carry the aggregate + a capped list:

```jsonc
{
    "data": {
        /* …existing /site fields… */
        "reviews": {
            "average_rating": 4.8,
            "review_count":   127,
            "items": [
                {
                    "author":            "Elena M.",
                    "author_role":       "New member",
                    "author_avatar_url": null,
                    "pull_quote":        "The best introduction to bowls I could have asked for.",
                    "body":              "Rocked up to the open day…",
                    "rating":            5,
                    "source_label":      "Google",
                    "date_label":        "3 weeks ago"
                }
                /* …up to 10 most-recent published reviews… */
            ]
        }
    }
}
```

**Visibility:** only `status = 'published'`. Pending / hidden rows never surface.

**Cap:** 10 items. More would bloat the payload; the block renders 3 cards (full) or 2 cards (compact) by default, and a dedicated `/reviews` page (future brief) will paginate against the admin list endpoint.

**Sort:** `review_date DESC` when set; `created_at DESC` otherwise. Admin-authored reviews with a back-dated `review_date` surface in chronological order; public form submissions naturally sort newest-first.

**Omit fields the public doesn't need:** `author_email`, `id`, `club_id`, `status`, `created_at`, `updated_at`, raw `review_date`. Keep the shape tight.

Keys always present. Aggregate `review_count: 0` + empty `items: []` when a club has no published reviews — the FE's block already handles this.

Same revalidate hook brief 136 uses: `revalidateClubSite({ purge: 'all', reason: 'reviews.<action>' })` on write.

---

## 4. Validation

Per-field, 422 code emitted inside the standard error envelope (`{ status: "error", code: "<field_error>", message }`).

| Field              | Rule                                                     | 422 `code`              |
|--------------------|----------------------------------------------------------|-------------------------|
| `author`           | required, non-empty after trim, ≤ 120 chars              | `author_required`, `author_too_long` |
| `body`             | required, non-empty after trim, ≤ 2000 chars             | `body_required`, `body_too_long`      |
| `rating`           | number, 0..5, half-steps allowed (0.5, 1, 1.5, …, 5). `null` allowed. | `rating_invalid`         |
| `status`           | one of `pending`, `published`, `hidden`                  | `status_invalid`         |
| `source`           | one of the enum values                                   | `source_invalid`         |
| `source_label`     | ≤ 40 chars                                               | `source_label_too_long`  |
| `pull_quote`       | ≤ 240 chars                                              | (reuses `body_too_long`) |

**Additional codes:**

| HTTP | `code`            | When                                                                 |
|------|-------------------|----------------------------------------------------------------------|
| 404  | `review_not_found`| PATCH / DELETE with an id that doesn't belong to the path's club.    |
| 429  | `rate_limited`    | Public submit — 3+ submissions from one IP per hour for one club.    |
| 422  | `spam_rejected`   | Public submit — honeypot `hp` is non-empty.                          |

---

## 5. Response shape

Admin endpoints return `ClubReview` (list items + create / update responses). The TypeScript interface the FE will consume:

```typescript
export interface ClubReview {
  id: number
  club_id: number
  author: string
  author_role: string | null
  author_email: string | null
  author_avatar_url: string | null
  pull_quote: string | null
  body: string
  rating: number | null
  source: 'admin' | 'public_form' | 'google' | 'facebook' | 'torny'
  source_label: string | null
  review_date: string | null   // ISO 8601 date
  status: 'pending' | 'published' | 'hidden'
  date_label: string | null
  created_at: string           // ISO 8601 datetime
  updated_at: string
}
```

The api-client already carries this — see `packages/api-client/src/resources/reviews.ts`.

---

## 6. FE wiring (this brief doesn't block FE for inline content)

The content-blocks Reviews component is already in place (`packages/content-blocks/src/blocks/ReviewsBlock.vue`). It renders from whatever `reviews: ReviewItem[]` the admin pastes in. After this brief ships:

1. **CRM Settings → Reviews** page (new) — lists the moderation queue + published reviews, create / edit / delete via the api-client resource. Pattern matches Settings → Images (brief 132) and Settings → Enquiries.
2. **Content block → data source toggle** — add a new `source: 'inline' | 'club_data'` prop on `ReviewsProps`. `'inline'` keeps today's behaviour; `'club_data'` renders from the `/site` payload's `reviews` block. Default new blocks to `'club_data'` once admins have anything in their moderation queue.
3. **Public FE** — `apps/club-sites` reads `site.reviews` and feeds it into any Reviews block with `source: 'club_data'`. The FE's `ReviewItem` type is a subset of `ClubReview`; the mapping is in the block renderer.
4. **Admin notifications** — brief 125 (Enquiries) pattern. A new review in the moderation queue pings the owner email. One notification kind: `review.submitted`. Settings → Notifications gets a toggle. (Optional — can ship without and admins just check the Reviews page.)
5. **Rating-star token** — the block uses a hardcoded `#F59E0B` for the star hue. Add `--color-rating-star: #F59E0B` to `packages/design-tokens` and swap the block's `.reviews { --reviews-star }` default. Low-stakes, cosmetic.

---

## 7. Verification

```bash
VENUE="https://tbqlfxlc0e.execute-api.ap-southeast-2.amazonaws.com/Prod"
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"   # owner JWT
CLUB=5
SLUG="naenae-bowling-club"

# 1. Admin create — published immediately
curl -s -X POST "$VENUE/clubs/$CLUB/reviews" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"author":"Elena M.","author_role":"New member","body":"Warmest sports club…","rating":5,"source":"admin","source_label":"Google","status":"published","date_label":"3 weeks ago"}' \
    | jq '.data | {id, status, rating}'
# → { "id": 1, "status": "published", "rating": 5 }

# 2. Admin list — see the new row + aggregate
curl -s "$VENUE/clubs/$CLUB/reviews?limit=5" \
    -H "Authorization: Bearer $TOKEN" \
    | jq '{count: (.data.reviews|length), avg: .data.aggregate.average_rating, total: .data.aggregate.review_count}'
# → { "count": 1, "avg": 5.0, "total": 1 }

# 3. Public submit — lands pending
curl -s -X POST "$VENUE/public/clubs/$SLUG/reviews" \
    -H "Content-Type: application/json" \
    -d '{"author":"Sam","body":"Had a great visit","rating":4.5}' \
    | jq '.data'
# → { "id": 2, "status": "pending" }

# 4. Honeypot — returns the same shape as a real submit, no 422 thrown
curl -s -X POST "$VENUE/public/clubs/$SLUG/reviews" \
    -H "Content-Type: application/json" \
    -d '{"author":"Bot","body":"spam","rating":5,"hp":"https://buy.cheap/"}' \
    | jq '.data // .code'
# → "spam_rejected"   (api-client swallows this and returns a fake { id: 0, status: "pending" })

# 5. Rate limit — fire 4 submits in a row
for i in 1 2 3 4; do
    curl -s -o /dev/null -w "%{http_code} " -X POST "$VENUE/public/clubs/$SLUG/reviews" \
        -H "Content-Type: application/json" \
        -d '{"author":"Sam","body":"Review","rating":5}'
done
# → 201 201 201 429

# 6. Admin moderation — promote the pending one
PENDING_ID=$(curl -s "$VENUE/clubs/$CLUB/reviews?status=pending" -H "Authorization: Bearer $TOKEN" | jq '.data.reviews[0].id')
curl -s -X PATCH "$VENUE/clubs/$CLUB/reviews/$PENDING_ID" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"status":"published","date_label":"a few minutes ago"}' \
    | jq '.data.status'
# → "published"

# 7. Public /site — aggregate + items
curl -s "$CRM/public/clubs/$SLUG/site" \
    | jq '.data.reviews | {avg: .average_rating, count: .review_count, items_shown: (.items|length)}'
# → { "avg": 4.75, "count": 2, "items_shown": 2 }

# 8. Rating out of range
curl -s -X POST "$VENUE/clubs/$CLUB/reviews" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"author":"X","body":"y","rating":7}' \
    | jq '.code'
# → "rating_invalid"

# 9. Delete published → cache invalidated
curl -s -X DELETE "$VENUE/clubs/$CLUB/reviews/1" -H "Authorization: Bearer $TOKEN"
curl -s "$CRM/public/clubs/$SLUG/site" | jq '.data.reviews.review_count'
# → 1   (one published left)
```

---

## 8. Pass criteria

- ✓ Migration adds `club_reviews` with the §2 columns, FK + indexes.
- ✓ GET `/clubs/{id}/reviews` returns a paginated list + aggregate. Pagination uses cursor, not offset.
- ✓ Aggregate reflects only `status = 'published'` rows regardless of the status filter on the list.
- ✓ POST `/clubs/{id}/reviews` creates a review; defaults `status = 'published'`.
- ✓ POST `/public/clubs/{slug}/reviews` creates a `pending` review; server overrides `source`, `status`, `review_date`.
- ✓ Public submit rate-limits at 3 per IP per hour per club (returns 429 `rate_limited`).
- ✓ Honeypot (`hp` non-empty) returns `422 spam_rejected` but is caught by the api-client and surfaced as a successful submit.
- ✓ PATCH applies partial-patch semantics (absent / null / value).
- ✓ DELETE removes the row; subsequent GET 404s on the id.
- ✓ `/public/clubs/{slug}/site` includes `reviews: { average_rating, review_count, items[] }` with ≤ 10 published items.
- ✓ Cache revalidates on any write that changes the public shape.

---

## 9. Non-goals

- Google / Facebook / Trustpilot ingest. The `source` enum is ready for them; the OAuth + import is a later brief.
- Multi-language. Reviews are stored in whatever language the admin pastes; no translation.
- Analytics / "most helpful" voting. The block shows reviews chronologically; no sort dimension exposed.
- Rich-text formatting in body (bold / links). Plain text. Linkification can be a renderer concern if admins ask.
- Admin bulk import. Admins type reviews manually in v1. If a club has an existing CSV, we can script it one-off against the create endpoint.
- Replies to reviews from the admin. One-shot testimonial, not a conversation.

---

## 10. Contact

Nev on Slack (`#torny-eng`). Standard admin-CRUD + public submit + `/site` extension. Pattern matches brief 132 (image library) and brief 100 (analytics). Should ship same day.
