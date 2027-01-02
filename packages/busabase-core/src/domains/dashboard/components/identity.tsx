import type { UserRefVO } from "busabase-contract/types";
import { useState } from "react";
import { useCoreI18n } from "../../../i18n";
import { formatUserRefLabel, initialsFor } from "../helpers/format";

export function UserAvatar({
  className = "size-7",
  fallbackId,
  user,
}: {
  className?: string;
  fallbackId?: string | null;
  user?: UserRefVO | null;
}) {
  const messages = useCoreI18n();
  const label = formatUserRefLabel(user, fallbackId, messages);
  const [failedImage, setFailedImage] = useState<string | null>(null);
  if (user?.image && user.image !== failedImage) {
    return (
      <img
        alt={label}
        className={`${className} shrink-0 rounded-full object-cover`}
        onError={() => setFailedImage(user.image ?? null)}
        src={user.image}
      />
    );
  }
  return (
    <span
      className={`${className} inline-flex shrink-0 items-center justify-center whitespace-nowrap rounded-full bg-muted font-medium text-[11px] text-muted-foreground`}
    >
      {initialsFor(label)}
    </span>
  );
}
