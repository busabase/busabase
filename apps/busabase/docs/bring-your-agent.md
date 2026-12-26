# Bring Your Own Agent

[← Back to the README](../README.md)

Busabase has **no built-in model**. It runs locally and speaks plain HTTP, so you point your own agent at it — Claude Code, Cursor, Codex, Gemini CLI, or anything that can call a REST API. The agent writes through **Change Requests** — every change carries a message, an author, a diff, and a history you can roll back. Whether one lands immediately or waits for you is decided by the credential's permissions: your own key writes, an agent you hand a proposal-only key has to ask. Everything stays on your machine.

You connect in two moves: **paste one prompt** to onboard, then **install a permanent skill** so the agent just knows Busabase every session.

![The Agent Integration panel — copy one prompt to point any agent at this workspace.](../public/assets/readme/busabase-agent-skills.webp)

## Onboard with one prompt

1. **Copy the prompt.** In the dashboard sidebar open **Agent Skills** and copy the short prompt. It points your agent at your local `http://localhost:15419/SETUP_SKILL.md` — a self-contained onboarding script — and tells it to reply in your language and to leave the merge decision to your permissions rather than picking one itself.
2. **Paste it into your agent.** It opens with a short welcome, connects first, and only asks what you want to manage when this is a genuinely new workspace.
3. **It connects.** No account or Agent key is needed locally; the agent confirms the local server is up and saves the base URL to `~/.busabase/.env` so every future session — and the installed skill — can read it.
4. **It preserves existing workspaces.** An existing workspace, including an intentionally empty one, is connected with zero structure or record writes. A new workspace receives a small starter structure automatically; see it in **Graph View**.

   ![Graph View — the structure the agent proposed, made concrete.](../public/assets/readme/busabase-graph-view.webp)

5. **It seeds sample records without another approval step.** Versioned starter records are written through audited, idempotent Change Requests. Everyday agent work goes through the same pipeline, merging immediately or waiting for you according to the key's permission level.

   ![The Inbox — where a submission that is waiting for your review shows up.](../public/assets/readme/busabase-inbox-review.webp)

## Install the skill for everyday use

Onboarding ends by installing a small, permanent **busabase** skill, so you never re-paste the prompt again:

```bash
npx skills add busabase/skills
```

The generic [`skills` CLI](https://github.com/busabase/skills) detects your agent (Claude Code, Cursor, …) and installs it globally. The skill is thin and evergreen — it reads `~/.busabase/.env` and points at your live API for the full surface, so it never goes stale.

## Everyday: three ways to talk to it

Once connected, pick whichever fits the task — all three read the same `~/.busabase/.env`:

| Method | Best for |
| --- | --- |
| **`busabase-cli`** | The ergonomic everyday loop: `npx busabase-cli bases list`, `change-requests review --change-request-id crq_123 --verdict approved`, `change-requests merge --change-request-id crq_123`. |
| **`curl`** | Quick, zero-install calls against `http://localhost:15419/api/v1`. |
| **MCP / OpenAPI** | The complete, current surface — connect over MCP at `/api/mcp`, or read `/api/v1/openapi.json`. |

![MCP endpoint — connect any MCP-capable agent or IDE.](../public/assets/readme/busabase-mcp.webp)

The loop never changes: **list → open a Change Request → it merges or it waits → read back**. Which of the two happens is the credential's permissions talking, not the agent's choice — and an agent should never approve something that is waiting on you.

---

See also: [Use Cases](./use-cases.md) · [skills repo](https://github.com/busabase/skills)
