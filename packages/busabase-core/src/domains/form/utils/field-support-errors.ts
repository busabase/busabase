/**
 * Stable server error messages for Form field configuration policy failures.
 * Keep these strings shared with the client mapper so localized setup errors
 * cannot drift from the authoritative server response.
 */
export const FORM_WHITEBOARD_UNSUPPORTED_MESSAGE =
  "Forms do not support whiteboard fields. Remove the whiteboard binding.";

export const FORM_REQUIRED_WHITEBOARD_MESSAGE =
  "This Base requires a whiteboard. Make the whiteboard optional or choose a different Base.";
