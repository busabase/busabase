/**
 * View toolbar controls (view tabs, Fields / Filter / Sort / Row height, find)
 * are ghost buttons: a transparent border at rest so the toolbar reads as text,
 * not a row of boxes. The border stays in the class list (transparent) so active
 * and resting controls keep identical box sizes.
 */
export const ACTIVE_VIEW_CONTROL_CLASS_NAME = "border-transparent bg-muted text-foreground";
export const INACTIVE_VIEW_CONTROL_CLASS_NAME =
  "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground";

/**
 * Small filled primary action (Comment, Save revision). Disabled reads as
 * clearly unavailable but stays clean: the same ink fill at 40% opacity with
 * no hover change, rather than a 60% grey block that looks like a different
 * (muddy) button.
 */
export const PRIMARY_ACTION_BUTTON_CLASS_NAME =
  "rounded-md bg-foreground px-3 py-1.5 font-medium text-background text-xs transition-colors hover:bg-foreground/85 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-foreground";
