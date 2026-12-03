# Brief 142 — Claim-your-roster-entry on signup

> **STATUS — SHIPPED** (handler + utility live; migration 183 applied
> at migration time).
>
> When an admin bulk-imports a member roster, every entry lands as a
> **stub `users` row** with `user_type='club_member'` + `passwordHash=NULL`.
> These aren't Torny app users — they're CRM-side roster entries.
>
> The signup flow now **claims** these stubs when the real person
> shows up. If someone signs up with an email that matches an existing
> stub, we upgrade the stub in place (set the password, bump user_type
> to `player` / `organiser`, flip `profile_completed`) instead of
> returning `409 "Email already registered"`.
>
> **FE visible change** is small but real:
> - `POST /register` now sometimes returns **`200` with
>   `promoted_from: 'club_member'`** instead of the usual `201`.
> - `POST /public/signup` response shape unchanged — the promotion is
>   invisible to the caller.
> - `409` still fires when the email belongs to a real account (someone
>   who already finished signup).

**Scope touched:**
- Migration 183 — `user_type` enum extended with `'club_member'`.
- `src/handlers/utils/promote-club-member.js` — shared helper used by three callers.
- `src/handlers/register-user/index.js` — player signup (mobile + CRM).
- `src/handlers/public-signup/index.js` — Torny OS org signup.
- `src/handlers/accept-team-invite/*` — team-invite acceptance path (also uses the helper).

---

## 1. Why this exists

Pre-CRM, every row in `users` was either a mobile-app player, a club
organiser, or a platform admin. CRM bulk imports changed that: a club
admin pastes 300 member names + emails from their old spreadsheet, and
each one becomes a `users` row even though those people have never
touched Torny.

**Two bad outcomes we're fixing:**
1. Real humans would hit `409 "Email already registered"` when they
   later signed up, because their club had added them — and would
   bounce off the signup page confused. Now they walk in and the stub
   becomes their real account.
2. Player feeds / discovery were showing roster entries as "players",
   padding the counts with no-ops. The `user_type='club_member'` tag
   separates "person with a Torny account" from "person a club has on
   file".

---

## 2. Response changes — `POST /register`

**Base URL unchanged** — SAM API (`ieg3lhlyy0...`). Same as every
other call from the mobile app + CRM signup form.

### 2.1 Fresh signup — unchanged

```
HTTP 201
{ "status": "success", "message": "User registered successfully" }
```

Same as pre-142. Fires when the email has never been seen by Torny
at all.

### 2.2 Claimed stub — NEW

```
HTTP 200
{
  "status": "success",
  "message": "Registration successful (claimed existing roster entry)",
  "user_id": 4812,
  "promoted_from": "club_member"
}
```

Fires when the email matches an existing stub (`user_type='club_member'`
+ `passwordHash IS NULL`). The stub is upgraded in place:

- `user_type` → `'player'`
- `passwordHash` → the submitted password (bcrypted)
- `email_notifications_enabled` → `1`
- `profile_completed` → `1`
- `token_version` → bumped (invalidates any outstanding invite JWTs)
- `name` / `phone` / `address` → patched when provided

The `user_id` is **existing** — any `club_members` roster rows + any
invited-but-unaccepted team invites already pointing at this user remain
valid. They just now belong to a real logged-in human.

### 2.3 Real conflict — unchanged

```
HTTP 409
{ "status": "error", "message": "Email already registered" }
```

Still fires when the email belongs to a **real** account — i.e. an
existing row with a non-null `passwordHash` OR any `user_type` other
than `club_member`.

### 2.4 Status-code recommendation

Treat both `200` and `201` as success. The simplest check:

```ts
if (res.status >= 200 && res.status < 300) {
  const body = await res.json()
  if (body.promoted_from === 'club_member') {
    // Nice touch — see §4.1
  }
  // Proceed to logged-in state as normal.
}
```

If your current signup code strictly matches `res.status === 201`,
update that check or you'll treat a successful stub-claim as a failure.

---

## 3. Response changes — `POST /public/signup`

**Response shape unchanged.** The promotion happens inside the signup
transaction; the stub's existing `user.id` just gets reused. The
`user_id` in the response may now refer to a pre-existing (promoted)
user row rather than a freshly-inserted one, but the FE has no way
to tell and shouldn't care.

- `201 success` — unchanged shape.
- `409` — unchanged behaviour (still fires on real-account conflict).
- JWT minted post-signup carries the promoted user's id — login state
  is immediately correct.

**No FE changes needed on this endpoint.** You could optionally probe
`/me/clubs` after signup to greet the new org owner with "you were
already on 3 club rosters — they'll show up in your dashboard", but
that's cosmetic.

---

## 4. FE suggestions

### 4.1 Welcome copy on claim

When `promoted_from: 'club_member'` is present, consider a different
welcome message:

> **Welcome back — you were already on one or more club rosters.** We've
> linked your new account to them. They'll show up on your dashboard
> once you're signed in.

This replaces the usual fresh "Welcome to Torny!" copy for people who
were added by a club admin before they signed up. Small UX touch,
large emotional payoff.

### 4.2 After signup — fetch club memberships

Whether promoted or fresh, the FE already calls `/me` or similar to
hydrate the signed-in state. For promoted users, that call will now
return the clubs they were added to. No endpoint change — the
underlying `club_members` rows were always there pointing at the
stub's id.

### 4.3 Email-already-registered copy

`409` still means "there's a real account with this email". If the
user insists they never signed up, they can hit "forgot password"
(brief 131's successor — the SES-based reset shipped earlier). Don't
offer a "claim my roster entry" button — the backend already did that
automatically if it was applicable.

---

## 5. Verification

```bash
SAM=https://ieg3lhlyy0.execute-api.ap-southeast-2.amazonaws.com/Prod

# 1. Create a stub. Easiest: have a club admin bulk-import
# "test-stub@example.com" via the Members → Import CSV flow.

# 2. Try to sign up with that email.
curl -s -X POST "$SAM/register" \
    -H "Content-Type: application/json" \
    -d '{"name":"Test User","email":"test-stub@example.com","password":"a-strong-password-here"}' \
    -w "\nHTTP %{http_code}\n" | jq
# Expect: HTTP 200 + promoted_from: "club_member".

# 3. Try again — now it's a real account.
curl -s -X POST "$SAM/register" \
    -H "Content-Type: application/json" \
    -d '{"name":"Test User","email":"test-stub@example.com","password":"another-password"}' \
    -w "\nHTTP %{http_code}\n" | jq
# Expect: HTTP 409 + "Email already registered".

# 4. Fresh signup still works.
curl -s -X POST "$SAM/register" \
    -H "Content-Type: application/json" \
    -d '{"name":"Fresh User","email":"never-seen-before@example.com","password":"a-strong-password-here"}' \
    -w "\nHTTP %{http_code}\n" | jq
# Expect: HTTP 201 + "User registered successfully". No promoted_from field.
```

---

## 6. Non-goals / what you will NOT get

- **No "merge accounts" flow.** If a user has both a real Torny account
  AND a stub on some club's roster (different casings / emails,
  somehow), we don't automatically merge them. Lower risk + complex
  edge cases — out of scope.
- **No notification that "a club has added you".** When an admin
  imports a roster, affected people don't get an email. If product
  wants that, it's a separate brief (likely tied to invite flows).
- **No read endpoint for "which stubs match this email".** The claim
  is automatic; nothing to query.
- **No change to login behaviour.** A stub can't log in (no
  `passwordHash`). Only signup can promote it.

---

## 7. Related briefs

- Brief 09 (bulk member import) — the import flow that creates stubs.
- Brief 76 (member_imports table + stubs) — infra behind the roster
  import.
- Brief 95 (invite accept-with-stub-password) — accept-team-invite
  already handled the password-stub case; brief 142 generalises it
  to self-service signup too.
- Brief 131 (SES password reset) — the recovery path if someone is
  confused by `409 Email already registered`.

---

## 8. Contact

Nev on `#torny-eng`. The whole change is three lines in the SAM
response plus a tiny welcome-copy swap on the FE. Low risk, very
owner-friendly outcome.
