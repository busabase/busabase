import type { PagePromptCopy } from "./catalog";

export const copy: PagePromptCopy = {
  intro:
    "Copy one of these to your agent. It carries the address of this page, so your agent knows where to work.",
  lead: "Follow this address to work on {what} in {product}:",
  page: 'the "{page}" page',
  things: {
    "change-request": "this change request",
    task: "this task",
    "task-group": "these tasks, asked for in one go",
    person: "this member's page",
    "personal-tasks": "my personal tasks",
    asset: "this file",
    agent: "this agent",
    template: "this template",
    insights: "the activity numbers of this space",
    spaces: "the spaces I belong to",
    "settings-space-instructions": "the instructions this space gives to agents",
    "settings-space-integrations": "the outside services connected to this space",
    "settings-webhooks": "the webhooks of this space",
    "settings-people": "the members of this space",
    "settings-permissions": "what members of this space can do and see",
    "settings-billing": "the plan of this space",
  },
  titled: {
    "change-request": 'the change request "{title}"',
    task: 'the task "{title}"',
    asset: 'the file "{title}"',
    person: 'the page of the member "{title}"',
  },
  prompts: {
    home: {
      needsMe: [
        "See what needs me",
        "Look at everything that waits for me here, the most urgent first. One plain sentence each: what it is, who is waiting and by when. Only tell me, don't act on any of it yet.",
      ],
      catchUp: [
        "Catch me up",
        "Tell me what changed in this space in the last {{slot:Period|7 days|3 days,7 days,30 days}}: the few things that matter, who did them, and anything that looks wrong. Read only.",
      ],
      tour: [
        "Show me around",
        "Explain this space to somebody new: what it is for, the main folders and tables, and where to start. Read only.",
      ],
      save: [
        "Save something here",
        "I'll give you a file, a link or some text. Find where it belongs in this space, tell me the place, then save it there.",
      ],
    },
    inbox: {
      sort: [
        "Put my inbox in order",
        "Sort what waits for me into three groups: decide today, can wait, just to know. Say why in a few words. Read only.",
      ],
      explain: [
        "Explain the changes to review",
        "For every change that waits for my review, tell me in plain words what would be different, who proposed it and what is risky. Don't approve or reject any.",
      ],
      oneByOne: [
        "Go through it with me",
        "Take me through what waits for me, one at a time: show it, say what you would do, and wait for my answer before the next one. Do only what I answer.",
      ],
      broken: [
        "Find out what failed",
        "Look at the automations that failed or stopped. Tell me what each one was meant to do, why it stopped and how to fix it. Don't change anything yet.",
      ],
    },
    "change-requests": {
      sort: [
        "Sort what is open",
        "Go through the open change requests and put them into three groups: safe to approve, needs a closer look, out of date. One plain sentence each. Don't approve or reject any.",
      ],
      together: [
        "Review them with me",
        "Take me through the open change requests, one at a time: what would be different, what you would do and why. Wait for my answer before the next one, and do only what I answer.",
      ],
      stuck: [
        "Find what is stuck",
        "Find the change requests that have waited longest or that nobody reviews. For each, say what it is for, who should decide, and whether it still fits the content as it is now. Read only.",
      ],
      recent: [
        "Tell me what was merged",
        "List what was merged in the last {{slot:Period|7 days|3 days,7 days,30 days}}: what is different now, who proposed it and who approved it. Point out anything that looks wrong. Read only.",
      ],
    },
    comments: {
      answer: [
        "Reply to what waits for me",
        "For every comment that waits for my answer, read the content it is about and draft a short reply. Show me all the drafts, and post only the ones I agree to.",
      ],
      open: [
        "Show what is unresolved",
        "List the unresolved discussions, the oldest first: what the question is, who has to answer and since when. Read only.",
      ],
      decided: [
        "Collect what was decided",
        "Read the discussions of the last {{slot:Period|7 days|3 days,7 days,30 days}} and list what was decided, by whom, with a link to each. Keep what is still undecided apart. Read only.",
      ],
      close: [
        "Close what is settled",
        "Find the unresolved discussions whose question has been answered. Tell me for each why you think it is settled, and mark it as resolved only after I say yes.",
      ],
    },
    "change-request": {
      explain: [
        "Explain this change",
        "Tell me in plain words what would be different after this change. Don't approve or reject it.",
      ],
      check: [
        "Look for problems",
        "Check this change before I decide: wrong or missing values, things removed by mistake, anything that doesn't fit the rest of the content. Say what you checked. Don't approve or reject it.",
      ],
      revise: [
        "Improve the draft",
        "Ask me what should be different, then update this same proposal instead of making a new one, and show me the result.",
      ],
      question: [
        "Ask its author",
        "Help me ask the person who proposed this a question. Show me the words first, then post them as a comment here.",
      ],
    },
    tasks: {
      week: [
        "Plan my week",
        "List my open tasks, the ones due first on top, and suggest what to do on which day this week. Point out what is late and what waits for somebody else. Read only.",
      ],
      ask: [
        "Ask a teammate to do something",
        "I want to ask somebody for something. If I haven't said who, what and by when, ask me in one question. Put the task on the content it is about, show it to me, and send it only after I say yes.",
      ],
      chase: [
        "Follow up on what I asked for",
        "Find what I asked others to do that is late or has gone quiet. Draft a friendly reminder for each, and send them only after I say yes.",
      ],
      take: [
        "Find something I can take on",
        "Look at the tasks nobody has yet, suggest the ones that fit me, and say why. Take one only after I pick it.",
      ],
    },
    task: {
      explain: [
        "Explain this task",
        "Tell me in plain words what is asked, by whom, by when, and when it counts as done. Open the content it points to and say what is still missing. Read only.",
      ],
      prepare: [
        "Do what you can for me",
        "Prepare as much of this task as you can and keep it as a draft. Then tell me what is ready, what is left for me, and finish the task only after I say yes.",
      ],
      reply: [
        "Write a reply",
        "Read the conversation on this task and draft a reply for me. Show me the words first, then post them.",
      ],
      check: [
        "Check if it is done",
        "Compare how things are now with what this task says counts as done. Tell me point by point what is met and what is not. Don't finish the task yet.",
      ],
    },
    "task-group": {
      status: [
        "See how far they are",
        "Tell me who is done, who is not, and what is stuck. Read only.",
      ],
      remind: [
        "Remind the ones who are left",
        "Draft one short reminder for the people who haven't finished, and send it only after I say yes.",
      ],
    },
    person: {
      busy: [
        "See what they are working on",
        "Tell me which open tasks this person has, what is due first, and which changes they made lately. Read only.",
      ],
      ask: [
        "Ask them for something",
        "I'll tell you what I need from this person. Write it as a task with a day and what counts as done, show it to me, and send it only after I say yes.",
      ],
    },
    "personal-tasks": {
      add: [
        "Note something for me",
        "I'll tell you what I have to remember. Write it down as a personal task with the right day, then read it back to me.",
      ],
      week: [
        "Plan my week",
        "Put my personal tasks next to the tasks others gave me, and suggest what to do on which day this week. Read only.",
      ],
      tidy: [
        "Clear out old ones",
        "Go through my personal tasks that are late or look finished. Ask me about them in one go, then finish or move them as I answer.",
      ],
    },
    assets: {
      find: [
        "Find a file",
        "I'm looking for a file. Ask me what I remember about it, search the names and the text inside, and show me the best matches with links. Read only.",
      ],
      unused: [
        "See what takes up space",
        "List the largest files, and the files nothing uses. Don't delete any.",
      ],
    },
    asset: {
      read: [
        "Tell me what's in it",
        "Read this file and give me the main points, with the page or line where that helps. If its text can't be read, say so. Read only.",
      ],
      where: [
        "See where it is used",
        "Tell me which pages and records use this file, and what would be affected if it were replaced or deleted. Read only.",
      ],
      records: [
        "Turn it into records",
        "Pull the useful rows out of this file. Show me a sample and the table you would put them in, and add them after I say yes.",
      ],
    },
    agents: {
      choose: [
        "Pick the right agent",
        "Ask me what I want done if I haven't said, then tell me which of the agents here suits it, and why. Read only.",
      ],
      ask: [
        "Hand something to an agent",
        "I want one of the agents here to do something. Help me word it, show me the text, send it after I say yes, and tell me what comes back.",
      ],
    },
    agent: {
      use: [
        "What can it do for me",
        "Tell me what this agent is good for, whether it is ready to use, and three things I could ask it here. Read only.",
      ],
      ask: [
        "Give it a job",
        "Help me word a request for this agent, show me the text, send it after I say yes, and tell me what comes back.",
      ],
    },
    templates: {
      choose: [
        "Find a template for me",
        "Ask me in one question what I need, then suggest up to three templates and what each one gives me. Don't install anything yet.",
      ],
      install: [
        "Choose one and set it up",
        "Help me choose a template, install it after I say yes, then replace the sample content with mine.",
      ],
    },
    template: {
      explain: [
        "What do I get",
        "Tell me in plain words what this template adds, who it is for, and what I would have to fill in. Don't install it yet.",
      ],
      install: [
        "Install it and fit it to me",
        "Ask me what you need to know, install this template, then replace the sample content with mine.",
      ],
    },
    search: {
      answer: [
        "Answer from this space",
        "Answer my question from what is written in this space, with a link to every source. If it isn't here, say so instead of guessing. No question yet? Ask me for it.",
      ],
      collect: [
        "Collect everything on a topic",
        "Find everything here on one topic: pages, records, files and comments. Group it, newest first, with links. No topic yet? Ask me for it. Read only.",
      ],
    },
    playbooks: {
      list: [
        "What can I ask for here",
        "List the skills and saved prompts of this space in plain words: what each one does and when to use it. Read only.",
      ],
      make: [
        "Save what I do often",
        "I'll describe something I do again and again. Agree on a name and the steps with me, save it as a skill here, then try it once.",
      ],
      review: [
        "Check which are out of date",
        "Read the skills here. Point out steps that no longer match the space, and skills that do the same thing. Suggest fixes, but don't change anything yet.",
      ],
    },
    activity: {
      summary: [
        "Sum up what happened",
        "Sum up what changed in the last {{slot:Period|7 days|1 day,7 days,30 days}}: who did what, by topic, the most important first. Read only.",
      ],
      agents: [
        "See what agents did",
        "List what agents changed in the last {{slot:Period|7 days|1 day,7 days,30 days}}: for whom, what, and whether it looks right. Read only.",
      ],
      undo: [
        "Find a change and undo it",
        "Something here is not what it was. Ask me what, find who changed it and when, show me before and after, and put it back after I say yes.",
      ],
    },
    schedules: {
      explain: [
        "Explain what runs",
        "List what runs by itself in this space: what it does, how often, when next, and whether the last run worked. Read only.",
      ],
      create: [
        "Set up something regular",
        "I want something done regularly. Agree with me on what, how often and who gets the result, then set it up and tell me when it first runs.",
      ],
      fix: [
        "Fix one that failed",
        "Find the schedules that failed or were skipped, tell me why, and fix them after I say yes.",
      ],
    },
    archived: {
      restore: [
        "Bring something back",
        "I'm looking for something that was deleted. Ask me what, find it, show me what would come back with it, and restore it after I say yes.",
      ],
      review: [
        "See what was deleted",
        "List what was deleted recently and by whom, and point out anything that looks like a mistake. Don't restore or delete anything.",
      ],
    },
    graph: {
      explain: [
        "Explain the connections",
        "In plain words, tell me how the tables in this space connect and which ones the others lean on most. Read only.",
      ],
      loose: [
        "Find loose ends",
        "Find tables that nothing links to but should be linked, and suggest what to connect them to. Do not change anything yet.",
      ],
    },
    apps: {
      list: [
        "What are these apps for",
        "Tell me what each app here does, who would use it and which tables it works with. Read only.",
      ],
      build: [
        "Build an app",
        "I want a small app on top of our content. Ask me who uses it and what for, show me a plan first, then build it.",
      ],
    },
    "embed-links": {
      review: [
        "Check the embed links",
        "List every embed link: what it shows, who made it and when it ends. Point out the ones that show something private or are no longer needed. Don't change any.",
      ],
      create: [
        "Make an embed link",
        "Make a read-only embed link for something in this space. Ask me for what and for how long, then give me the link.",
      ],
      revoke: [
        "Turn off old ones",
        "Find the embed links we no longer need, show me the list, and turn them off after I say yes.",
      ],
    },
    shared: {
      review: [
        "Check what is public",
        "List everything in this space that people outside can open. Point out what probably shouldn't be: personal details, prices, drafts. Don't change anything.",
      ],
      close: [
        "Stop sharing something",
        "Show me what is shared publicly and ask me which ones to close. Turn those off and leave the rest as it is.",
      ],
    },
    insights: {
      explain: [
        "Explain how we are doing",
        "Look at the changes and activity of the last {{slot:Period|30 days|7 days,30 days,90 days}} and tell me in plain words: are we doing more or less than before, which people and agents did the most, and what waits too long. Read only.",
      ],
    },
    spaces: {
      waiting: [
        "Check all my spaces",
        "Go through the spaces I belong to and tell me where something waits for me, the most urgent first. Read only.",
      ],
      create: [
        "Set up a new space",
        "Help me set up a new space. Agree with me on the name and what it is for, create it, then suggest folders to start with.",
      ],
    },
    "settings-space-instructions": {
      write: [
        "Write them with me",
        "Look at the space first, then help me write what agents should know here: where things are, what to do and what never to do. Show me the text, and save it after I say yes.",
      ],
      check: [
        "Check them",
        "Read these instructions and tell me what is unclear, out of date or doesn't match the space. Suggest better words, but don't save anything yet.",
      ],
    },
    "settings-space-integrations": {
      connect: [
        "Connect a service",
        "I want the agents here to use another service. Show me what can be connected, give me the link to sign in, and check that it works afterwards. Never ask me for a password.",
      ],
      use: [
        "What can I do with them",
        "Tell me which services are connected, whether they still work, and three useful things you could do with them here. Read only.",
      ],
    },
    "settings-webhooks": {
      create: [
        "Send events somewhere",
        "I want another system to be told when something happens here. Ask me which events and which address, set it up, then send a test and tell me the result.",
      ],
      check: [
        "Find out why one fails",
        "Look at the recent deliveries of these webhooks. Tell me which ones failed, why, and how to fix it. Don't change anything yet.",
      ],
    },
    "settings-people": {
      invite: [
        "Invite somebody",
        "Invite somebody to this space. Ask me for their email and what they should be able to do, read it back to me, and send it after I say yes.",
      ],
      pending: [
        "See who is not in yet",
        "List the open invitations, the invite links and the requests to join, and point out the old ones. Don't change any.",
      ],
    },
    "settings-permissions": {
      review: [
        "Check who can do what",
        "Tell me in plain words what members of this space can do and see by default, and which content some of them have more access to. Point out anything that looks too open. Don't change any of it.",
      ],
      change: [
        "Change what members can do",
        "Change what members of this space can do by default: write, only propose changes, or only read. Ask me which one, tell me what they will no longer be able to do, and change it after I say yes.",
      ],
    },
    "settings-billing": {
      explain: [
        "Explain our plan",
        "Tell me which plan this space is on, what it includes, how much is used and when it ends or renews. Say so if we are close to a limit. Don't buy or change anything.",
      ],
    },
  },
};
