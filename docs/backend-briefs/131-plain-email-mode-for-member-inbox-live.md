# Brief 131 — Plain-email mode for the member-record inbox

> **STATUS — SHIPPED 2026-12-02** (commit `f62bca8`).
>
> One optional field on the existing bulk-email POST. Default stays
> `"branded"` — every current caller is byte-compatible, no changes
> until you want them. The CRM composer + broadcast surfaces stay
> branded; only the **member-record quick-reply** path flips to
> `"plain"`.
>
> **Base URL unchanged.** This is an in-place extension of
> `POST /clubs/{club_id}/members/bulk-email` on **TornyCrmStack**
> (`https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod`).
> Same URL you already call. Same auth. Same response shape.
>
> **Prereq:** brief 45 (email templates), brief 100 (per-club
> inbox), brief 102 (personal signatures) all live. The signature
> you already pass server-side via `senderUserId` continues to be
> injected in both modes.

**Scope shipped:**
- `template_mode` field on the bulk-email POST — `"branded"` | `"plain"` | omitted.
- `email_batches.template_mode` column so support can distinguish branded vs plain sends on the audit trail.
- `X-Torny-Template-Mode` outbound SES header on every send — mirrors the DB column; useful for diagnosing "why did this email look different".

**Deviation from the original brief (minor):**
- `List-Unsubscribe` behaviour in the brief's §4 said "drop on plain, keep on branded". In practice the handler was **never** setting `List-Unsubscribe` in the first place — so the recipient-visible impact of plain mode is purely "skip the club header/footer/preheader", not "also skip an unsubscribe chip". No FE implication — flagging for completeness.

---

## 1. Request change — one optional field

```
POST /clubs/{club_id}/members/bulk-email
```

Everything else unchanged.

```jsonc
{
  "subject": "Yes, see you Thursday",
  "body_html": "<p>Hi {{recipient_first_name}},</p><p>Yes, see you Thursday — 1:30 start on Green 2.</p>",
  "recipients": { "mode": "ids", "user_ids": [812] },
  // NEW — optional. Omit = "branded" (byte-compatible with pre-131 callers).
  "template_mode": "plain"
}
```

**Values:**

| Value | Meaning |
|---|---|
| `"branded"` (default) | Full wrap — club `email_header_html`, admin signature, `email_footer_html`, standard shell. What every current caller gets. |
| `"plain"` | Skip club chrome — minimal HTML shell with body + admin signature only. No logo header, no address footer, no preheader div. |
| omitted | Treated as `"branded"`. |

**Response** — unchanged. Same `BulkEmailResult` shape (`batch_id`, `matched`, `sent_count`, `failed_count`, `failed[]`).

---

## 2. Behaviour per step

What actually differs between the two modes, in order of the send pipeline:

| Step | `branded` | `plain` |
|---|:-:|:-:|
| Token substitution in `subject` + `body_html` | ✓ | ✓ |
| Load `email_header_html` / `email_footer_html` from club | ✓ | — |
| Load personal signature (brief 102) | ✓ | ✓ |
| **Inject signature after `body_html`** | ✓ | ✓ |
| Preheader `<div>` | ✓ | — |
| Wrap in card shell with header/footer | ✓ | — |
| Minimal HTML shell (doctype + charset + viewport) | ✓ (within the full wrap) | ✓ |
| From / Reply-To / subject prefix / audit row | unchanged | unchanged |
| `X-Torny-Template-Mode` outbound header | set to `"branded"` | set to `"plain"` |

**The critical one:** the signature is still injected in plain mode. Plain mode is "my body + my signature as a Gmail-style one-to-one", not "my body alone".

---

## 3. Errors

Only one new case:

| HTTP | `code` | When |
|---|---|---|
| 400 | `bad_template_mode` | `template_mode` is present but not `"branded"` or `"plain"`. Message echoes the offending value: `template_mode must be "branded" or "plain" — got "minimalist"`. |

All existing error codes (`missing_subject`, `missing_body`, `no_recipients`, auth failures) stay the same.

---

## 4. FE wiring — who passes what

Three callers of the shared `SendEmailModal`:

| Caller | Pass | Rationale |
|---|---|---|
| `MemberDetailView.vue` (quick reply from member record) | `"plain"` | **The ask.** One-off reply should feel like Gmail. |
| `MembersView.vue` (bulk compose) | `"branded"` (or omit) | Multi-recipient broadcasts stay branded. |
| `ComposeView.vue` (campaign composer) | `"branded"` (or omit) | Campaigns stay branded. |
| `EnquiryDetailView.vue` | N/A | Uses its own `sendHandler`; bypasses this endpoint. |

### Suggested modal prop change

```ts
interface SendEmailModalProps {
  // …existing props
  /** Brief 131 — defaults to 'branded'. Pass 'plain' from the
   *  member-record quick-reply entry point so the email ships
   *  without the club header/footer chrome. */
  templateMode?: 'branded' | 'plain'
}
```

### Suggested modal UX

A small inline indicator strip at the top of the modal:
- `templateMode === 'plain'`: *"Plain email — body + your signature, no club header/footer."*
- `templateMode === 'branded'` (or absent): *"Branded email — wrapped in your club template."*

Keeps the admin aware of which mode they're sending from without needing a toggle. The caller view owns the choice; the modal just reflects it.

### API client resource change

```ts
export interface BulkEmailInput {
  subject: string
  body_html: string
  recipients: BulkEmailRecipients
  /** Brief 131 — `"plain"` skips the club header/footer wrap and
   *  sends body_html + personal signature only. Defaults to
   *  `"branded"` server-side when omitted. */
  template_mode?: 'branded' | 'plain'
}
```

The existing `sendBulkEmail` function just needs to forward `input.template_mode` through if present. Omit when the field is not supplied so legacy call sites don't start sending `template_mode: undefined` which would still be treated as branded but is noisier in request logs.

---

## 5. What the recipient actually sees

**Plain mode example** (`body_html` was `"<p>Yes, see you Thursday.</p>"`):

```
┌──────────────────────────────────────────────┐
│  Yes, see you Thursday.                      │
│                                              │
│  ────────────────────                        │
│  Nev Rodda                                   │
│  Admin, Naenae Bowling Club                  │
└──────────────────────────────────────────────┘
```

**Branded mode example** (same body):

```
┌──────────────────────────────────────────────┐
│  [Naenae Bowling Club logo]                  │
│  ============================================│
│                                              │
│  Yes, see you Thursday.                      │
│                                              │
│  ────────────────────                        │
│  Nev Rodda                                   │
│  Admin, Naenae Bowling Club                  │
│                                              │
│  ============================================│
│  Naenae Bowling Club                         │
│  12 Example Street, Lower Hutt               │
│  naenae-bowling-club.torny.pro               │
│  [Unsubscribe]                               │
└──────────────────────────────────────────────┘
```

Font is Inter (or the club's template font_family override) in both modes. Background is `#ffffff` in plain, `#f5f5f2` with a white card in branded.

---

## 6. Verification

```bash
CRM=https://byi59x19m4.execute-api.ap-southeast-2.amazonaws.com/Prod
TOKEN=<admin JWT for a club you own>
CLUB=5
# Send to your own email so you can eyeball the result.
MY_USER_ID=<your user id in that club's roster>

# 1. Legacy call (no field) — still branded.
curl -s -X POST "$CRM/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"subject\":\"Legacy test\",\"body_html\":\"<p>Hello</p>\",\"recipients\":{\"mode\":\"ids\",\"user_ids\":[$MY_USER_ID]}}" | jq
# Expect: 200, sent_count: 1. Email arrives with the full club template.

# 2. Explicit branded — same output.
curl -s -X POST "$CRM/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"subject\":\"Branded test\",\"body_html\":\"<p>Hello</p>\",\"recipients\":{\"mode\":\"ids\",\"user_ids\":[$MY_USER_ID]},\"template_mode\":\"branded\"}" | jq

# 3. Plain — body + signature only.
curl -s -X POST "$CRM/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"subject\":\"Plain test\",\"body_html\":\"<p>Yes, see you Thursday.</p>\",\"recipients\":{\"mode\":\"ids\",\"user_ids\":[$MY_USER_ID]},\"template_mode\":\"plain\"}" | jq
# Expect: 200. Email arrives without the club chrome — just body + signature.

# 4. Bad value — 400.
curl -s -X POST "$CRM/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"subject\":\"Bad\",\"body_html\":\"<p>X</p>\",\"recipients\":{\"mode\":\"ids\",\"user_ids\":[$MY_USER_ID]},\"template_mode\":\"minimalist\"}" | jq
# Expect: 400 { "code": "bad_template_mode", "message": "...got \"minimalist\"" }.
```

**Verified end-to-end in prod on 2026-12-02** — see commit `f62bca8` for the batch ids. `template_mode` rows persist correctly, SES delivers both variants, legacy caller still works.

---

## 7. Non-goals / what you'll NOT get from this ship

- **No per-recipient mode.** One email = one mode.
- **No "preview as plain" affordance in the brief 45 template editor.**
- **No "mark all one-to-one emails as plain" migration.** Past emails stay as they were sent.
- **No new SES configuration set.** Plain mode uses the same SES identity + sending reputation as branded.
- **No signature stripping in plain mode.** Signature appends in both modes.
- **No settings UI.** The CRM doesn't expose template mode as a toggle — the caller (which entry point) implies the mode.

---

## 8. Related briefs

- Brief 45 (email templates) — the wrap step this gates. Required prereq.
- Brief 46 (email flavour overrides) — per-flavour template picking. This brief sits one layer above — mode wins over flavour.
- Brief 100 (per-club inbox) — the member-record UI that drives the "plain" case.
- Brief 101 (email threading / conversation view) — plain-mode replies thread naturally once this ships.
- Brief 102 (personal signatures) — server-side signature append that plain mode preserves.
- Brief 128 / 129 (honour-board formats, chrome variants) — same pattern of "add one optional field to an existing endpoint", different surfaces.

---

## 9. Contact

Nev on `#torny-eng`. Changes land on the backend handler + utility layer only — no CDK touch, no stack move, same Lambda. FE can ship the day after without a backend coordination window.
