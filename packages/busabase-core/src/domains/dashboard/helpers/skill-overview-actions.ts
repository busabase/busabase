import type { NodePrompt } from "./node-agent-prompts";

/** How many prompts a Skill's overview offers before "All prompts" takes over. */
export const MAX_SKILL_OVERVIEW_ACTIONS = 2;

/**
 * The prompts worth a button, best first: the skill's own custom prompts in the
 * order their author put them, then the built-in "Use this skill" so a skill
 * nobody has written prompts for still has one action.
 *
 * Pure so the phone's Skill screen pins the same buttons the web overview does.
 */
export const pickSkillOverviewActions = (scenarios: NodePrompt[]): NodePrompt[] => {
  const custom = scenarios.filter((prompt) => prompt.source === "custom-scenario");
  const run = scenarios.find((prompt) => prompt.key === "skill-run");
  return [...custom, ...(run ? [run] : [])].slice(0, MAX_SKILL_OVERVIEW_ACTIONS);
};
