# Brief 161 — Custom hostname Error 1014 at Cloudflare edge

**Scope:** fix the `POST /clubs/:cid/custom-hostnames` handler so the
hostname is actually claimed on Cloudflare's edge (SSL for SaaS /
Custom Hostnames). Today the handler inserts the DB row but the edge
returns **Error 1014 — CNAME Cross-User Banned** when the correct
CNAME is pointed at `sites.torny.pro`.

**Related briefs:**
- brief 99 / 160 — the endpoints + DB side-effect. Those pieces work.
- brief 162 (hypothetical) — the follow-up if we need to flip the
  entire architecture from Pages Custom Domain to SSL-for-SaaS.

---

## 1. End-to-end test result

Live repro today (2026-12-09) against Naenae BC (`club_id = 5`):

1. **CRM POST** → `POST /clubs/5/custom-hostnames` with
   `{ "hostname": "www.kapitiisland.co" }`. Backend returns 201 + row
   `id: 2, ssl_status: pending`, with `dns_instructions.target =
   "sites.torny.pro"`.
2. **DNS** — admin added `www.kapitiisland.co CNAME sites.torny.pro`
   at their Cloudflare DNS, proxy OFF (grey cloud). DoH confirms
   the CNAME is live:
   ```
   www.kapitiisland.co. 174 IN CNAME sites.torny.pro.
   ```
3. **Visit the URL** → `curl -I https://www.kapitiisland.co/` →
   **HTTP 403** with `CF-RAY: o6728b…` and the page body
   *"CNAME Cross-User Banned"* (Cloudflare Error 1014).
4. **Backend verify** → `POST /clubs/5/custom-hostnames/2/verify`
   still returns `ssl_status: pending`,
   `cloudflare_status: pending`, `verified_at: null` — the
   backend's view of the upstream state is stuck at pending too.

Waited > 10 minutes after DNS propagation. State unchanged.

---

## 2. What Error 1014 actually means

> **CNAME Cross-User Banned.** Cloudflare detected a CNAME from one
> customer's DNS pointing at another customer's hostname. The target
> customer has not registered this hostname as a Custom Hostname
> (SSL for SaaS). Traffic is refused at the edge to prevent
> cross-account hijacking.

`sites.torny.pro` is on **our** Cloudflare account. For
`www.kapitiisland.co` (on the user's Cloudflare account) to CNAME to
it without 1014, our account must either:

- **(a)** have `www.kapitiisland.co` registered as a **Custom
  Hostname** in the zone that owns `sites.torny.pro` (via the SSL
  for SaaS API: `POST /zones/:zone_id/custom_hostnames`), or
- **(b)** have the end customer's domain delegated directly to
  Cloudflare Pages via its Custom Domains feature — which requires
  DNS control, and doesn't match our "customer keeps their
  registrar" product model.

Right now, neither (a) nor (b) is happening. The backend is writing
a row in `club_custom_hostnames` and (presumably) calling *some*
Cloudflare API, but the hostname is not visible in Cloudflare's
edge SaaS lookup table — hence 1014.

---

## 3. Suspected cause

Brief 99 §3.2 step 3 says:

> Call Cloudflare Pages **Add Custom Domain** API — `POST /accounts/{acct}/pages/projects/torny-crm-websites/domains` with `{ name: hostname }`.

**That's the wrong API for this use case.** Pages Custom Domains
work when the admin's domain is delegated to Cloudflare DNS on our
account — they let us serve traffic for domains WE control. For
third-party domains that CNAME into our zone (customer-keeps-DNS
model), the correct API is **SSL for SaaS Custom Hostnames**:

```
POST /zones/{zone_of_sites_torny_pro}/custom_hostnames
{
    "hostname": "www.kapitiisland.co",
    "ssl": {
        "method":    "http",     // or "txt" for DNS-based validation
        "type":      "dv",       // domain validation, free
        "settings":  { "min_tls_version": "1.2" }
    }
}
```

After this call:
- Cloudflare's edge recognises `www.kapitiisland.co` as a claimed
  Custom Hostname on the `sites.torny.pro` zone.
- Error 1014 goes away.
- Cloudflare provisions a Universal SSL cert via Let's Encrypt /
  Google Trust Services as soon as the CNAME resolves correctly.
- A `GET /zones/.../custom_hostnames/:id` call returns the
  verification state the `verify` endpoint should surface.

---

## 4. What the fix looks like

### 4.1 Prereqs

- **SSL for SaaS must be enabled** on the Cloudflare zone that
  owns `sites.torny.pro`. This is a Pro+ feature (requires either
  Pro + SSL for SaaS addon or Business+ which includes it). Confirm
  the Torny Cloudflare account has it. If not, upgrading the zone
  is step 0.
- The Pages project itself doesn't need changes — we're routing via
  the zone, not the Pages Custom Domain system. (Traffic still
  terminates at the Pages project because `sites.torny.pro` is a
  Pages Custom Domain on our zone.)

### 4.2 Handler changes

`POST /clubs/:cid/custom-hostnames`:

1. Validate hostname (unchanged).
2. **Replace** the Pages Custom Domain call with:
   ```
   POST https://api.cloudflare.com/client/v4/zones/{ZONE_ID_SITES_TORNY_PRO}/custom_hostnames
   Authorization: Bearer <CLOUDFLARE_API_TOKEN>
   Content-Type: application/json
   { "hostname": "<admin's hostname>",
     "ssl": { "method": "http", "type": "dv" } }
   ```
3. Store the returned Cloudflare `custom_hostname.id` on the row —
   needed for `verify` and `delete` round-trips.
4. Everything else (DB row insert, `clubs_data.custom_hosts`
   append, dns_instructions response) stays the same. The
   `dns_instructions.target` stays `"sites.torny.pro"` — the admin's
   CNAME target is unchanged.

`POST /:id/verify`:

- `GET /zones/.../custom_hostnames/:cloudflare_id` → read
  `status` (`active` / `pending_validation` / `pending_issuance`
  / `pending_deployment`) and `ssl.status`.
- Map to our `ssl_status` enum:
  - `active` + `ssl.status === "active"` → `issued`
  - any other pending state → `pending`
  - `blocked` / `moved` → `failed`

`DELETE /:id`:

- `DELETE /zones/.../custom_hostnames/:cloudflare_id` before
  deleting the DB row. Treat 404 as success (already gone).

### 4.3 Error handling

Cloudflare's SaaS API can return:
- 409 — hostname already registered on this zone → treat as success,
  look up the existing row and return it.
- 422 — hostname blocked (profanity / CNAME to another SaaS vendor's
  zone) → map to our `provision_failed` with a message hinting at
  the cause.
- 400 — bad hostname → `hostname_invalid`.

Surface these as the same code set our FE already handles (brief
99 §3.2).

---

## 5. Verification

Against Naenae's existing test row (`www.kapitiisland.co`,
`id: 2`):

- [ ] After deploy, `POST /clubs/5/custom-hostnames/2/verify` → either
      flips to `issued` directly (if Cloudflare picks up the existing
      CNAME immediately) or stays `pending` until the SSL-for-SaaS
      API is called. If the latter, we may need a one-shot
      backfill script to re-call the API for existing rows.
- [ ] `https://www.kapitiisland.co` → 200 with Naenae's public site
      rendered. (Tenant middleware already reads
      `clubs_data.custom_hosts` — once SSL is live, the site serves.)
- [ ] `GET /clubs/5/custom-hostnames` → returns the row with
      `ssl_status: issued`, `verified_at` populated.
- [ ] `DELETE /clubs/5/custom-hostnames/2` → 200 + Cloudflare edge
      stops recognising the hostname + DB row + `custom_hosts`
      entry removed.

A fresh end-to-end test with a *new* hostname (e.g. `test.yourclub.nz`)
should go from register → add CNAME → wait < 2 min → `issued`
without any manual intervention.

---

## 6. Non-goals

- **Not changing** the FE. The customHostnames resource,
  WebsiteSettingsPanel wiring, and error-code mapping all work as
  typed; the fix is server-side.
- **Not changing** `dns_instructions.target` — admins still CNAME to
  `sites.torny.pro`.
- **Not changing** the DB schema or the `clubs_data.custom_hosts`
  side-effect.

---

## 7. If SSL for SaaS isn't available on the plan

Fallback: use **Cloudflare for SaaS CNAME Setup with validation
TXT records**. The admin adds TWO records — the CNAME + a one-time
`_cf-custom-hostname.<their-domain>` TXT for ownership verification.
Slightly uglier UX (two records instead of one), but works without
SSL for SaaS. Can be scoped into a brief 162 if SSL for SaaS isn't
on the current Cloudflare plan.
