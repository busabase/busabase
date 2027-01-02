import { z } from "zod";

export const PersonIdInputSchema = z.object({ id: z.string().min(1) });

/** One person of this space, for their card and their page. */
export const PersonVOSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  image: z.string().nullable(),
  role: z.string().nullable(),
  /** Only for the person themself and for the space's owners and admins; null for everybody else. */
  email: z.string().nullable(),
  /** They left or were removed. What they did here keeps their name. */
  formerMember: z.boolean(),
  groups: z.array(z.object({ id: z.string(), name: z.string() })),
});

export type PersonVO = z.infer<typeof PersonVOSchema>;
