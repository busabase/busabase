import type { MemberInviteLink } from "busabase-contract/contract/cloud";

/**
 * What a link that lets people in without approval means, said when it is made. The defaults are
 * the web's, where the dialog shows them; here nobody sees them unless this says so. On stderr:
 * stdout is the JSON a script parses. Null when someone approves each person.
 */
export const inviteLinkNotice = (
  link: Pick<MemberInviteLink, "id" | "role" | "requiresApproval" | "expiresAt" | "maxUses">,
): string | null => {
  if (link.requiresApproval) return null;
  const who = `anyone who has this link can join the space as ${link.role}, without approval`;
  const limits = [
    link.expiresAt ? null : "it never expires",
    link.maxUses === null ? "it has no limit on uses" : null,
  ].filter(Boolean);
  return `note: ${[who, ...limits].join("; ")}. For a stricter one, revoke it with \`busabase-cli members revoke-invite-link --invite-link-id ${link.id}\` and add --requires-approval, --expires-at or --max-uses.`;
};
