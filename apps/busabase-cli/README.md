# busabase-cli

Command-line client for the [Busabase](https://busabase.com) OpenAPI REST API. It
talks to a local or remote `busabase server` over `/api/v1`, with a fully typed
client generated from the shared oRPC contract.

> **Connecting an AI agent?** Have it read
> [busabase.com/SETUP_SKILL.md](https://busabase.com/SETUP_SKILL.md): it signs in through a browser
> link (`busabase-cli login`) and installs the Busabase skills — no Agent key to paste.

> Want the server too? Install [`busabase`](https://www.npmjs.com/package/busabase)
> instead — it bundles this CLI **and** adds `busabase server`, so `busabase <cmd>`
> gives you every command below plus a zero-setup local instance.

## Install

```bash
npm install -g busabase-cli
# or run without installing
npx busabase-cli health
```

### Staying up to date

`npx --yes busabase-cli@latest` always runs the newest release. A global install
checks itself instead: after a command it prints a notice on stderr (never stdout,
so `--output json` stays parseable) when it is older than the latest npm release,
or older than the server it just talked to.

The notice is written for whoever reads it. At a terminal you get the command that
updates it, on every run. When an AI agent runs the CLI (stderr is not a terminal),
the notice asks the agent to check with you — "shall I update it?" — and to run the
update itself if you agree, and it appears at most once a day so you are not asked
over and over. An agent running an old copy from the npx cache is simply told to
call `npx --yes busabase-cli@latest`, which changes nothing on your machine.

If you installed the Busabase agent skills with `npx skills add busabase/skills -g`,
the CLI also checks `busabase` and `busabase-app-creator` once a day against
github.com/busabase/skills. It only looks: nothing in your skills directories changes
until you (or an agent you said yes to) run the update. When a newer version exists,
the next command says so on stderr, at most once a day — at a terminal with the
command to run, to an agent as a yes/no question to put to you first.

```bash
busabase-cli skill update          # bring every installed copy up to date now
busabase-cli skill update --force  # also replace copies you edited (drops those edits)
```

`skill update` uses the same source and folder hash as `npx skills update`, checks
every downloaded file against its git blob id, swaps each copy in with a single
rename (rolled back on failure), updates every copy it finds (`~/.agents/skills`,
a Claude-Code-only `~/.claude/skills`, …), and records the new version in the
`npx skills` lock file under its own mutex. A copy you edited is left as it is unless
you pass `--force`. A running agent keeps the copy it already loaded, so an update
applies from its next session.

All network checks run in a detached background process, so they never slow a
command down; what they find is printed by the next command. Turn the checks off
with `BUSABASE_NO_UPDATE_CHECK=1`, or only the skill check with
`BUSABASE_NO_SKILL_UPDATE=1`. No check runs when `CI=true`; `skill update` still
works when you run it yourself.

## Configure

| Flag           | Env                  | Default                  |
| -------------- | -------------------- | ------------------------ |
| `--base-url`   | `BUSABASE_BASE_URL`  | `https://busabase.com`   |
| `--api-key`    | `BUSABASE_API_KEY`   | _(none — local is open)_ |
| `--space-id`   | `BUSABASE_SPACE_ID`  | _(none; multi-space Cloud calls require one)_ |
| `--output`     | —                    | `text` (`json` for raw, `table` for aligned columns) |
| `--profile`    | `BUSABASE_PROFILE`   | _(the active account)_   |
| `--config`     | `BUSABASE_CONFIG`    | `~/.busabase/.env`       |
| `--playbook`   | `BUSABASE_PLAYBOOK`  | _(none)_ — the playbook you are following, `kind:nodeId[:key]` from `playbooks search`; recorded on the change request |

Config is read from flags, then env vars, then `~/.busabase/.env` (auto-loaded —
no need to `source` it), then the default. An exported env var overrides the file.

The default host is the always-on Cloud, which needs credentials. For a local
server, pass `--base-url http://localhost:15419` (or set `BUSABASE_BASE_URL`); the
open-source server needs no auth.

## Write failures and dry-run

With `--output json`, a failed command writes an error object to **stdout** and
human-readable guidance to **stderr**, then exits nonzero. Read stdout in the
failure branch too. For example, in a Node script:

```js
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function invokeBusabase(args) {
  try {
    const { stdout, stderr } = await execFileAsync("busabase-cli", [
      ...args, "--output", "json",
    ]);
    return { exitCode: 0, result: JSON.parse(stdout), stderr };
  } catch (error) {
    let result;
    try {
      result = JSON.parse(error.stdout);
    } catch {
      throw error; // No CLI receipt: keep the original process failure.
    }
    if (result?.ok !== false) throw error;
    return { exitCode: error.code, result, stderr: error.stderr };
  }
}
```

The error's `code` is the stable CLI category; `serverCode` identifies a more
specific server refusal, such as `SECRET_DETECTED`. Upload findings contain
only file paths and rule names. `requestId` is reported when an `x-request-id`
response header can be associated with the failure. It is omitted when concurrent
requests make that association uncertain.

`retryable` describes whether the failure might be temporary. **It does not
mean a POST is safe to repeat.** Check `safeToRetry` and, for writes,
`writeOutcome`:

- `rejected`: the request was explicitly refused. A 422 scan or input failure
  requires correcting the input; repeating it unchanged will not help.
- `unknown`: a connection failure or server error left the result uncertain.
  Reconcile the node and its change requests before another write. An empty or
  incomplete history page is not proof that the first write did not land.
- `not_sent`: the CLI failed before sending this write.

The CLI does not automatically repeat writes after a connection failure or a
5xx response. Recovery must preserve a pending `in_review` proposal; it must
not approve it to make the caller's job appear complete.

`--dry-run` suppresses the first attempted write and prints its request. JSON
output includes `serverValidated:false`: the server did not check permissions,
upload safety, or concurrent changes. Earlier reads may have run, and the
printed request is not validation of every step of a multi-step command.

For file comparisons, `nodes files --kind skill --node-id <id> --output json`
includes stored `contentHash` values when the server supports them. Use
`sha256:<64 lowercase hex characters>` as the `baseContentHash` of an update or
delete. A missing or null hash means unknown, so read that file if a baseline
is needed. Listing files never downloads their bodies to calculate hashes.

The typed metadata flag accepts a flat field object. Raw PATCH sends the HTTP
body directly, which requires a `metadata` wrapper:

```bash
busabase-cli api --method patch --path /nodes/<id>/metadata \
  --body-json '{"metadata":{"sourceSnapshotSha256":"<snapshot>","automaticSync":false}}'
busabase-cli nodes update-metadata --node-id <id> \
  --metadata-json '{"sourceSnapshotSha256":"<snapshot>","automaticSync":false}'
```

For the typed command, do not wrap those fields in another `{"metadata": ...}`
object.

## Several accounts, several spaces

Two different things, handled separately:

- **Accounts** (profiles) — different credentials, whether on different hosts or
  two logins on the same host. Stored one file per account.
- **Spaces** — one account usually belongs to several spaces on Busabase Cloud (a
  self-hosted server has exactly one). Switching between them needs no re-login.

```bash
busabase-cli login --profile work     # add a second account (and switch to it)
busabase-cli auth status              # list accounts, grouped by host (* = active)
busabase-cli auth switch              # pick one (auto when there's a single alternative)
busabase-cli auth switch work         # …or name it
busabase-cli auth remove old          # delete a stored account

busabase-cli space list               # spaces this account can see (* = targeted)
busabase-cli space use VideoFactory   # target another one — by name, slug or id
```

Nothing above exists until you create a second account. With one account there is
still just `~/.busabase/.env`, byte for byte as before.

```
~/.busabase/
├── .env                 credentials of the ACTIVE account (0600). Always present.
├── config.json          (optional) settings + which account is active.
└── profiles/            (optional) one file per account.
    ├── default.env
    └── work.env
```

`auth switch` rewrites `.env` from the chosen account, so the `busabase` skill, the
docs' `curl` snippets and any SDK reading that file follow along automatically —
they never need to know profiles exist. The `BUSABASE_PROFILE` line inside `.env`
is there to tell you which account you got; `config.json` is what actually decides.

Connection variables with a `VIKABASE_` prefix are accepted too. The order is `BUSABASE_*`
variables, the account saved by `login`, then a `VIKABASE_*` set that includes
`VIKABASE_BASE_URL`. The two sets are never mixed, so a key only goes to its own server.

Two shells can drive two accounts at once: `--profile`/`BUSABASE_PROFILE` reads that
account's file directly and leaves the shared `.env` alone. `--config <path>` goes
further and points at any file you like, ignoring profiles entirely.

Settings that outlive an account switch live in `config.json`:

```bash
busabase-cli auth config set output json   # stop typing --output json
busabase-cli auth config list
```

## Sign in / connect

`login` connects the CLI to a Busabase and writes it to `~/.busabase/.env`. Run it
interactively and it asks **where** your Busabase is — every option boils down to the
same saved config, differing only in base URL and how (if at all) it gets a token:

```
Busabase is the open-source database and workspace for AI agents.
Every change goes in as a change request, so it keeps a message, a diff, and a history.

How should this CLI connect?
  1. Local/Desktop on this computer — no account, no login
     Use when you run `busabase server` or the Busabase Desktop app locally.
  2. Busabase Cloud — device sign-in (recommended)
     Works locally, over SSH, and in containers; approve from any browser.
  3. Busabase Cloud — paste an Agent key
     Best for CI, servers, or agents where a browser is not available.
  4. Self-hosted Busabase — device sign-in
     Use your team's Busabase URL when it supports device authorization.
  5. Self-hosted Busabase — paste an Agent key
     Use your team's Busabase URL with a long-lived key for automation.
```

- **1 (local)** just saves `BUSABASE_BASE_URL` — the open-source `busabase server` needs
  no account. (It checks the server is reachable and actually open first.)
- **2–5** obtain an `sk_…` Agent key (created for this computer when you approve in the browser, or pasted), verify it against
  `/api/v1/auth`, and save everything.

Flags skip the menu (for scripts / CI):

```bash
busabase-cli login                                   # pick from the menu
busabase-cli login --device-code                     # Cloud/remote device sign-in
busabase-cli login --oauth                           # legacy same-machine loopback OAuth
busabase-cli login --api-key sk_…                    # Cloud Agent key (headless/CI)
busabase-cli login --base-url http://localhost:15419 # connect to a local server (no auth)
busabase-cli login --refresh                         # rotate the current OAuth token set
busabase-cli login --profile work                    # sign in as a SECOND account
busabase-cli logout                                  # revoke the token family + clear saved creds
busabase-cli logout --profile work                   # …just that account
```

Device authorization uses a short-lived, opaque login session only for the hand-off. When you
approve in the browser, this computer gets a new Agent key of its own; the waiting CLI exchanges the
temporary session for that key, immediately discards the session, and saves only the `sk_…`
credential. The key secret is never rendered in the browser or printed by device login.

Login never asks which Space to use — interactive and non-interactive callers get the same
treatment. It always accepts the server-resolved default (the account's most recently active
Space) and, when the account belongs to more than one, prints the full list and reminds you
to switch with `busabase-cli space use <id>` if the default isn't the one you wanted. An
explicit `--space-id` always wins over the default.

`--refresh` applies only to standard OAuth token sets created by `login --oauth`. Agent keys are
not refreshable; if a key expires or is revoked, run `busabase-cli login` again and
approve a new one. Credentials are saved with restricted file permissions.

## Use the agents on this computer from Busabase

`daemon` connects this computer to Busabase Cloud, so you can start a chat with the agents
installed on it (Claude Code, Codex, and others) from **Agents → Add agent** in the browser:

```bash
busabase-cli daemon start                    # connect, and stay connected in the background
busabase-cli daemon start --folder ~/work    # where the agents work (default ~/busabase-agents)
busabase-cli daemon start --no-autostart     # do not start again after a restart of the computer
busabase-cli daemon status                   # what it is connected to, and which agents it has
busabase-cli daemon logs
busabase-cli daemon stop                     # offline until the next start
busabase-cli daemon remove                   # disconnect this computer
```

The first `start` asks you to confirm in the browser. Only you can use the agents of a computer
you connected. In Busabase they read what you can read and propose changes for review. The
sign-in is used once to connect and is not kept; `login` is not needed first. Details:
[Use the agents on your computer](https://busabase.com/docs/local-agents).

## Space instructions

The workspace's shared vision, mission, values, and design style are available to
agents through `space-instructions get`. Read the current version before
updating them. A Cloud write needs a workspace owner/admin and a `manage` key;
a `read` key can fetch the text but cannot change it.

```bash
busabase-cli --space-id spc_acme space-instructions get --output json
busabase-cli --space-id spc_acme space-instructions update --file ./instructions.md --expected-version 3
busabase-cli --space-id spc_acme space-instructions update --body "" --expected-version 4
```

Replace the example versions with the version from the latest read. `--file`
preserves the complete UTF-8 Markdown file; `--body` accepts inline text, including
an empty string to clear it. Pass exactly one of the two. `--dry-run` prints the
request without saving. A stale version returns `CONFLICT` without overwriting
another editor's work.

The same configuration is served by `GET` and `PUT /api/v1/space-instructions`,
and MCP tools `space_instructions_get` / `space_instructions_update`.
The update input is `{ body, expectedVersion }`; the response contains
`{ spaceId, body, version, updatedAt }`. Clearing keeps the version token.

## Space welcome page

Home can open with a welcome page: an ordinary Doc or HTML node that a workspace
owner/admin chose, shown at the top for every member who can read that node. To
set one up for a customer or a new teammate, write the guide as a Doc or HTML node
first, then point the welcome page at it:

```bash
busabase-cli --space-id spc_acme space-welcome get --output json
busabase-cli --space-id spc_acme space-welcome set --node-id nod_123 --expected-version 0
busabase-cli --space-id spc_acme space-welcome set --clear --expected-version 1
```

Pass exactly one of `--node` or `--clear`, with the version from the latest `get`
(`0` when it was never set). A stale version returns `CONFLICT` without overwriting
the other change; `--dry-run` prints the request without saving. The node must be
a Doc or HTML node in this space that is not archived or in the trash. A server
that predates the welcome page answers 404; the CLI then says so and asks you to
upgrade the server instead of retrying.

The same configuration is served by `GET` and `PUT /api/v1/space-welcome`, and MCP
tools `space_welcome_get` / `space_welcome_update`. The update input is
`{ nodeId, expectedVersion }` (`nodeId: null` clears it); the response contains
`{ spaceId, nodeId, version, updatedAt }`.

## Workflows

Agents can see, start, retry, cancel, and (where a step allows it) decide runs of a Workflow node. The
commands come from the same contract as the API, so `--help` always matches the server:

```bash
busabase-cli workflows list --node-id nod_123 --limit 5
busabase-cli workflows start --node-id nod_123 --record-id rec_456 --payload-json '{"source":"agent"}'
busabase-cli workflows get --run-id wfr_789
busabase-cli workflows retry --run-id wfr_789
busabase-cli workflows cancel --run-id wfr_789
busabase-cli workflows decide --run-id wfr_789 --decision approved
```

A run acts as the key's owner, never beyond the key's permission level, and needs a `write` key to
start. `decide` is refused (403) unless the approval step has "Let agents decide" switched on; that
step is otherwise a person's call. See [Workflows](https://busabase.com/docs/workflows).

### Schedules

A schedule is a workflow that starts on a timer. `schedules create` builds the whole workflow (a
schedule trigger, one step, the end) from one command, so an agent never writes the graph by hand:

```bash
busabase-cli schedules list
busabase-cli schedules create --name "Morning brief" \
  --schedule-json '{"unit":"days","at":"08:30","timezone":"Asia/Shanghai"}' \
  --action-json '{"kind":"agent","agentSlug":"claude-acp","prompt":"Write the morning brief for today."}'
busabase-cli schedules update --node-id nod_123 --schedule-json '{"unit":"weeks","weekday":1,"at":"11:00","timezone":"Asia/Shanghai"}'
busabase-cli schedules pause --node-id nod_123
busabase-cli schedules resume --node-id nod_123
```

The action is one of `agent` (one of the space's connected agents, with an optional skill to read
first), `function` (code, with Vault secrets by name) or `webhook` (call a URL). `list` includes
workflows scheduled on their own canvas and paused ones, with each one's next run and last result.
Run one now with `workflows start`. See [Schedules](https://busabase.com/docs/schedules).

### Asking another agent

Hand a message to an external agent connected to the space (Claude Code or Codex on this machine, a Buda agent)
and read what came back. The conversation is on your Agents page, where you can watch, answer or stop
it:

```bash
busabase-cli agents list
busabase-cli agents ask --agent-slug claude-acp --prompt "Which open deals had no activity this week?"
busabase-cli agents get-answer --conversation-id ags_123 --message-id ask_123   # waits up to 20 seconds
busabase-cli agents stop --conversation-id ags_123
```

`ask` needs a `write` key and sends at once, so an agent using this CLI should do it only when you
asked for it, or after showing you the message and getting your yes. The agent you ask may only read Busabase, or with
`--access changeRequest` propose changes for review; permission for anything else it wants to do on its
machine is still asked of you, on the Agents page. See
[Chat with agents](https://busabase.com/docs/agent-chat).

## Getting the instructions, when the CLI is all you have

Agents reach Busabase from four directions, and which one they land on is rarely a
choice anybody made: an installed agent skill, this CLI, an MCP client, or plain
`curl` against the OpenAPI surface. All four are supported and none is the "real"
one, so the thing that matters is that each can hand out the instructions by itself
rather than assuming one of the others already did.

```bash
busabase-cli skill              # the everyday manual, generated for your base URL
busabase-cli skill setup        # the one-time onboarding document
busabase-cli skill install      # write it into your agent's skills directory
busabase-cli skill link --node-id <id>  # install one of a space's skills, as a pointer (not a copy)
busabase-cli skill space        # install the skill this space's admin published (/nanfeng …)
busabase-cli space overview     # what that skill reads live: the space's rules, Bases, apps, skills
```

Note the singular: `skill` is this CLI's own manual, while `skills` (plural) lists
the Skill nodes stored inside your workspace. Different things.

`skill space` installs a space's own skill — but only when one of the space's admins
has created it (Busabase Cloud: Settings → Agent access), with a name such as
`nanfeng`, so "/nanfeng …" reaches that space. A space without one gets nothing. The
installed `<name>/SKILL.md` is a pointer: the space id and the server, never the
space's tables, records, docs or skills. When it is used, the agent reads the space
live with its own sign-in through `busabase-cli space overview`, so the file never
goes stale and never names a Base the reader cannot open. It is written beside every
user-level `busabase` skill (`~/.claude/skills`, `~/.agents/skills`,
`~/.codex/skills`) plus WorkBuddy's `~/.workbuddy/skills` and CodeBuddy's
`~/.codebuddy/skills` when that agent is installed (the same folders under the user
folder on Windows; `WORKBUDDY_CONFIG_DIR` / `CODEBUDDY_CONFIG_DIR` move them); `--dir` picks a folder, `--space` another
space, `--remove` deletes it. Re-running refreshes it, follows a rename, and deletes
it if the admin has since removed the skill.

`skill link` does the same for one Skill node, so you can call it by name in any
project. It writes the skill's name, its description and the command that reads the
rest; the steps stay in Busabase and are read on every use. It installs in the same
folders as `skill space`, or in the one you pass (`skill link .agents/skills --node-id
<id>` for one repository). Re-running follows a changed name or description, `--remove`
deletes the pointer without a sign-in, and a skill it did not write is never replaced
without `--force`. Up to 1.17 it wrote to the current project's skills folder by
default; now it goes to a project only when you name the folder.

Older versions wrote a `busabase-space-<slug>` index skill for every space on every
login, `space use`, create, archive and install. That is retired: each run now
deletes the ones an older CLI generated in the user-level skills folders (only files
carrying its marker — never a hand-written skill; `BUSABASE_NO_LEGACY_SKILL_CLEANUP=1`
turns this off), `skill space --forget` also clears project folders, and the
`space-index` setting is ignored.

What each entry point does when conditions are less than perfect:

| Entry point | Not signed in | Server older than the doc | No network at all |
| --- | --- | --- | --- |
| `busabase-cli skill` | Full document — it is compiled into the binary and needs no credential | Unaffected, for the same reason | Full document |
| `busabase-cli skill setup` | Full document | Falls back to the bundled copy, and says so on stderr | Falls back to the bundled copy |
| `busabase-cli guide <topic>` | Cloud needs a `read` key; self-hosted needs none | Only the topics that server knows (self-hosted serves `workspace` and `airapp`, never `setup`) | Fails — guides are a server call |
| Installed skill file | Unaffected — it is a local file | Unaffected | Unaffected |
| MCP (`/api/mcp`) | Cloud requires OAuth; self-hosted does not | Only the prompts/resources that server exposes | Unavailable |
| `curl` / OpenAPI | Reads need a key on Cloud, none on self-hosted | Whatever that contract version has | Unavailable |
| `GET /llms.txt`, `GET /SETUP_SKILL.md` | Both are unauthenticated on every edition | `/llms.txt` may be absent on older self-hosted builds | Unavailable |

The rule of thumb: anything the CLI can answer from its own binary (`skill`,
`schema`) keeps working in every column; anything that has to ask the server
(`guide`, MCP, `curl`) degrades with the server. `skill setup` deliberately
straddles the two — it prefers the live document, because that one is
edition-aware and current, and only falls back so that a bad day still produces
something usable.

## Output modes

The default output is `text`, designed for terminals. Tree-like responses such as
`nodes list` render as an indented tree, and nested objects are summarized so rows
do not turn into unreadable JSON blobs.

Use `--output json` for agents, scripts, and piping into tools such as `jq`. Use
`--output table` when you want the older aligned-column view for flat lists.

## Examples

```bash
busabase-cli whoami                       # active space / user / membership
busabase-cli bases list
busabase-cli nodes list                   # terminal-friendly tree by default
busabase-cli nodes list --output json      # raw tree for scripts / agents
busabase-cli bases get --slug tasks
busabase-cli nodes create-change-request --type folder --slug crm --name "CRM"
busabase-cli nodes create-change-request --type base --slug contacts --name "Contacts" --parent-node-id nod_123 --field name:Name:text
busabase-cli nodes create-change-request --type base --slug products --name "Products" --fields-json @fields.json
busabase-cli bases create --slug products --name "Products" --fields-json @fields.json
busabase-cli bases create-field --base-id bse_123 --slug cover_image --name "Cover image" --field-type attachment --max-files 1 --allowed-mime image/png --allowed-mime image/svg+xml
busabase-cli bases update-field-change-request --base-id bse_123 --field-id bsf_123 --max-files 1 --allowed-mime image/png
busabase-cli bases create-change-request --base-id bse_123 --fields-json '{"title":"Hello"}'
busabase-cli bases create-change-request --base-id bse_123 --fields-json @record.json
busabase-cli records list --base-id bse_123 --limit 20 --output json
busabase-cli record-layouts list --base-id bse_123
busabase-cli record-layouts get --base-id bse_123 --layout-id layout_sales
busabase-cli record-layouts change-request --action create --base-id bse_123 --name Sales --config-json '{"pinnedFieldIds":["stage"],"sections":[{"title":"Follow-up","fieldIds":["next_action","due"]}]}'
busabase-cli records get-by-field --base-id bse_123 --field-slug slug --value-text hello
busabase-cli records by-field-text --field-slug status --value-text open
busabase-cli assets upload --file ./cover.png --context record-field --output json
busabase-cli change-requests list
busabase-cli change-requests list --affects-node-id nod_123 --status-json '["in_review","approved","conflict"]' --limit 1
busabase-cli change-requests review --change-request-id cr_123 --verdict approved --reason "LGTM"
busabase-cli change-requests review --change-request-id cr_124 --verdict rejected --reason "Needs revision" # request changes
busabase-cli change-requests close --change-request-id cr_125 --reason "Wrong proposal"                  # terminal close
busabase-cli change-requests merge --change-request-id cr_123
busabase-cli search --query invoice
busabase-cli backup -o ./space.bbdump              # full-fidelity backup of the active space
busabase-cli restore ./space.bbdump                # restore an archive into an EMPTY space
busabase-cli api --method get --path /nodes        # raw OpenAPI passthrough
```

After uploading a binary attachment such as a PDF, image, or Office document, reference it in its
record first, then have the Agent that holds the local file extract the text with its own tools
(a PDF text extractor, OCR, an Office parser…) and write it back with
`busabase-cli assets put-text --asset-id <assetId> --file ./extracted.txt`. Unless the key can
manage the space, `put-text` refuses an asset that is not on any record yet. Mark the slot with `--none` only after local extraction
confirms that no usable text exists.

`busabase-cli --help` lists the commands with their required flags, `busabase-cli
<command> --help` explains one, and `busabase-cli --help-all` prints every command with
every flag, including second spellings the short list leaves out (they all still run).

New full backups use archive format 3. Consistent snapshots require the updated
server and CLI to retain six-digit timestamp precision and original view metadata. Older clients refuse the new format; the updated CLI still reads
existing format 1 and 2 archives. Restore rejects
unsupported table declarations and unknown content entries instead of silently
skipping them; update the CLI when an archive requires newer support. Upgrade
the server to capture physical attachments without Asset entries, archived rich
content, workspace settings, forms, sharing, workflows and session history.
A full backup fails if a table reference cannot resolve, a required object cannot
be read after retries, or the server cannot provide known rich-node content.
It never publishes a smaller archive by silently skipping those rows or files.
Normal empty folder readmes, unwritten rich documents, and intentional
`--no-history` pruning are supported. Older-server fallbacks are accepted only
when all required content remains readable.

SQL rows are captured through one read-only repeatable-read transaction. The
manifest records this SQL consistency mode and the original table counts.
Only a missing/unsupported snapshot endpoint allows older paginated reads;
that fallback prints a warning and records `legacy-paginated`, because it
cannot guarantee a consistent view while the workspace changes. A dropped
snapshot discards every captured SQL row before retrying the whole transaction.
This SQL guarantee does not pin stored document or file bytes to the same
instant: those are read separately, and registered hashes are checked.

Some readable legacy Assets refer to a physical registration owned outside
the space. Their accessible file content can be backed up as an owned public-file
projection, retaining the Asset and attachment ids. Foreign ownership, context
and arbitrary metadata are excluded. `attachmentMaterializations` records each
projection and its own-Asset provenance; these rows are not copies of the
original foreign registration. Unreadable dependencies still fail the backup.

The archive is finalized in a private sibling staging directory, then atomically
renamed to the requested output path. A failed attempt preserves an existing
verified backup. Successful blob downloads remain resumable after a failed
attempt; rerun with `--resume` to reuse that cache when its bytes and the current
source registration's SHA match. Legacy keys without a registered SHA are
downloaded again, even when a cached file passes its own checksum.

`restore --dry-run` verifies the archive without sending restore requests. It
does not check whether the target is reachable or empty. A normal restore checks
the target before writing. `--resume` continues the same archive into the same
space; it does not make a different archive safe to merge. New archives and
all resumes require the target to acknowledge exact replay support. A resume
first validates every existing SQL row against the verified archive and requires
all 35 table acknowledgements before writing any file or document. The target
binds recovery to the archive checksum; completed recovery cannot be resumed
with a different archive.
Resume rechecks the references and physical files of already restored rows,
including when replay inserts zero new rows. Missing data keeps recovery held
until it is repaired.

The full workspace archive covers 35 tables and their stored documents and
physical files. It includes form bindings, password-protected sharing settings,
favorites and subscriptions, comment mentions, space instructions and welcome
pages, workflow definitions and runs, webhook rules and delivery history, and
agent session transcripts and commands. Recovery pauses automatic work while
the target is incomplete, including after a server crash.

Dedicated Vault credentials, OAuth handshakes and pending enrollments, host
authentication, and rebuildable search/cleanup state are outside this workspace
archive. A webhook signing credential is omitted explicitly and its rule is
disabled until reconnected. Router bindings and active authenticated embed links
require reconnection; restore reports these changes. Sharing password hashes and
origin restrictions remain intact. User-authored documents, code, workflow
graphs and historical payloads are preserved verbatim, including any credentials
their author put in that content; `excludesSecrets` describes the dedicated
credential stores, not a scan that removes strings from user content.

## Programmatic use

```ts
import { createBusabaseClient } from "busabase-cli";

const client = createBusabaseClient({ baseUrl: "http://localhost:15419", output: "json" });
const bases = await client.bases.list();
```
