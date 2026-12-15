# Brief 166 — Per-topic enquiry recipients

> **Status:** backend shipped 2026-12-14 (migration 200 + handler changes). Small extension to the existing enquiry settings surface. Lets a club route different enquiry topics to different people — membership applications to the membership secretary, facilities to the greenkeeper, etc. — instead of every enquiry landing in the single admin inbox the club configured on the whole shop.

**Prereq:** none. Brief 41's enquiry endpoints + brief 125's enquiries settings are live. This brief extends the existing settings payload only — no new routes, no new table.

**Related briefs:**
- Brief 41 — enquiries domain + endpoints. Defines the `EnquiryTopic` enum, the public `POST /public/clubs/{slug}/enquiries` submission handler, and the single-recipient notification email.
- Brief 125 — enquiries settings. The enquiry knobs live as columns on `clubs_data` and are read via `GET /clubs/{club_id}/settings` → `data.enquiries.*`. Writes go via `PATCH /clubs/{club_id}/enquiry-settings`.
- Brief 136 — club profile PATCH. Same partial-patch rhythm.
- Brief 137 — club coordinates. Same "widen one existing endpoint" approach.

---

## 1. The gap

Admins land in the CRM and see **one** notification-email field on the enquiries settings surface. Every form the club's public site offers — contact, membership application, event RSVPs, facilities enquiries, media requests — forwards to that one inbox. In practice:

- Membership applications should go to the membership secretary, not the Club President's `admin@` catch-all.
- Facilities enquiries (green bookings, equipment hire) should go to the greenkeeper + house manager.
- Media requests should go to the comms person — nobody else wants them.

Clubs have told us this. One asked "can we point contact-form submissions somewhere different from membership forms?" and today the honest answer is no — they'd have to set up their own forwarding rules at the mail server.

The data is already topic-tagged: `EnquiryTopic` is `'membership' | 'events' | 'facilities' | 'general' | 'media'`. The submission handler just needs to look up the recipient list by topic before it builds the outgoing email.

---

## 2. Scope

**In scope**

- Extend `clubs_data` enquiry columns with a per-topic recipient map; surface it under `data.enquiries.notification_recipients_by_topic` on `GET /clubs/{club_id}/settings`.
- Accept the same shape on `PATCH /clubs/{club_id}/enquiry-settings`.
- `POST /public/clubs/{slug}/enquiries` submission handler: on dispatch, resolve recipients by topic → fall back to `enquiry_notification_email` → fall back to the club's `contact_email`.
- Delivery still triggers the existing in-app notification + writes the enquiries row (unchanged). This brief only changes *where the alert email lands*.

**Out of scope**

- A separate `enquiry_settings` or `form_recipients` table. The data lives on the existing `clubs_data` row as a JSON column. (No `enquiry_settings` table exists — every enquiry knob is a column on `clubs_data`.)
- Per-form taxonomies beyond `EnquiryTopic`. "Contact form" vs "Membership form" vs "RSVP form" are UI labels on the FE; on the wire they're already one of the five topics.
- CC / BCC / Reply-To overrides. All resolved recipients go on the To header (SES helper doesn't split To/CC and the semantic difference for an alert email is cosmetic). Reply-To stays on the club's SES-inbox handle so admin replies thread back into the CRM (unchanged — see note in §6).
- Per-topic auto-reply bodies. The existing `auto_reply_body` applies to every enquiry regardless of topic.
- Mailing-list integrations, Slack / Teams / Discord forwarders.
- Admin UI for "what topic does this form map to?" — the FE hardcodes the topic per form block (ContactFormBlock sends `general`, membership join form sends `membership`, etc.).

---

## 3. Data model

One JSON column on `clubs_data`. **No new table.** Migration 200:

```sql
ALTER TABLE clubs_data
    ADD COLUMN notification_recipients_by_topic JSON NULL
        AFTER enquiry_topics_enabled;
```

**Shape:** a map from `EnquiryTopic` → list of email strings. Topics without a key fall back to `enquiry_notification_email`, then to `contact_email`.

```jsonc
{
    "membership":  ["membership@kelburnbowls.co.nz", "treasurer@kelburnbowls.co.nz"],
    "facilities":  ["greenkeeper@kelburnbowls.co.nz"],
    "media":       ["comms@kelburnbowls.co.nz"]
    // "events" + "general" omitted → use enquiry_notification_email
}
```

**Nullable column, empty-map default.** `NULL` or `{}` both mean "no overrides, use the global notification email for everything". Same behaviour as today. The backend stores emails lowercased + trimmed.

---

## 4. `GET /clubs/{club_id}/settings` — response shape

No dedicated enquiries-settings GET exists. All enquiry fields come back nested under `data.enquiries` inside the omnibus settings response:

```jsonc
{
    "status": "success",
    "data": {
        // … identity, location, facility, contact, membership, brand, navigation, seo, publishing, pages …
        "enquiries": {
            "enquiries_open":            true,
            "enquiry_notification_email": "admin@kelburnbowls.co.nz",
            "auto_reply_body":           "Thanks — we'll get back within 48 hours.",
            "topics_enabled":            [],
            "notification_recipients_by_topic": {
                "membership": ["membership@kelburnbowls.co.nz"],
                "facilities": ["greenkeeper@kelburnbowls.co.nz"]
            }
        }
        // …
    }
}
```

- Key always present. Empty object `{}` when no overrides are set.
- Values are always arrays (never a bare string). Empty array on a topic key doesn't appear in the response — the backend normalises an empty list to "no override for this topic" by omitting the key.

---

## 5. `PATCH /clubs/{club_id}/enquiry-settings` — request shape

Same partial-patch semantics as brief 125. The path is `enquiry-settings` (singular, hyphenated), not `enquiries/settings`.

```jsonc
{
    "notification_recipients_by_topic": {
        "membership":  ["membership@kelburnbowls.co.nz", "treasurer@kelburnbowls.co.nz"],
        "facilities":  [],
        "events":      null
    }
}
```

**Per-key merge rules** (matches the existing partial-patch pattern on other fields):

- Topic **absent** from the patch → leave the stored value for that topic unchanged.
- Topic set to a **non-empty array** → replace the stored list for that topic (emails lowercased + trimmed on write).
- Topic set to an **empty array `[]`** → clear the override for that topic (same as setting it to `null`; stored map's key is removed).
- Topic set to **`null`** → same as empty array; override removed.

To clear every override, PATCH with `"notification_recipients_by_topic": null` (or `{}` — both reset to "no overrides" and the column goes back to NULL).

Response envelope mirrors the existing PATCH — the new key is included alongside the four existing ones:

```jsonc
{
    "status": "success",
    "data": {
        "enquiries_open":                   true,
        "enquiry_notification_email":       "admin@kelburnbowls.co.nz",
        "auto_reply_body":                  "...",
        "topics_enabled":                   [],
        "notification_recipients_by_topic": { "facilities": ["greenkeeper@kelburnbowls.co.nz"] }
    }
}
```

### 5.1 Validation

Returns **400** (not 422) — matches the existing PATCH handler's style so the same endpoint doesn't emit mixed codes. Error body is the standard shape `{ status: "error", code, message, data?: { topic?, email? } }`.

| Field | Rule | 400 `code` |
|---|---|---|
| `notification_recipients_by_topic` | object, or `null` | `recipients_invalid` |
| Topic key | one of `EnquiryTopic` values (`'membership' \| 'events' \| 'facilities' \| 'general' \| 'media'`) | `topic_invalid` |
| Per-topic value | array, `null`, or empty array | `recipients_invalid` |
| Each email | matches `^[^\s@]+@[^\s@]+\.[^\s@]+$`, ≤ 254 chars | `email_invalid` |
| Per-topic list length | ≤ 10 emails | `recipients_too_many` |
| Total emails across all topics (after merge) | ≤ 30 | `recipients_total_too_many` |

The offending `topic` and `email` are included in `data` where applicable so the FE can highlight the exact row.

---

## 6. `POST /public/clubs/{slug}/enquiries` — recipient resolution

The submission handler already looks up `enquiry_notification_email` to build the outgoing alert. New logic:

```js
function resolveAdminRecipients(club, topic) {
    const overrides = parseJsonColumn(club.notification_recipients_by_topic) || {};
    const topicList = Array.isArray(overrides[topic]) ? overrides[topic] : [];
    if (topicList.length > 0) return topicList;
    if (club.enquiry_notification_email) return [club.enquiry_notification_email];
    if (club.contact_email) return [club.contact_email];
    return [];
}
```

**Delivery:** all resolved recipients are passed as an array to the `to:` param of `sendClubEmail` (they all appear on the To header — the SES helper doesn't split To/CC). If the list is empty after all fallbacks, the handler logs a warning and skips the outbound email; the enquiry row + in-app `enquiry.received` notification still land.

**Reply-To:** unchanged from today. `sendClubEmail` defaults Reply-To to the club's SES-inbox handle (`<handle>@torny.pro`), which routes admin replies back into the CRM thread pipeline. Do not override this to point at the enquirer — it breaks threading.

**Enquiries inbox + in-app notifications are unchanged.** The row is still written to `club_enquiries`, the owner still gets the `enquiry` notification regardless of which email address(es) got the external alert.

---

## 7. FE wiring (after backend ships)

1. **api-client (`enquiries.ts`)** — extend the shape returned by `GET /clubs/{id}/settings` (the `enquiries` sub-object) with `notification_recipients_by_topic: Partial<Record<EnquiryTopic, string[]>>`. Extend the PATCH body type the same way, allowing `string[] | null` per topic and the top-level field to accept `null` or `{}` for clear-all. Add new codes (`recipients_invalid`, `topic_invalid`, `email_invalid`, `recipients_too_many`, `recipients_total_too_many`) to the enquiry-settings error-code union.
2. **`SettingsView.vue`** (real surface, not the mockup) — new "Where do enquiries go?" section under the existing enquiries settings. Rows per topic (Membership / Events / Facilities / General / Media) with a chip-input for emails + "same as default" toggle. Dirty-field diff builder sends only changed topics on PATCH; "clear this topic" sends `[]` (or `null`).
3. **Delete `/crm/website/forms` mockup** (`SiteSettingsView.vue`'s Forms tab) — it was design-only, never wired. Replace the route with a redirect to Settings → Enquiries so admins who had the old link bookmarked land in the right place.

---

## 8. Verification

```bash
CRM="https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod"
TOKEN="…"   # owner JWT
CLUB=5

# 1. Current shape — the new key should be present and empty
curl -s "$CRM/clubs/$CLUB/settings" \
    -H "Authorization: Bearer $TOKEN" \
    | jq '.data.enquiries.notification_recipients_by_topic'
# → {}

# 2. Set membership + facilities overrides
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{
        "notification_recipients_by_topic": {
            "membership": ["membership@example.com", "treasurer@example.com"],
            "facilities": ["greenkeeper@example.com"]
        }
    }' \
    | jq '.data.notification_recipients_by_topic'
# → { "membership": [...], "facilities": [...] }

# 3. Clear the membership override; keep facilities
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"notification_recipients_by_topic":{"membership":[]}}' \
    | jq '.data.notification_recipients_by_topic'
# → { "facilities": [...] }   (membership removed)

# 4. Submit a membership enquiry — observe which email(s) got the alert
curl -s -X POST "$CRM/public/clubs/kelburn-bowling-club/enquiries" \
    -H "Content-Type: application/json" \
    -d '{
        "full_name":"Test",
        "email":"applicant@example.com",
        "topic":"membership",
        "message":"Hi, I would like to join.",
        "consent_reply":true
    }' | jq
# Backend alert email should be delivered to the default
# enquiry_notification_email (step 3 cleared the membership override).

# 5. Re-set membership override, re-submit
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"notification_recipients_by_topic":{"membership":["membership@example.com"]}}'

curl -s -X POST "$CRM/public/clubs/kelburn-bowling-club/enquiries" \
    -H "Content-Type: application/json" \
    -d '{"full_name":"Test","email":"applicant@example.com","topic":"membership","message":"Again.","consent_reply":true}'
# Alert now goes to membership@example.com, not the default.

# 6. Validation — bad email
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"notification_recipients_by_topic":{"membership":["not-an-email"]}}' \
    | jq '{code,topic:.data.topic,email:.data.email}'
# → 400 { code: "email_invalid", topic: "membership", email: "not-an-email" }

# 7. Validation — unknown topic
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"notification_recipients_by_topic":{"applications":["a@b.c"]}}' \
    | jq '.code'
# → "topic_invalid"

# 8. Clear everything — pass {} or null
curl -s -X PATCH "$CRM/clubs/$CLUB/enquiry-settings" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"notification_recipients_by_topic":null}' \
    | jq '.data.notification_recipients_by_topic'
# → {}
```

---

## 9. Pass criteria

- ✓ Migration adds the `notification_recipients_by_topic` column (JSON, nullable, default NULL) to `clubs_data`.
- ✓ `GET /clubs/{id}/settings` includes `data.enquiries.notification_recipients_by_topic`; NULL in storage serialised as `{}`.
- ✓ `PATCH /clubs/{id}/enquiry-settings` merges partial maps per §5: absent = no-op per topic, non-empty = replace, empty/null = clear; `null` or `{}` at the top level clears everything.
- ✓ Validation: invalid email / unknown topic / oversized list each return the matching 400 code with `data.topic` + `data.email` populated where applicable.
- ✓ `POST /public/clubs/{slug}/enquiries` resolves recipients by topic → `enquiry_notification_email` → `contact_email`. All go on To; Reply-To is left at `sendClubEmail`'s default (club SES-inbox handle).
- ✓ Enquiries inbox row + in-app notification system behaviour unchanged for every submission (regardless of which address got the external alert).

---

## 10. Non-goals

- Per-form auto-reply templates. Single `auto_reply_body` still applies site-wide.
- Per-topic subject line templating. Backend picks a sensible default per topic (`"New enquiry ({{ topic }}): {{ full_name }}"`).
- Admin UI to rename topics or add custom ones. Fixed 5-way enum.
- Rule-based routing ("if message contains 'refund' send to treasurer"). Topic-based only.
- Separate auth for per-topic recipients. Any club owner / admin with `settings:enquiries` can set any topic's recipient list.
- Per-topic throttling / spam limits. One global rate limit on `POST /public/clubs/{slug}/enquiries` (5/hour/IP/club).
- Delivery receipts / bounce handling beyond today's logging. If an alert bounces, the inbox + notification still land; admin sees the bounce in SES logs.
- To/CC split. SES helper doesn't support it and the cosmetic difference isn't worth widening the helper for.

---

## 11. Contact

Nev on Slack (`#torny-eng`). One column + one JSON field on the existing `clubs_data` row; one helper function in the `POST /enquiries` handler. No new table, no new route, no new auth. Backend done 2026-12-14; FE sweep is 2 hours (new section in SettingsView + delete the mockup).
