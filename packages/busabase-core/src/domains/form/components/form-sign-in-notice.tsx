"use client";

import { Button } from "kui/button";
import { useCoreI18n } from "../../../i18n";
import { RichText } from "../../dashboard/components/rich-text";

interface FormHeadingProps {
  name: string;
  description: string;
}

export function FormHeading({ name, description }: FormHeadingProps) {
  return (
    <header className="mb-5 space-y-2">
      <h1 className="break-words font-semibold text-2xl text-foreground">{name}</h1>
      {description.trim() ? (
        <RichText className="text-muted-foreground text-sm">{description}</RichText>
      ) : null}
    </header>
  );
}

interface FormSignInNoticeProps {
  expired?: boolean;
  onSignIn?: () => void;
}

export function FormSignInNotice({ expired = false, onSignIn }: FormSignInNoticeProps) {
  const messages = useCoreI18n();
  return (
    <div
      className="space-y-3 rounded-md border border-border bg-muted/35 p-4 text-sm"
      role={expired ? "alert" : "status"}
    >
      <p>{expired ? messages.form.sessionExpired : messages.form.signInRequired}</p>
      {onSignIn ? (
        <Button onClick={onSignIn} type="button">
          {expired ? messages.form.signInAgain : messages.form.signInAndFill}
        </Button>
      ) : null}
    </div>
  );
}
