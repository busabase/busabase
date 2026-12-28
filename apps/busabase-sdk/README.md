# busabase-sdk

Typed TypeScript / JavaScript SDK for the [Busabase](https://busabase.com) OpenAPI REST API. Talks to a local or remote `busabase server`, or to Busabase Cloud.

It's the programmatic sibling of [`busabase-cli`](../busabase-cli): same connection model (server root, optional Agent key, optional space), but shipped as an importable, fully-typed library instead of a command-line tool.

## Install

```bash
npm install busabase-sdk
# or: pnpm add busabase-sdk / yarn add busabase-sdk
```

Requires Node.js ≥ 20. Ships ESM with bundled type declarations. `zod` and `@orpc/*` are the only runtime dependencies.

## Quick start

```ts
import { Busabase } from "busabase-sdk";

const bb = new Busabase({
  baseUrl: "http://localhost:15419", // or omit for Busabase Cloud
  apiKey: process.env.BUSABASE_API_KEY, // cloud only; a local OSS server is open
});

await bb.health(); // { status, timestamp }

const bases = await bb.bases.list();
const record = await bb.records.get({ recordId });
const cr = await bb.changeRequests.merge({ changeRequestId });
```

Every constructor field is optional and falls back to an environment variable:

| Option    | Env var              | Default                    |
| --------- | -------------------- | -------------------------- |
| `baseUrl` | `BUSABASE_BASE_URL`  | `https://busabase.com`     |
| `apiKey`  | `BUSABASE_API_KEY`   | — (none; local is open)    |
| `spaceId` | `BUSABASE_SPACE_ID`  | no header; multi-space Cloud calls require one |

The same variables with a `VIKABASE_` prefix also work. The `BUSABASE_*` set is used first. When none of it is set, a `VIKABASE_*` set is used as a whole, provided it includes `VIKABASE_BASE_URL`. The two sets are never mixed, so a key only goes to its own server.

`baseUrl` accepts either the server root (`http://host`) or the full API path (`http://host/api/v1`) — the `/api/v1` suffix is normalized away.

## Local AirApp OAuth

Local Hono apps can connect without asking the user to run the CLI or paste an Agent key. Start a PKCE authorization request, validate the callback, exchange the code, then register the returned token set in the local Busabase credential directory:

```ts
import {
  createBusabaseOAuthRequest,
  exchangeBusabaseOAuthCode,
  parseBusabaseOAuthCallback,
} from "busabase-sdk/oauth";
import { storeBusabaseAirAppOAuthCredential } from "busabase-sdk/oauth-node";

const request = await createBusabaseOAuthRequest({
  baseUrl: "https://busabase.com",
  redirectUri: "http://127.0.0.1:3107/auth/callback",
});

// Keep request.codeVerifier and request.state in the Hono server, then redirect
// the browser to request.authorizeUrl.
const code = parseBusabaseOAuthCallback(callbackUrl, request);
const tokenSet = await exchangeBusabaseOAuthCode(request, code);
storeBusabaseAirAppOAuthCredential({
  appId: "kelly-invest-stock",
  baseUrl: request.baseUrl,
  tokenSet,
});
```

The Node-only helper writes `~/.busabase/airapps/<app-id>.json` with an owner-only directory and file (`0700`/`0600`). Use `getBusabaseAirAppAccessToken()` inside Hono when proxying `/api/v1`; it refreshes and persists the token set when needed. Use `revokeBusabaseAirAppOAuthCredential()` on logout. The browser must never receive the `bso_` access token, `bsr_` refresh token, or PKCE verifier through JavaScript-visible storage. This local AirApp registration is separate from the CLI's active `~/.busabase/.env` profile.

## Building an AirApp

Three entry points cover what every AirApp needs before it can show its first screen. Use them instead of reimplementing any part — the rules they encode (which server, whose Space, whose Folder) are a security boundary, not app preferences.

### `busabase-sdk/airapp-node` — the local gateway (server)

`createBusabaseAirAppLocalGateway()` owns the whole standalone-run boundary: the pending PKCE request, credential rotation, auth verification, validated Space persistence, logout, and the `/api/v1` proxy. Do not copy those mechanics into each app.

```ts
import { createBusabaseAirAppLocalGateway } from "busabase-sdk/airapp-node";

const gateway = createBusabaseAirAppLocalGateway({ appId: "kelly-crm", successPath: "/#/overview" });

app.get("/auth/status", (c) => gateway.statusResponse(c.req.raw));
app.post("/auth/start", (c) => gateway.start(c.req.raw));
app.get("/auth/callback", (c) => gateway.callback(c.req.raw));
app.post("/auth/space", (c) => gateway.selectSpace(c.req.raw));
app.post("/auth/logout", (c) => gateway.logout(c.req.raw));
app.all("/api/v1/*", (c) => gateway.proxy(c.req.raw));
```

`proxy()` always sets `x-busabase-space` from its own validated selection and ignores any such header on the incoming request, so a page cannot talk the gateway into reading another Space.

### `busabase-sdk/airapp` — resource provisioning (isomorphic)

Declare the Folder and Bases the app needs; the SDK claims or creates them as one idempotent ChangeRequest.

```ts
import { inspectProvisionedResources, provisionDeclaredResources } from "busabase-sdk/airapp";

const config = {
  appId: "kelly-crm",
  appName: "Kelly CRM",
  schemaVersion: 1,
  folder: { slug: "kelly-crm", name: "Kelly CRM", description: "CRM workspace" },
  bases: [{ key: "contacts", slug: "kelly-crm-contacts-v1", name: "Contacts", fields: [/* … */] }],
};

let resources = await inspectProvisionedResources(client, config);
if (!resources.folder || resources.missing.length) {
  resources = await provisionDeclaredResources(client, config);
}
```

An app that ships its own AirApp node inside the Folder declares it too — `airApp: { slug, name, resourceKey }`. It is published, not provisioned, so it is never created here; declaring it is what lets it be stamped, and what stops it from reading as an unattributable stranger that blocks a legacy claim.

**An app owns a node only if it stamped it.** Ownership lives in `node.metadata` as `{ appId, resourceKey, schemaVersion }`. An unstamped node is adopted only when its slug, name, description, and full field list still match the declaration exactly; anything else raises `SETUP_CONFLICT` and nothing is mutated. A `schemaVersion` bump re-stamps in place — it never recreates a Base, so data survives. Concurrent callers on the same client share one in-flight submission.

**Bases evolve by appending fields.** A live Base whose fields are a strict *prefix* of the declaration is an older schema of yours: the missing suffix is added, one approval-gated `bases.fieldChangeRequest` per field, and anything left unapproved surfaces as `SETUP_PENDING` naming the requests. A field renamed, retyped, reordered, or removed is not an upgrade this can reason about, so it refuses rather than guessing which shape is right.

**It finds the install it is running from, not a Folder that happens to have the declared slug.** A Template Center install puts the app in a Folder with a generated slug (`f-<uuid>`), prefixes its Bases with it, renames a Drive or AirApp whose slug is taken, and lets one Space hold several copies of the same template. So, in a browser, the SDK first asks the app's own server which AirApp node is running (`detectAirAppRuntime().nodeId`, from the `BUSABASE_AIRAPP_NODE_ID` Busabase injects) and resolves that node's parent Folder — when both are stamped as this `appId` — and inside it matches each Base by its stamp before its slug. Only when that anchor is missing (a standalone run, an older Busabase, a legacy unstamped install) does it fall back to looking the Folder up by `folder.slug`. Pass `airAppNodeId` to supply the node id yourself (a Node script), or `null` to skip the anchor; a pinned `folder.nodeId` still wins over both. The resolved `folder.slug` and each Base's `slug` are the ones the nodes really have.

Failures are an `AirAppSetupError` carrying a `code`: `SETUP_REQUIRED` (offer to initialize), `SETUP_PENDING` (submitted, awaiting approval — the permission model working as designed), `SETUP_CONFLICT`, `SETUP_PERMISSION`, `SCHEMA_INCOMPLETE`. `message` keeps the `"CODE: detail"` shape so code that parses the prefix keeps working.

### `busabase-sdk/airapp` — where am I running? (browser)

The app's own server answers at `__airapp/runtime` (build the body with `describeBusabaseAirAppRuntime()` from `busabase-sdk/airapp-node`); `detectAirAppRuntime()` asks it.

```js
// app/js/runtime.js
import { detectAirAppRuntime, shouldUseLocalAirAppGateway } from "../vendor/busabase-airapp.js";

export const runtime = await detectAirAppRuntime(); // { runtime, hosted, devProxy, determined, nodeId }
export const shouldUseLocalGateway = () => shouldUseLocalAirAppGateway(runtime);
```

It never rejects. The probe uses the relative path (a leading slash 404s under the Local Node sub-path), accepts only a JSON content-type (a hosted catch-all can answer 200 with HTML), gives up after 3 s, and takes `hosted` from the server's own boolean — never from a list of engine names. Anything else resolves to `unknown` (`hosted: false, determined: false`), and `shouldUseLocalAirAppGateway` shows the connect gate for it: an unnecessary gate is closed by the operator, a missing one strands them. The answer is shared page-wide, so the gate, the provider and a settings panel can each ask without three round trips. Never classify the runtime from the URL.

### `busabase-sdk/airapp` — reading and writing records (browser)

`createAirAppRecords(client, { appId })` binds the record plumbing every provider used to copy:

```js
import { airAppWriteMessage, createAirAppRecords } from "../vendor/busabase-airapp.js";

const records = createAirAppRecords(createRuntimeClient(), { appId: "busa-crm" });

// One page per call — the next page is the next user action.
const { records: rows, nextCursor } = await records.readPage({ baseId, limit: base.readLimit, cursor });
rows[0].fields; // the record's current values by slug, already out of headCommit

// Exact match on one field; null when there is none.
const deal = await records.findRecord({ baseId, fieldSlug: "deal-id", valueText: "deal-42" });

// Update the match against the head it just read, or create it.
const outcome = await records.upsert({
  baseId,
  fieldSlug: "followup-id",
  valueText: "fu-7",
  fields: { "followup-id": "fu-7", status: "approved" },
  message: "Approve follow-up fu-7",
});
outcome; // { status: "saved" | "queued", recordId?, changeRequestId?, action: "create" | "update", response }
notice = airAppWriteMessage(outcome, { locale });
```

`createRecord` and `updateRecord` are there too, for the apps that only ever do one of the two. **None of them passes `autoMerge`.** A person's write follows their own permission: Busabase merges it for someone with write access and opens a ChangeRequest for someone without. Both are correct; the outcome says which happened, and the app says so instead of assuming either. Per-app rules — which procedures the app allows itself, how a record maps onto its own row shape, how its keys are spelled — stay in the app; pass `fields` keyed by the Base's slugs.

`toAirAppWriteOutcome(response)` normalizes any write response the same way, including the bulk endpoints (`bases.createBulkChangeRequest` / `createBulkUpdateChangeRequest`), whose merged ChangeRequest lists every record in `recordIds`. Queued means `materialized: false` or `status: "in_review"`, and a ChangeRequest that did not merge is never reported as saved. `isAirAppWriteQueued(response)` is the bare predicate.

`airAppWriteMessage(outcome, { locale, messages })` returns the sentence to show — "Saved." or "Sent for review. You don't have write access here, so this waits until someone who does approves it." — in `en`, `zh-CN`, `zh-TW` and `ja` (other locales fall back to `en`). Pass `messages: { saved, queued }` to use the app's own wording.

### `busabase-sdk/airapp-check` — the contract as rules

`checkAirApp(sources)` returns findings; `busabase-cli check` runs it on every AirApp in a package. `airapp/forced-review` fails any `autoMerge` in the app's own code that is not a literal `true` — an explicit `false`, a value worked out at runtime, or a variable passed through. Comments and strings never match, and vendored bundles, tests and `scripts/` are not scanned. When a write genuinely needs a second person before it goes out, say why on the line or the line above:

```js
autoMerge: false, // allow-forced-review: drafts an outgoing contract that legal must approve
```

Pass `appSources` (every file, path relative to the app) to get `path:line` in each finding; without it the rule scans `browserLogic` and `server`.

### `busabase-sdk/airapp-gate` — the connect UI (browser)

The three screens the operator sees before the app mounts: choose a server and connect, choose a Space, and initialize the workspace.

```ts
import { createAirAppConnectGate } from "busabase-sdk/airapp-gate";

const gate = createAirAppConnectGate({
  appName: "Kelly CRM",
  shouldGate: () => !isDemo() && shouldUseLocalAirAppGateway(runtime), // see below
  onProvision: () => provisionDeclaredResources(client, config),
  demoHref: "?demo=1",
});

if (await gate.pass({ onReady: start })) start();
// …and when loading data fails because the workspace is not set up yet:
gate.renderSetupRequired(error, start);
```

`pass()` returns `true` when the app may load data.

**Pass `shouldGate`.** Where an app runs is a fact its host states: Busabase injects `BUSABASE_AIRAPP_RUNTIME` into the process it spawns, and the app's own server surfaces that to the browser. Never classify it by hostname, iframe nesting, or path — a hosted AirApp can be served from `localhost`, and a standalone run can be reached over a dev tunnel, so both directions of that guess are wrong. Omitted, `pass()` falls back to probing `/auth/status` and treating an unreachable or non-JSON answer as hosted; that works, but it infers something you already know. `runtime` is the `detectAirAppRuntime()` answer from the section above.

Import `busabase-sdk/airapp-gate.css` for the default look; every colour, radius, and font is a `--bb-gate-*` custom property, so an app themes it by overriding them rather than forking. To replace the markup entirely, pass `render` — `selectAirAppGateScreen()` and `describeAirAppSetupError()` are exported so a custom renderer reuses the state machine instead of re-deriving it.

## Data client entry points

**`Busabase` class** — an ergonomic wrapper with namespaced methods (`bb.bases`, `bb.records`, `bb.changeRequests`, `bb.nodes`, `bb.views`, `bb.assets`, `bb.fileTrees`, `bb.files`, `bb.docs`, `bb.comments`, `bb.auditEvents`, `bb.agent`, `bb.agentTasks`, `bb.embedLinks`, `bb.appUsers`, `bb.search()`, `bb.grep()`, `bb.health()`, `bb.me()`). Drop to `bb.client` for the raw oRPC client (e.g. `bb.client.system.meta()`).

Reading or listing nodes goes through `bb.nodes`, whatever the node's type:

```ts
const docs = await bb.nodes.list({ types: ["doc"] }); // flat summaries, one call
const detail = await bb.nodes.get({ nodeId }); // discriminated by `detail.type`
if (detail.type === "doc") console.log(detail.body);
```

`bb.nodes.get` replaced the per-type gets (`docs.get` / `files.get` / `folders.get` / `fileTrees.get`), so a caller holding an id no longer has to discover the node's type before it can read it — and there is no `bb.folders` namespace any more (a folder is `type: "folder"`). `bb.docs` / `bb.files` / `bb.fileTrees` remain for the operations that are genuinely type-specific: creating a node, reading a Doc line range, updating a Doc body, and listing/reading a Skill-, Drive-, or AirApp file.

**`createBusabaseClient(config?)`** — returns the raw, fully-typed [oRPC](https://orpc.unnoq.com) client directly, if you'd rather not wrap it in a class:

```ts
import { createBusabaseClient } from "busabase-sdk";

const client = createBusabaseClient({ apiKey: "…" });
await client.records.search({ fieldSlug: "email", valueText: "a@b.com" });
```

## App users (Busabase Cloud)

Let the end users of your app (a shop's buyers) sign in with an emailed 6-digit code and read only their own rows. Everything runs on the app's **server** with its Agent key; the browser only talks to your own routes, and the session token lives in an HttpOnly cookie on your domain. Turn sign-in on first with `bb.appUsers.putSettings({ appId, enabled: true, appName: "My Shop" })` (`manage` on the AirApp node). Settings are only on/off and the name used in sign-in emails: which rows belong to whom is your server's choice, made per query with `ownerField` — an App user (`appUser`) column, or a plain text column (e.g. `customer-account`), where you store the app user's id when writing the row. An App user column shows each id as the person's email in Busabase; with a text column, keep a separate column for the human-readable email.

```ts
import { Busabase, appUserSessionCookie, clearAppUserSessionCookie, getAppUserSessionToken } from "busabase-sdk";

const bb = new Busabase({ apiKey: env.BUSABASE_API_KEY, spaceId: env.BUSABASE_SPACE_ID });
const cookie = { cookieName: "busa_shop_session" };

await bb.appUsers.sendCode({
  appId,
  email,
  locale: "de",                                         // email language; unsupported → English
  ip: request.headers.get("CF-Connecting-IP") ?? undefined, // the END USER's IP → per-IP limits
});                                                     // 429 RATE_LIMITED, 403 APP_LOGIN_DISABLED
const { sessionToken } = await bb.appUsers.verify({ appId, email, code }); // 400 INVALID_CODE { attemptsLeft }, 410 CODE_EXPIRED
response.headers.append("set-cookie", appUserSessionCookie(sessionToken, cookie));

const token = getAppUserSessionToken(request, cookie);
const user = await bb.appUsers.getUser({ appId, sessionToken: token }); // null when signed out
const { records } = await bb.appUsers.queryRecords({ appId, sessionToken: token!, baseId: ordersBaseNodeId, ownerField: "customer-account" });
// Busabase fills in the verified session's user id and forces `customer-account = user.id`: other users' rows and ownerless (guest) rows never come back.

await bb.appUsers.signOut({ appId, sessionToken: token });
response.headers.append("set-cookie", clearAppUserSessionCookie(cookie));
```

A thrown error carries the API's `code` (`APP_USERS_ERROR_CODES`) and its extra fields on `error.data` (`attemptsLeft`, `retryAfterSeconds`, `reason`). An `ownerField` that is missing or neither an App user nor a text field throws `INVALID_OWNER_FIELD` (400). Admins also get `bb.appUsers.list / disable / enable / delete`.

`sendCode` limits, checked in this order (`reason` on the 429): `cooldown` (one code per email per 60 s), `ip_hourly_limit` (5 per IP per app per hour) and `ip_daily_limit` (20 per day) — only when you pass `ip`, sent as the `x-busabase-app-user-ip` header and stored only as a keyed hash — then `email_daily_limit` (10 per email per day) and `space_daily_limit` (1000 per space per day, counted only for addresses that are not app users yet, so returning customers are never locked out by it). The email is written in `locale` when it is one of `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `de`, `fr`, `es`, `pt`, `vi` (regional variants such as `pt-BR` or `zh-HK` map to the nearest), else English.

## Types

Every View Object type is re-exported, so you can annotate your own code without depending on Busabase internals:

```ts
import type { BaseVO, RecordVO, ChangeRequestVO } from "busabase-sdk";
```

## Build

```bash
pnpm build      # tsup → dist/index.js (+ index.d.ts)
pnpm typecheck  # tsc --noEmit
```

The build bundles the internal `busabase-contract` (oRPC contracts + VO types) straight into `dist`, so the published package has zero workspace dependencies.
