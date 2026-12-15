/**
 * The `skill-readme` guide: how an agent writes a Skill's `README.html`, the page
 * a person reads.
 *
 * A Skill's detail view opens on a root `README.html` (or `README.md`) as its
 * Overview tab. `SKILL.md` stays the agent's manual. This guide is the one place
 * that says what a good overview page contains, which diagram fits which skill,
 * and the technical limits of the sandboxed frame it renders in, so every
 * surface that creates a Skill (the public busabase skill, the app creator, the
 * `nodes create` help, the built-in "Make its overview page" prompt) points here
 * instead of carrying its own copy.
 *
 * Served by `busabase_guide` over MCP, `GET /guides/skill-readme` over REST, and
 * `busabase-cli guide skill-readme`.
 *
 * The template at the end is a real, rendered page: it was checked at 1100 px and
 * 390 px wide. Keep it working if you edit it: open it in a browser at both
 * widths before committing.
 */
export const SKILL_README_GUIDE_TOPIC = "skill-readme";

export const buildSkillReadmeGuide = (): string => `# A Skill's README: the page people read

\`SKILL.md\` is the manual an agent follows. A root \`README.html\` next to it is the page a
**person** reads. Busabase opens a Skill on that page as its **Overview** tab, ahead of the agent
prompts and the files, for members and public visitors alike. A Skill without one opens on its
agent prompts, which tell a newcomer nothing about what the skill is for.

**Write one whenever you create a Skill, and refresh it whenever its workflow changes.** It is a
recommendation, not a gate: never hold up creating or fixing a Skill for it.

## Who reads it, and what they must get

The reader is a teammate who has never seen this skill, deciding in **five seconds** whether it is
for them. The first screen is a picture, not prose, and from it alone they can answer:

1. **When is it for me?** The situation that calls for it: "an invoice needs paying", "it's Friday".
2. **What does it do for me?** The work it takes off their hands, in their words: "checks the invoice against the contract", not "validates fields".
3. **Where does it stop for me?** The point where it waits for a person, before anything leaves the building.

Everything below the first screen supports those three answers. If a section does not, cut it.

## The sections, in this order

| # | Section | What goes in it |
| --- | --- | --- |
| 1 | **Header** | Skill name as a small label, a headline promise (the outcome), and one sentence that ends with where it waits for you, in bold amber. No property table: the picture below says it. |
| 2 | **Hero flow** | The whole skill as **3–5 big nodes** on a dotted canvas, left to right: *When* (the situation that calls for it) → *Agent does* (a checklist of what it handles) → *Waits for you* (the gate) → *Done* (what ends up where). Under it, **one** line that sums up every early stop ("Doesn't add up? It stops and tells you"), plus the legend. |
| 3 | **What you will see + what it touches** | Side by side. Left: a realistic mock of what the person actually gets or approves (the form, the draft, the record), using fictional sample data. Draw buttons only if the skill really shows them; when the person approves by replying in chat, say that in a line under the card instead. Right: three rows of chips, *Reads*, *Writes*, *Never*, naming the real Bases, folders and Docs. |
| 4 | **Step by step** | A vertical timeline of the procedure in \`SKILL.md\`, 4–7 steps. Each step says who does it, and its early exit hangs right under it as a red "if → then" line. |
| 5 | **Footer** | "The agent follows \`SKILL.md\`; if the two disagree, \`SKILL.md\` wins." and the date you last updated it. |

Keep all five. A small skill gets a 3-node hero and a 3-step timeline, not fewer sections.

## What to say to an agent lives in Agent prompts, not here

Busabase pins the Skill's **Agent prompts** under this page: the skill's own prompts become buttons
that open the exact prompt, ready to copy or hand to an agent. So the README never carries prompt
text: no "Try it", no "say this to your agent", no quoted request in the hero. Two copies of the
same words drift apart, and only the Agent prompts copy is what people and agents actually use.

If the skill has recurring jobs worth a button, save them as Agent prompts
(\`busabase-cli nodes set-agent-prompts\`, or \`--agent-prompts-json\` on \`nodes create\`), 2–5 of
them, worded as the person's job ("Start a payment", not "Create an approval record"). Their order is the order of the
buttons.

The file is a JSON array; these are the only field names it accepts:

\`\`\`json
[{"key": "start-payment", "label": "Start a payment", "body": "Collect the details, then show me the form before submitting.", "intent": "change"}]
\`\`\`

\`label\` is the button text, \`body\` is the task itself, and \`intent\` is \`change\` or \`read-only\`.

## The hero flow decides whether the page works

- **3–5 nodes, never more.** Merge the agent's steps into one node and list them as checks inside it. The full sequence belongs in the timeline below.
- **The human gate is the loudest thing on the page**: the amber node is thicker, glows and carries a "Waits for you" pin, with one line on why it waits. If the skill has no human gate, make the *Done* node the hero instead, showing the output. With several gates, only the one where **the person reading this page** approves is the loud one; a manager's or finance's step is a plain amber-bordered node, and the legend then reads "Waits for a person".
- **No fake buttons in the hero.** Real buttons sit right under the page; a drawn "Approve" next to them gets clicked and does nothing. Buttons belong only inside the clearly labelled sample in section 3.
- **The first node names the situation**, in the reader's words ("An invoice needs paying"), not "Trigger: user request" and not a prompt to type.
- **One stop line, not one per step.** Every exit is detailed in the timeline; the hero only promises that it stops instead of guessing.
- **Desktop: one row with arrows. Phone: one column with arrows turned down.** Never wrap a flow onto two rows; the connection between rows gets lost.

## Choose the extra diagram by the skill's shape

The hero flow and the timeline cover most skills. Add **at most one** more diagram, and only when the
skill's shape needs it; put it after the timeline.

| The skill… | Add | Why |
| --- | --- | --- |
| hands work back and forth between three or more parties | **Swimlane**: one row per party, columns are steps | Shows who is waiting on whom. Skip it for you-and-the-agent skills: the timeline's "who" tags already say it. |
| moves a record through states (draft → review → sent) | **State strip** of those statuses | Matches the status field people see in the Base. |
| runs on a schedule or across days | **Timeline / cadence strip** | "Every Friday", "day 3 follow-up" read faster on a line. |
| branches into genuinely different paths (not just early stops) | **Fork in the hero**: one node splits into two labelled paths | The paths are the story; early stops stay as "if" lines. |

Rules every diagram follows:

- **Same words as \`SKILL.md\`, in the reader's language.** A step called "Draft" in the manual is "Draft" in the picture.
- **Every early stop is written as "if → then"**, including the boring one ("Nothing changed → leaves a note and stops").
- **Colour means state, not decoration**: violet for the agent's work, amber where it waits for a person, green for done, red only for stops and "never". Never the only cue: the label or legend says it too.
- **Nothing it does not do.** A step, an integration, a guarantee or a button that \`SKILL.md\` does not support never appears, even in the mock.

## How to build it

The page renders inside a sandboxed frame, and it also travels with the Skill into templates,
exports and the desktop app, where there may be no network. So:

- **One self-contained file.** Inline \`<style>\`. No external stylesheets, scripts, fonts or diagram libraries (no Mermaid or chart CDN): a page that fetches its diagrams renders blank offline and behind firewalls.
- **Diagrams in HTML/CSS or inline \`<svg>\`.** Flex/grid boxes for flows and swimlanes reflow on a phone; use SVG for shapes CSS cannot draw, always with a \`viewBox\`, \`width: 100%\`, real \`<text>\`, and a \`<title>\`.
- **Readable at 390 px wide.** The hero flow switches to a vertical column under ~760 px (\`flex-direction: column\`, arrows rotate to point down), and side-by-side blocks stack. A swimlane may scroll sideways, but keep the lane names in a \`position: sticky; left: 0\` first column, and do not put \`overflow: hidden\` on the grid itself or the sticky column stops working. Never shrink a wide SVG to fit: the text becomes unreadable.
- **Start from the Busabase look, then adapt.** The template uses Busabase's own palette (white ground, ink \`#161818\`, hairlines, the violet/amber/green/red state colours) with a dotted canvas, soft cards and small inline icons, so the page feels part of the product and reads like a picture, not a document. It is the default, not a requirement: use the team's or customer's brand when they ask.
- **Set your own colours.** Give \`body\` an explicit background and text colour. The frame does not know the workspace's light or dark theme, so do not rely on \`prefers-color-scheme\` or a transparent background.
- **Images by absolute \`https://\` URL or a small data URI.** Paths inside the Skill (\`assets/x.png\`) do not resolve. Keep the whole page small (well under 200 KB).
- **Links** must be absolute URLs; they open outside the frame. A link to a Busabase node opens it in the workbench.
- **Accessible.** \`lang\` on \`<html>\`, headings in order, sufficient contrast, decorative SVG \`aria-hidden\`, informative SVG \`role="img"\` with a \`<title>\`.

## What it must never contain

- Instructions to an agent, or prompts for a person to give one. Agents read \`SKILL.md\`; prompts live in Agent prompts.
- Secrets, API keys, tokens, internal ids, or real customer data. Use fictional sample content.
- Claims \`SKILL.md\` does not support: a step, an integration or a guarantee the skill does not actually have.

## Write it, keep it true

1. Read the Skill's \`SKILL.md\` and its references. Every step, input, output and guardrail you draw must come from them.
2. Decide the hero first: the situation that calls for it, what the agent handles, where it waits for them, what it ends with. Then pick at most one extra diagram from the table above. Start from the template below and replace every piece of sample content; keep its structure and CSS.
3. Write the page in the language the space works in (the language of \`SKILL.md\` and its users).
4. Save it as \`README.html\` at the root of the Skill, beside \`SKILL.md\`, through a normal file change request. Do not mention it from \`SKILL.md\`.
5. Read the file back, then give the person the Skill's link so they can open its Overview tab.
6. Whenever you change what the Skill does (a new step, a new Base, a new approval), update \`README.html\` in the same change.

A \`README.md\` also works and renders as Markdown, but it cannot draw a flowchart or a swimlane,
so write \`README.html\` for a skill you are creating. If a Skill has both, \`README.html\` is shown.
In a template package, put \`README.html\` at the package root beside \`SKILL.md\`: the installer
carries it into the Skill node. The package's \`README.md\` stays the repository page and is not
installed.

## Quality checklist

- [ ] Five-second test: from the first screen alone, someone new can say when it is for them, what it does for them, and where it waits for them.
- [ ] The hero has 3–5 nodes in one row, opens on the situation, has no fake buttons, and the human gate (or, without one, the output) is the loudest element.
- [ ] No prompt text anywhere on the page; recurring jobs are saved as the Skill's Agent prompts instead.
- [ ] The mock shows what the person really gets or approves, with fictional data and only buttons the skill really offers.
- [ ] Reads, Writes and Never name real Bases, folders or Docs, and every Never comes from \`SKILL.md\`.
- [ ] Every timeline step says who does it; every early stop is an "if → then" line under its step.
- [ ] It renders at 1100 px and 390 px: the page itself never scrolls sideways (a swimlane may scroll inside its own box), no clipped text, flow vertical on the phone.
- [ ] One file, nothing fetched from the network, own background colour set.
- [ ] No secrets, ids, real customer data or instructions to agents.

## Template

A complete page for a fictional "Weekly Report" skill: header, hero flow, what you will see and
what it touches, step timeline. Copy it, keep its structure and CSS, and replace
every piece of content. The inline SVG icons can stay as they are.

\`\`\`html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Weekly Report — what this skill does</title>
<style>
:root{--ink:#161818;--muted:#636969;--faint:#6e7575;--line:#e5e7e7;--panel:#f7f8f8;
--ai:#705496;--ai-bg:#f4f0f9;--ai-bd:#d5c8e8;--wait:#c79a3e;--wait-bg:#fdf7ea;--wait-bd:#ecd49a;--wait-ink:#7d5d1b;
--ok:#4e805b;--ok-bg:#eff6f1;--ok-bd:#b8d7c0;--ok-ink:#325c3d;--stop:#b95b3f;--stop-bg:#fdf2ef;--stop-bd:#ecc2b6;--stop-ink:#923d26}
*{box-sizing:border-box}
body{margin:0;background:#fff;color:var(--ink);font:14px/1.6 Inter,system-ui,-apple-system,"Segoe UI","PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif;-webkit-font-smoothing:antialiased}
main{max-width:960px;margin:0 auto;padding:28px 24px 56px}
p{margin:0} svg{flex:none}
.crumb{display:inline-flex;align-items:center;gap:7px;color:var(--ai);font-size:12px;font-weight:600;letter-spacing:.02em}
.crumb i{width:7px;height:7px;border-radius:50%;background:var(--ai)}
h1{font-size:30px;line-height:1.25;font-weight:700;letter-spacing:-.02em;margin:8px 0 6px}
.sub{font-size:15px;color:var(--muted)} .sub b{color:var(--wait-ink)}
h2{font-size:17px;font-weight:700;letter-spacing:-.01em;margin:0 0 4px}
section{margin-top:44px}
.lede{color:var(--muted);font-size:13px;margin-bottom:16px}
/* 1 · hero flow: 3–5 big nodes; the human gate is the loudest */
.hero{margin-top:22px;border:1px solid var(--line);border-radius:16px;padding:28px 24px 22px;background:#fbfbfc radial-gradient(#dfe3e3 1px,transparent 1px) 0 0/18px 18px}
.flow{display:flex;align-items:stretch}
.node{flex:1 1 0;min-width:0;background:#fff;border:1px solid var(--line);border-radius:14px;padding:16px 16px 14px;display:flex;flex-direction:column;gap:8px;box-shadow:0 1px 2px rgb(0 0 0/.04),0 4px 14px rgb(0 0 0/.03)}
.who{display:flex;align-items:center;gap:8px;font-size:12px;font-weight:600;color:var(--muted)}
.ic{width:30px;height:30px;border-radius:9px;display:grid;place-items:center;background:#eef0f0}
.node h3{font-size:15px;margin:0;line-height:1.35}
.node p{font-size:12.5px;color:var(--muted);line-height:1.5}
.n-ai{border-color:var(--ai-bd)} .n-ai .ic{background:var(--ai-bg);color:var(--ai)} .n-ai .who{color:var(--ai)}
.checks{list-style:none;margin:0;padding:0;display:grid;gap:5px}
.checks li{display:flex;gap:7px;align-items:flex-start;font-size:12.5px;line-height:1.4}
.checks li::before{content:"✓";color:var(--ai);font-weight:700}
.n-gate{flex-grow:1.15;border:2px solid var(--wait);background:var(--wait-bg);position:relative;box-shadow:0 0 0 5px rgb(199 154 62/.12),0 6px 18px rgb(199 154 62/.18)}
.n-gate .ic{background:var(--wait);color:#fff} .n-gate .who{color:var(--wait-ink)} .n-gate h3{font-size:16px}
.pin{position:absolute;top:-11px;left:14px;background:var(--wait-ink);color:#fff;font-size:11px;font-weight:700;padding:2px 9px;border-radius:999px}
.n-done{border-color:var(--ok-bd);background:var(--ok-bg)} .n-done .ic{background:var(--ok);color:#fff} .n-done .who{color:var(--ok-ink)}
.arrow{flex:0 0 40px;display:flex;align-items:center;justify-content:center;color:var(--faint)}
.guard{margin-top:18px;display:flex;flex-wrap:wrap;align-items:center;gap:8px 14px;font-size:12.5px;color:var(--muted)}
.guard b{color:var(--stop-ink);font-weight:600}
.legend{margin-left:auto;display:flex;gap:12px;font-size:11.5px}
.legend span{display:inline-flex;align-items:center;gap:5px}
.legend i{width:9px;height:9px;border-radius:3px}
/* 2 · what you will see + what it touches */
.two{display:grid;grid-template-columns:1.1fr 1fr;gap:20px;align-items:start}
.card{border:1px solid var(--line);border-radius:14px;overflow:hidden;background:#fff;box-shadow:0 4px 16px rgb(0 0 0/.04)}
.card-h{display:flex;justify-content:space-between;align-items:center;padding:11px 16px;border-bottom:1px solid var(--line);font-size:13px;font-weight:600;background:var(--panel)}
.card-h small{font-size:11px;font-weight:500;color:var(--faint)}
.card-b{padding:14px 16px;font-size:13px}
.card-b h4{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted);margin:0 0 4px}
.card-b ul{margin:0 0 12px;padding-left:18px}
.card-f{display:flex;gap:8px;justify-content:flex-end;padding:11px 16px;border-top:1px solid var(--line)}
.card-f span{font-size:12.5px;font-weight:600;padding:6px 14px;border-radius:8px;border:1px solid var(--line)}
.card-f span.go{background:var(--ink);color:#fff;border-color:var(--ink)}
.io{display:grid;gap:10px}
.io-row{display:grid;grid-template-columns:64px 1fr;gap:10px;align-items:start;border:1px solid var(--line);border-radius:12px;padding:12px 14px}
.io-row .k{font-size:11.5px;font-weight:700;letter-spacing:.04em;padding-top:2px;color:var(--muted)}
.io-row ul{margin:0;padding:0;list-style:none;display:flex;flex-wrap:wrap;gap:6px}
.io-row li{font-size:12.5px;padding:2px 10px;border-radius:999px;background:var(--panel);border:1px solid var(--line)}
.io-row.w .k{color:var(--ok-ink)} .io-row.w li{background:var(--ok-bg);border-color:var(--ok-bd)}
.io-row.x{background:var(--stop-bg);border-color:var(--stop-bd)} .io-row.x .k{color:var(--stop-ink)} .io-row.x li{background:#fff;border-color:var(--stop-bd)}
/* 3 · step timeline; each "if" sits under its step */
.steps{list-style:none;margin:0;padding:0;position:relative}
.steps::before{content:"";position:absolute;left:15px;top:14px;bottom:14px;width:2px;background:var(--line)}
.step{position:relative;display:grid;grid-template-columns:32px 1fr;gap:14px;padding:0 0 18px}
.step:last-child{padding-bottom:0}
.dot{width:32px;height:32px;border-radius:50%;display:grid;place-items:center;font-size:12.5px;font-weight:700;background:#fff;border:2px solid var(--ai);color:var(--ai);z-index:1}
.step.you .dot{border-color:#c9cece;color:var(--muted)}
.step.wait .dot{border-color:var(--wait);background:var(--wait);color:#fff}
.step.done .dot{border-color:var(--ok);background:var(--ok);color:#fff}
.srow{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;padding-top:4px}
.srow h3{font-size:14.5px;margin:0}
.tag{font-size:11px;font-weight:600;padding:1px 8px;border-radius:999px;background:var(--ai-bg);color:var(--ai)}
.step.you .tag{background:var(--panel);color:var(--muted)}
.step.wait .tag{background:var(--wait-bg);color:var(--wait-ink)}
.step.done .tag{background:var(--ok-bg);color:var(--ok-ink)}
.step p{font-size:13px;color:var(--muted);margin-top:2px}
.if{display:inline-flex;gap:6px;margin-top:7px;font-size:12.5px;line-height:1.45;background:var(--stop-bg);border:1px solid var(--stop-bd);border-radius:8px;padding:5px 10px}
.if b{color:var(--stop-ink);font-weight:600}
footer{margin-top:44px;padding-top:14px;border-top:1px solid var(--line);font-size:12px;color:var(--faint)}
code{font:11.5px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--panel);border:1px solid var(--line);border-radius:4px;padding:0 4px}
@media(max-width:760px){main{padding:20px 16px 40px}h1{font-size:24px}
.hero{padding:18px 14px 16px}.flow{flex-direction:column}.arrow{flex-basis:30px}.arrow svg{transform:rotate(90deg)}
.n-gate{margin-top:8px}.legend{margin-left:0}.two{grid-template-columns:1fr}}
</style>
</head>
<body>
<main>
<div class="crumb"><i></i>SKILL · WEEKLY REPORT</div>
<h1>A one-page weekly report, drafted every Friday</h1>
<p class="sub">It reads what changed in your deals and activities and drafts the report. <b>Nothing is shared until you approve it.</b></p>

<div class="hero" role="group" aria-label="On Friday the agent drafts the report, waits for your approval, then publishes it">
<div class="flow">
 <div class="node"><div class="who"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg></span>When</div><h3>Friday afternoon</h3><p>Or before a pipeline review, when you need the week on one page.</p></div>
 <div class="arrow" aria-hidden="true"><svg width="26" height="14" viewBox="0 0 26 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 7h23M18 1l6 6-6 6"/></svg></div>
 <div class="node n-ai"><div class="who"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.8 4.7L18.5 9l-4.7 1.8L12 15.5l-1.8-4.7L5.5 9l4.7-1.3Z"/></svg></span>Agent drafts</div><ul class="checks"><li>Finds this week’s changes</li><li>Writes highlights, risks, next steps</li><li>Links every line to its source</li></ul></div>
 <div class="arrow" aria-hidden="true"><svg width="26" height="14" viewBox="0 0 26 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 7h23M18 1l6 6-6 6"/></svg></div>
 <div class="node n-gate"><span class="pin">WAITS FOR YOU</span><div class="who"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M9 6v12M15 6v12"/></svg></span>You approve</div><h3>Read the draft, then share it</h3><p>Nothing leaves before you say so.</p></div>
 <div class="arrow" aria-hidden="true"><svg width="26" height="14" viewBox="0 0 26 14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 7h23M18 1l6 6-6 6"/></svg></div>
 <div class="node n-done"><div class="who"><span class="ic" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l5 5L20 6"/></svg></span>Done</div><h3>Published in Weekly Reports</h3><p>The team sees it in the folder.</p></div>
</div>
<div class="guard"><b>⊘ Stops on its own</b><span>Quiet week? It leaves a one-line note instead of an empty report.</span>
<span class="legend"><span><i style="background:var(--ai)"></i>Agent</span><span><i style="background:var(--wait)"></i>Waits for you</span><span><i style="background:var(--ok)"></i>Done</span></span></div>
</div>

<section><h2>What you will see, and what it touches</h2><p class="lede">Left: the draft it shows you (sample data). Right: what it reads, writes and never does.</p>
<div class="two">
 <div class="card"><div class="card-h">Weekly report · draft <small>Sample</small></div>
  <div class="card-b"><h4>Highlights</h4><ul><li>3 deals moved to Proposal</li><li>Acme signed, $24k ARR</li></ul><h4>Risks and next steps</h4><ul style="margin:0"><li>Globex: no contact for 21 days</li><li>Call Globex before Tuesday</li></ul></div>
  <div class="card-f"><span>Edit</span><span class="go">Approve and share</span></div></div>
 <div class="io">
  <div class="io-row"><span class="k">READS</span><ul><li>Deals</li><li>Activities</li></ul></div>
  <div class="io-row w"><span class="k">WRITES</span><ul><li>One Doc in Weekly Reports</li></ul></div>
  <div class="io-row x"><span class="k">NEVER</span><ul><li>Changes a deal or activity</li><li>Shares before you approve</li><li>Emails anyone outside the team</li></ul></div>
 </div>
</div></section>

<section><h2>Step by step, and what happens when something is off</h2><p class="lede">The picture above is the whole flow; this is the detail.</p>
<ol class="steps">
 <li class="step you"><span class="dot">1</span><div><div class="srow"><h3>Someone starts it</h3><span class="tag">You</span></div><p>On Friday, or whenever the week needs summing up.</p></div></li>
 <li class="step"><span class="dot">2</span><div><div class="srow"><h3>Gather this week’s changes</h3><span class="tag">Agent</span></div><p>Stage changes in Deals; calls, meetings and emails in Activities.</p><span class="if"><b>Nothing changed →</b> leaves a “quiet week” note and stops</span></div></li>
 <li class="step"><span class="dot">3</span><div><div class="srow"><h3>Draft highlights, risks, next steps</h3><span class="tag">Agent</span></div><p>Each line links to the record it came from.</p></div></li>
 <li class="step wait"><span class="dot">4</span><div><div class="srow"><h3>You read the draft and approve it</h3><span class="tag">Waits for you</span></div><p>Nothing is shared before this.</p></div></li>
 <li class="step done"><span class="dot">5</span><div><div class="srow"><h3>Published in Weekly Reports</h3><span class="tag">Done</span></div></div></li>
</ol></section>

<footer>This page explains the skill for people. The agent follows <code>SKILL.md</code>; if the two ever disagree, <code>SKILL.md</code> wins. Updated YYYY-MM-DD.</footer>
</main>
</body>
</html>
\`\`\`
`;
