# Brief 131 — Plain-email mode for the member-record inbox

> **STATUS — PROPOSED 2026-12-02.**
>
> The CRM's `SendEmailModal` wraps every outgoing message in the
> club's saved header + footer per brief 45. That's correct for
> broadcasts, approvals, and campaign comms — but wrong for the
> one-off "quick reply from a member's record" flow, which should
> feel like a plain Gmail reply with just the sender's signature.
>
> This brief adds a `template_mode: "branded" | "plain"` field to
> the existing bulk-email POST. Default stays `"branded"` so every
> current caller keeps wrapping. Only the member-detail quick-email
> path flips to `"plain"`.
>
> **Scope deliberately narrow:** one optional field on one existing
> endpoint, one branch in the wrap step, documented behaviour for
> the two values. No new routes, no new permissions, no settings UI.
>
> **Prereq:** brief 45 (email templates) live — the wrap pipeline
> this gates is already in production. Brief 100 (per-club inbox)
> live — provides the member-record inbox UI this toggles behaviour
> for.

**Target stack:** wherever `POST /clubs/{club_id}/members/bulk-email`
currently lives (`BULK_EMAIL_BASE` — `bulkemail.execute-api...` per
`packages/api-client/src/config.ts`). Pure extension; no migration.

---

## 1. The design decision

**Why plain mode matters.** Admins reply to individual members all
day from the member-detail inbox. Every reply currently arrives
with the club's chrome — logo header, footer address, "unsubscribe"
link if the club adds one. That's noisy for a 3-line "Yes, see you
Thursday" reply. The recipient reads it as a bulk notification, not
a personal message. Fix: let that single-recipient quick-email flow
send body + signature as-is.

**Why not two endpoints.** Splitting into a `/send-plain` + the
existing bulk route doubles the surface area for no logical reason.
The only difference is one `if` statement at wrap time. A mode flag
keeps the audit trail + rate limits + delivery pipeline on one
route.

**Why not a per-club setting.** Admins already choose whether the
template is in play — by picking which compose entry point to use.
Member-record inbox → plain. Communications composer → branded.
Baking this into the UI (which handler fires which mode) is clearer
than a hidden setting that changes meaning across surfaces.

**Why plain mode isn't a new template.** Brief 45 already makes the
header + footer editable per club. "Plain" isn't a design
alternative to "branded" — it's the absence of that chrome entirely.
A null template would still carry the brief 45 subject prefix, the
preheader div, the sanitization shell. Plain mode skips *all* of
that boilerplate. The resulting email looks like Gmail's — no
preheader, no preamble, body + signature.

---

## 2. Request change — `POST /clubs/{club_id}/members/bulk-email`

Add one optional field. Everything else stays identical.

```jsonc
{
  "subject": "Yes, see you Thursday",
  "body_html": "<p>Hi {{recipient_first_name}},</p><p>Yes, see you Thursday — 1:30 start on Green 2.</p>",
  "recipients": { "mode": "ids", "user_ids": [812] },
  // NEW — defaults to "branded" when absent.
  "template_mode": "plain"
}
```

**Values:**

| Value | Behaviour |
|---|---|
| `"branded"` (default) | Current behaviour — wrap `body_html` in the club's `email_header_html` + `email_footer_html`, insert the preheader div, run the full `wrap()` pipeline from brief 45 §4. |
| `"plain"` | Skip the wrap entirely. Send `body_html` as the complete `<body>` — no header, no footer, no preheader div. Minimal boilerplate shell (doctype, `<meta charset>`) added so Gmail / Outlook render the HTML correctly. Subject prefix / reply-to / From / audit trail all unchanged. |

**Validation:** if present, must be one of the two strings.
Otherwise `400 bad_template_mode` with the offending value in the
message.

**Not configurable:** no third value, no "branded-but-skip-header",
no "footer-only". If owners later want a lighter template they
edit the template itself (brief 45) rather than requesting a new
mode here.

---

## 3. Token substitution behaviour

Both modes continue to substitute `{{recipient_first_name}}` etc.
in the `subject` + `body_html` per brief 45 §4.3. The substitution
happens *before* the wrap step, so plain mode naturally sees tokens
resolved the same way branded mode does.

**One subtle rule:** in plain mode, tokens that currently live in
the `email_header_html` or `email_footer_html` strings (e.g.
`{{club_logo_url}}` in the header) are **not** substituted —
because the header/footer aren't in play. The brief 45 token
whitelist for body tokens stays authoritative.

---

## 4. From / Reply-To / unsubscribe header behaviour

- **From address:** unchanged — still `{club_handle}@torny.pro` per
  brief 100. Plain mode doesn't change sender identity.
- **Reply-To:** unchanged.
- **`List-Unsubscribe` header:** currently present for broadcasts (brief
  45 §5). **Keep present** in plain mode too — SES requires it for
  volume senders, and the CRM's reply flow still sits in a
  commercial context. Admins who specifically want it off can edit
  the brief 45 template (branded) or we revisit this in a follow-up.
- **`X-Torny-Template-Mode` header:** NEW — set to `"branded"` or
  `"plain"` on the outbound SES send. Useful for future analytics
  + support troubleshooting. Not security-sensitive.

---

## 5. Audit trail

Both modes write to the same `bulk_email_batches` + member
communication log tables. Add one column so support can distinguish
the two in case a club asks "why does this email look different":

```sql
ALTER TABLE bulk_email_batches
    ADD COLUMN template_mode VARCHAR(16) NOT NULL DEFAULT 'branded' AFTER body_html;
```

Nothing else changes. Partial-success / per-recipient failure
accounting stays identical.

---

## 6. Response

Unchanged. The existing `BulkEmailResult` shape (`batch_id`,
`matched`, `sent_count`, `failed_count`, `failed[]`) covers plain
mode without additions. If downstream UX needs to confirm which
mode landed, it can re-fetch the batch via a future
`GET /bulk-email-batches/{id}` — out of scope for this brief.

---

## 7. Error codes

Only one new one:

| Case | HTTP | `code` |
|---|---|---|
| `template_mode` present but not `"branded"` / `"plain"` | 400 | `bad_template_mode` |

All existing error codes (`missing_subject`, `missing_body`,
`no_recipients`, auth failures) stay the same.

---

## 8. Frontend plan — not binding, but here's what the FE will do when this ships

Three callers of the shared `SendEmailModal`:

| Caller | `templateMode` pass | Rationale |
|---|---|---|
| `apps/crm/src/views/members/MemberDetailView.vue` | `"plain"` | The ask. One-off reply from the member inbox. |
| `apps/crm/src/views/members/MembersView.vue` (bulk compose) | `"branded"` (default) | Multi-recipient broadcasts stay branded. |
| `apps/crm/src/views/communications/ComposeView.vue` | `"branded"` (default) | Campaign composer stays branded. |
| `apps/crm/src/views/enquiries/EnquiryDetailView.vue` | N/A | Uses its own `sendHandler`; bypasses this endpoint. |

The modal grows:

- A new optional prop `templateMode?: 'branded' | 'plain'` (default `'branded'`).
- A small inline indicator strip at the top: *"Plain email — body + your signature, no club template"* when plain, *"Branded email — wrapped in your club template"* when branded.
- Passes `template_mode: props.templateMode` on the bulkEmail POST.

The api-client resource grows an optional field on `BulkEmailInput`:

```ts
export interface BulkEmailInput {
  subject: string
  body_html: string
  recipients: BulkEmailRecipients
  /** Brief 131 — `"plain"` skips the club header/footer wrap and
   *  sends body_html as-is. Defaults to `"branded"` server-side. */
  template_mode?: 'branded' | 'plain'
}
```

---

## 9. Verification

```bash
BULK=https://… # BULK_EMAIL_BASE from packages/api-client/src/config.ts
TOKEN=<admin JWT for a club you own>
CLUB=5

# 1. Legacy call — no template_mode. Still branded, same output as today.
curl -s -X POST "$BULK/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"subject":"Legacy test","body_html":"<p>Hello</p>","recipients":{"mode":"ids","user_ids":[812]}}' | jq
# Expect: 200, sent_count: 1. Recipient sees branded wrap.

# 2. Explicit branded — same as (1).
curl -s -X POST "$BULK/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"subject":"Branded test","body_html":"<p>Hello</p>","recipients":{"mode":"ids","user_ids":[812]},"template_mode":"branded"}' | jq
# Expect: 200. Recipient sees branded wrap.

# 3. Plain — the new path.
curl -s -X POST "$BULK/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"subject":"Plain test","body_html":"<p>Yes, see you Thursday.</p>","recipients":{"mode":"ids","user_ids":[812]},"template_mode":"plain"}' | jq
# Expect: 200. Recipient sees body + signature only — no logo header, no
# address footer, no preheader div.

# 4. Validation.
curl -s -X POST "$BULK/clubs/$CLUB/members/bulk-email" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d '{"subject":"Bad","body_html":"<p>X</p>","recipients":{"mode":"ids","user_ids":[812]},"template_mode":"minimalist"}' | jq
# Expect: 400 { "code": "bad_template_mode" }.

# 5. Audit column.
# Check bulk_email_batches for the three rows above and confirm
# template_mode is "branded", "branded", "plain" respectively.
```

---

## 10. Non-goals

- **No per-recipient mode.** One email = one mode. A loop of
  per-recipient template choices isn't on the table.
- **No "preview as plain" affordance in the brief 45 editor.** The
  template editor keeps previewing branded only; plain mode doesn't
  need previewing (it's the body as-is).
- **No "mark all one-to-one emails as plain" migration.** Past
  emails stay as they were sent.
- **No new SES configuration set.** Plain mode uses the same SES
  identity + sending reputation as branded.
- **No change to the signature stitching.** The admin's personal
  signature is already appended client-side (via
  `useEmailSignatures` + `stitchSignature`) before the body hits
  the server. That continues to work in both modes.

---

## 11. Acceptance criteria

- [ ] `POST /clubs/:id/members/bulk-email` accepts `template_mode` as an optional field.
- [ ] Omitting `template_mode` → request behaves identically to today (branded).
- [ ] `template_mode: "branded"` → request behaves identically to today.
- [ ] `template_mode: "plain"` → outbound email contains `body_html` only (no `email_header_html`, no `email_footer_html`, no preheader div).
- [ ] Tokens in `subject` + `body_html` still substitute in both modes.
- [ ] Any value other than those two → `400 bad_template_mode`.
- [ ] `bulk_email_batches.template_mode` column populated per request.
- [ ] `X-Torny-Template-Mode` outbound SES header set on both modes.

---

## 12. Priority

- **P0 ship-together** — §2 field + §5 schema + §7 error code. One commit on the handler + one migration. No new routes.
- **P1** — nothing. Analytics on template-mode mix is a separate reporting ask.

---

## 13. Open questions — all closable before scoping

1. **Keep `List-Unsubscribe` on plain sends?** §4 says yes. Reconsider only if a club complains.
2. **Add `plain` as a template-editor preview mode?** §10 says no. Revisit if it comes up.
3. **Rate-limit plain mode differently?** No. Same quota as branded. Prevents a shortcut around campaign throttles.

---

## 14. Related briefs

- Brief 45 (email templates) — the wrap step this gates. Required prereq.
- Brief 46 (email flavour overrides) — per-flavour template picking. This brief sits one layer above — mode wins over flavour.
- Brief 100 (per-club inbox) — the member-record UI that drives the "plain" case.
- Brief 101 (email threading / conversation view) — the mailbox-style replies this unlocks. Plain-mode replies will thread naturally once brief 101 ships.
- Brief 104 (member-comm notification deep link) — unrelated routing, mentioned because it's the nearest neighbour in `/docs/backend-briefs/`.

---

## 15. Contact

Nev on `#torny-eng`. FE lands the day after backend ships — the
`templateMode` prop on `SendEmailModal` and the `template_mode`
field on `BulkEmailInput` are both reviewed and ready to go.
