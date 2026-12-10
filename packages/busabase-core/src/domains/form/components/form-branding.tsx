"use client";

import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { useCoreI18n } from "../../../i18n";

interface FormBranding {
  href: string;
  logoUrl: string;
  darkLogoUrl?: string;
}

const FormBrandingContext = createContext<FormBranding | null>(null);

interface FormBrandingProviderProps {
  children: ReactNode;
  value: FormBranding;
}

/** The host supplies its own public assets; core does not assume a Cloud origin. */
export function FormBrandingProvider({ children, value }: FormBrandingProviderProps) {
  return <FormBrandingContext.Provider value={value}>{children}</FormBrandingContext.Provider>;
}

const useKeyboardVisible = () => {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia?.("(pointer: coarse)").matches) return;
    let baselineHeight = viewport.height;
    let baselineWidth = window.innerWidth;
    const update = () => {
      if (window.innerWidth !== baselineWidth) {
        baselineWidth = window.innerWidth;
        baselineHeight = viewport.height;
      }
      const editing = document.activeElement?.matches(
        "input, textarea, select, [contenteditable=true], iframe",
      );
      if (!editing) baselineHeight = Math.max(baselineHeight, viewport.height);
      setVisible(Boolean(editing && viewport.height < baselineHeight * 0.8));
    };
    viewport.addEventListener("resize", update);
    document.addEventListener("focusin", update);
    document.addEventListener("focusout", update);
    return () => {
      viewport.removeEventListener("resize", update);
      document.removeEventListener("focusin", update);
      document.removeEventListener("focusout", update);
    };
  }, []);
  return visible;
};

export function FormBrandingFooter() {
  const branding = useContext(FormBrandingContext);
  const messages = useCoreI18n();
  const keyboardVisible = useKeyboardVisible();
  if (!branding || keyboardVisible) return null;
  const [before, after] = messages.form.poweredBy.split("{brand}");
  return (
    <footer
      className="flex shrink-0 justify-center px-4 py-3 sm:justify-end sm:px-6"
      data-form-branding=""
      style={{ paddingBottom: "max(calc(var(--spacing) * 3), env(safe-area-inset-bottom))" }}
    >
      <a
        aria-label={messages.form.poweredBy.replace("{brand}", "Busabase")}
        className="inline-flex min-h-9 items-center gap-1.5 whitespace-nowrap rounded-md px-2 text-muted-foreground text-xs transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        href={branding.href}
        rel="noopener noreferrer"
        target="_blank"
      >
        {before ? <span>{before.trim()}</span> : null}
        <img
          alt=""
          aria-hidden="true"
          className={branding.darkLogoUrl ? "h-4 w-auto dark:hidden" : "h-4 w-auto"}
          src={branding.logoUrl}
        />
        {branding.darkLogoUrl ? (
          <img
            alt=""
            aria-hidden="true"
            className="hidden h-4 w-auto dark:block"
            src={branding.darkLogoUrl}
          />
        ) : null}
        {after ? <span>{after.trim()}</span> : null}
      </a>
    </footer>
  );
}
