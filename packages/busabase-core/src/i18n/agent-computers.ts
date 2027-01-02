import { localizedCopy } from "./locale-copy/registry";
import type { CoreLocale } from "./locales";

/** Agents on the person's own computers: connecting one, starting a chat, and why a reply stopped. */
const en = {
  title: "On your computer",
  intro:
    "Claude Code, Codex, Cursor and other agents you already use can work here. They run on your computer with your own accounts, and only you can use them.",
  connectAnother: "Connect another computer",
  pasteToAgent: "Paste this to an agent on that computer, such as Claude Code or Codex.",
  copyPrompt: "Copy for your agent",
  runInTerminal: "Or run this in its terminal. It needs Node.js.",
  copyCommand: "Copy command",
  copied: "Copied",
  copyFailed: "Could not copy. Select the text and copy it yourself.",
  confirmHint:
    "A page opens in your browser. Confirm there, and the computer shows up here by itself.",
  waiting: "Waiting for your computer…",
  connected: "{name} is connected.",
  prompt:
    "Connect this computer to {product} so I can use the agents on it from there. Run:\n\n{command}\n\nIt opens a page in my browser and prints the link. If no page opens, give me the link right away, and keep the command running while I confirm. When it finishes, tell me which agents it found.",
  online: "Online",
  offline: "Offline",
  lastSeen: "Last online {time}",
  offlineHint:
    "Turn it on and connect it to the internet. If it still shows as offline, run this there:",
  updateHint: "The {product} service on this computer is out of date. Run this there to update it:",
  noAgents: "No agent was found on this computer. Pick one below and install it there.",
  startChat: "Start chat",
  starting: "Starting…",
  startFailed: "Could not start the chat. Try again.",
  moreAgents: "{count} more agents",
  searchAgents: "Find an agent",
  noMatch: "No agent matches “{query}”.",
  notInstalled: "Not installed",
  howToInstall: "How to install",
  installHint: "Run this on {name}. The agent shows up above once it is installed.",
  signInHint: "Then sign in to it:",
  setupGuide: "Setup guide",
  renameComputer: "Rename computer",
  computerName: "Computer name",
  save: "Save",
  disconnectComputer: "Disconnect computer",
  disconnectTitle: "Disconnect {name}?",
  disconnectBody:
    "Its agents stop working here right away, including anything they are doing now. Past conversations are kept, and you can connect it again later.",
  disconnected: "{name} is disconnected.",
  removeTitle: "Remove {name}?",
  removeBody:
    "It stays on your computer, and past conversations are kept. You can add it again from Add agent.",
  remove: "Remove",
  removed: "{name} is removed.",
  failed: "That did not work. Try again.",
  otherWays: "Other ways to connect an agent",
  loadFailed: "Could not load your computers.",
  yourComputer: "Your computer",
  runsOn: "Runs on",
  startIssues: {
    sign_in:
      "{agent} is not signed in on {computer}. Sign in there, and this chat continues by itself.",
    usage_limit:
      "The account {agent} uses on {computer} has reached its limit. This chat continues by itself once that resets.",
    failed:
      "{agent} could not start on {computer}. Run it once in a terminal there to see what it needs, then start a new chat.",
    never_asks:
      "{agent} runs everything on {computer} without asking. Change that in its own settings there, then start a new chat.",
  },
  waitingForAgent: "Waiting for {agent}",
  signInCommand: "Run this on {computer} to sign in:",
  replyIssues: {
    sign_in: "This agent is not signed in on your computer. Sign in there, then send this again.",
    usage_limit:
      "The account this agent uses on your computer has reached its limit. Wait until it resets, or raise it there.",
    failed: "The agent stopped with an error before finishing. What it already did is kept.",
    interrupted:
      "The connection to your computer was lost during this reply, so its last part may be missing. Check what was done before asking again.",
  },
};

export type AgentComputerMessages = typeof en;

export const agentComputerMessages: Record<CoreLocale, AgentComputerMessages> = localizedCopy(
  "agent-computers:agentComputerMessages",
  en,
);
