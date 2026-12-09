# Brief 160 — Custom domain automation (brief 99 renewal + current state)

**Scope:** short-form "please prioritize" pointer at **brief 99**, the
full custom-domain spec (334 lines, 4 endpoints) that was agreed
weeks ago and is still unshipped. Nothing architecturally new here —
this brief just documents the current admin pain, what the FE now
has ready to use, and the exact backend surface area still waiting
(unchanged from brief 99 §3).

**Full spec:** `docs/backend-briefs/99-custom-domain-enablement.md`.
Read that for behaviour. This brief is the shipping checklist.

---

## 1. Admin pain today

Trying to point `naenaebowls.nz` at `naenae-bowling-club.torny.pro`:

- The CRM's **Settings → Custom domain** card accepts the hostname
  and shows a correct `torny-crm-websites.pages.dev` CNAME value.
- The admin adds the CNAME at their registrar. DNS propagates.
- **Result**: 404 at Cloudflare's edge forever. The hostname was
  never registered on the Pages project. No SSL cert gets issued.
- The admin's hostname is stored in **localStorage only** — nothing
  persists to `clubs_data.custom_hosts`, so even if Cloudflare DID
  serve it, `apps/club-sites/server/utils/tornyApi.ts:resolveClubForHost`
  wouldn't resolve it to the Naenae club.

In short: the FE pretends the setup works; the plumbing stops
one step short end-to-end.

---

## 2. What the FE has ready to swap in

Shipped today ahead of the backend landing:

- `packages/api-client/src/resources/customHostnames.ts` — four
  endpoint wrappers matching brief 99 §3 exactly: `list`, `create`,
  `verify`, `remove`. Types mirror the response shapes in §3.1–§3.4.
- Exports wired on `@torny/api-client`: `customHostnames.list(cid)`,
  `customHostnames.create(cid, { hostname })`, etc.
- `WebsiteSettingsPanel.vue`'s DNS instructions block already
  defaults to the single `www` CNAME per brief 99 §4.2 (apex option
  behind an "advanced" disclosure).

The only pieces the FE is still missing are the three call sites —
and they're inert one-liners once the endpoints exist:

```ts
// On save
const row = await customHostnames.create(clubId, { hostname })

// On "Check DNS"
const next = await customHostnames.verify(clubId, row.id)

// On remove
await customHostnames.remove(clubId, row.id)
```

No backend-shape surprises — the resource was typed against your
spec, not reverse-engineered.

---

## 3. Backend endpoints still waiting (brief 99 §3 — unchanged)

Full detail in brief 99. Repeating the surface here for a quick
scoping check:

| Method | Path | Owner-only | Behaviour |
|---|---|---|---|
| `GET` | `/clubs/:cid/custom-hostnames` | ✓ | Returns the club's current list from `club_custom_hostnames`. |
| `POST` | `/clubs/:cid/custom-hostnames` | ✓ | Validates hostname, calls Cloudflare Pages Add Custom Domain API, inserts row with `ssl_status: pending`, returns `{ id, hostname, ssl_status, dns_instructions }`. |
| `POST` | `/clubs/:cid/custom-hostnames/:id/verify` | ✓ | Calls Cloudflare Pages Get Domain API, updates `ssl_status` + `verified_at`, returns the fresh row. |
| `DELETE` | `/clubs/:cid/custom-hostnames/:id` | ✓ | Removes from Pages project + deletes row. Idempotent. |

All four live on the **Venue API host** (not CRM API) per brief 99 §5
— CFN resource-cap workaround, has no FE consequence.

Error codes expected on POST (brief 99 §3.2): `hostname_required`,
`hostname_invalid`, `hostname_reserved`, `hostname_taken`,
`provision_failed`, `forbidden`, `not_found`.

---

## 4. Side-effect the backend MUST write

When a hostname is created (POST success) the backend must
**also** append it to `clubs_data.custom_hosts` for the owning club.

Why: `apps/club-sites/server/utils/tornyApi.ts:resolveClubForHost`
walks a list of hosts owned by each club to map a `Host` header to a
`clubId`. Without the column being written, the hostname serves
with SSL but 404s in the Nuxt app because the tenant middleware
can't find the matching club.

The `club_custom_hostnames` join table (brief 99 §3.2 step 4) is
the source of truth for the admin UI; the `clubs_data.custom_hosts`
array is the fast-path for tenant resolution. Both must be written
in the same transaction.

---

## 5. Public-facing DNS instructions the admin will see

Once the backend lands, the FE will render the response's
`dns_instructions` block verbatim (it's backend-authoritative so a
future target rename doesn't require an FE deploy).

Current default shown to the admin (click **"I want to use the
apex instead"** to switch):

> **Add this DNS record at your registrar (GoDaddy, Namecheap, Cloudflare, etc.):**
>
> | Type | Host | Target |
> |---|---|---|
> | CNAME | `www` | `torny-crm-websites.pages.dev` |
>
> **Proxy setting:** DNS only (grey cloud in Cloudflare; "DNS" at most registrars). Orange-cloud / proxied CNAME to pages.dev causes a loop.
>
> *Using the apex (`naenaebowls.nz`) instead of `www.naenaebowls.nz`? CNAME at the apex only works on Cloudflare DNS (CNAME flattening). GoDaddy / Namecheap / most others need an ALIAS / ANAME record, or a registrar-level redirect from apex → www.*

---

## 6. Non-goals (same as brief 99 §7)

- **No wildcard SSL / SAN certs.** One hostname = one Pages custom
  domain = one SNI cert.
- **No CAA record validation.** Cloudflare's "add domain" call
  surfaces this itself via `provision_failed`.
- **No Punycode handling.** FE validates ASCII only; non-ASCII
  hostnames are a future brief.
- **No club → registrar OAuth.** Admins add the CNAME themselves;
  Torny never touches the customer's DNS provider.

---

## 7. Pass criteria

After the backend lands:

- [ ] `POST /clubs/5/custom-hostnames` with `{ "hostname": "www.naenaebowls.nz" }`
      returns 201 and inserts a row in `club_custom_hostnames`.
- [ ] The same POST appends `www.naenaebowls.nz` to
      `clubs_data.custom_hosts` for club 5.
- [ ] Cloudflare Pages dashboard shows `www.naenaebowls.nz` listed
      under the `torny-crm-websites` project's Custom domains.
- [ ] Once DNS propagates, `POST .../:id/verify` returns
      `ssl_status: active`.
- [ ] `https://www.naenaebowls.nz` serves the Naenae public site
      with a valid cert and the tenant middleware resolves to
      `clubs_data.id = 5`.
- [ ] `DELETE .../:id` removes both the Pages mapping and the row,
      and the hostname 404s on next request.
