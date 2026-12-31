"use client";

import { createBusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { PageAgentPromptsButton } from "busabase-core/dashboard/page-agent-prompts-button";
import type { PromptPage } from "busabase-core/dashboard/page-prompts/catalog";
import type { AppBrandingSettingsLabels } from "busabase-core/domains/settings/components/app-branding-settings-tab";
import { AppBrandingSettingsTab } from "busabase-core/domains/settings/components/app-branding-settings-tab";
import { SpaceInstructionsSettings } from "busabase-core/domains/space-instructions/components/space-instructions-settings";
import { SpaceWelcomeSettings } from "busabase-core/domains/space-welcome/components/space-welcome-settings";
import { useCoreI18n } from "busabase-core/i18n";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "kui/dialog";
import type { LucideIcon } from "lucide-react";
import {
  Check,
  Cloud,
  FileSearch,
  Languages,
  Palette,
  ScrollText,
  Vault,
  Webhook,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { CloudConnectSettingsLabels } from "~/domains/settings/components/cloud-connect-settings-tab";
import { CloudConnectSettingsTab } from "~/domains/settings/components/cloud-connect-settings-tab";
import type { FilePreviewSettingsLabels } from "~/domains/settings/components/file-preview-settings-tab";
import { FilePreviewSettingsTab } from "~/domains/settings/components/file-preview-settings-tab";
import type { VaultSettingsLabels } from "~/domains/vault/components/vault-settings-tab";
import { VaultSettingsTab } from "~/domains/vault/components/vault-settings-tab";
import type { WebhookSettingsLabels } from "~/domains/webhook/components/webhook-settings-tab";
import { WebhookSettingsTab } from "~/domains/webhook/components/webhook-settings-tab";
import type { TranslationFunctions } from "~/i18n/i18n-types";

export type SettingsDialogLabels = TranslationFunctions["settingsDialog"];

interface LanguageOption {
  code: string;
  name: string;
  nativeName: string;
}

type SettingsTab =
  | "language"
  | "spaceInstructions"
  | "branding"
  | "filePreview"
  | "vault"
  | "webhook"
  | "cloudConnect";

/** What each tab's Agent Prompts button is about; `null` where only the person themselves can act. */
const TAB_PROMPTS: Record<SettingsTab, PromptPage | null> = {
  language: null,
  spaceInstructions: "settings-space-instructions",
  branding: null,
  filePreview: null,
  vault: null,
  webhook: "settings-webhooks",
  cloudConnect: null,
};

/** One local server, no account and a single space: nothing to pin a prompt to. */
const AGENT_INTEGRATION = { edition: "desktop" } as const;

interface Props {
  labels: SettingsDialogLabels;
  locale: string;
  vaultLabels: VaultSettingsLabels;
  webhookLabels: WebhookSettingsLabels;
  cloudConnectLabels: CloudConnectSettingsLabels;
  brandingLabels: AppBrandingSettingsLabels;
  filePreviewLabels: FilePreviewSettingsLabels;
  /** Built-in branding defaults, shown as placeholders in the Branding tab. */
  brandingDefaults: { name: string; description: string; logoUrl: string };
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  languageOptions: LanguageOption[];
  languagePref: string;
  onLocaleChange: (locale: string) => void;
  /** Jump straight to a specific tab the next time the dialog opens. */
  initialTab?: SettingsTab;
}

function LanguageTabContent({
  languageOptions,
  languagePref,
  onLocaleChange,
}: {
  languageOptions: LanguageOption[];
  languagePref: string;
  onLocaleChange: (locale: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1">
      {languageOptions.map((option) => {
        const isActive = option.code === languagePref;
        return (
          <button
            key={option.code}
            type="button"
            onClick={() => onLocaleChange(option.code)}
            className={`flex items-center justify-between rounded-md px-2 py-1.5 text-sm hover:bg-accent ${
              isActive ? "bg-accent" : ""
            }`}
          >
            <span>{option.nativeName || option.name}</span>
            {isActive ? <Check className="ml-auto size-4" /> : null}
          </button>
        );
      })}
    </div>
  );
}

export function SettingsDialog({
  labels,
  locale,
  vaultLabels,
  webhookLabels,
  cloudConnectLabels,
  brandingLabels,
  filePreviewLabels,
  brandingDefaults,
  open,
  onOpenChange,
  languageOptions,
  languagePref,
  onLocaleChange,
  initialTab,
}: Props) {
  const coreMessages = useCoreI18n();
  const instructionsOrpc = useMemo(() => createBusabaseQueryUtils("/api/rpc"), []);
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab ?? "language");

  // Jump to the requested tab whenever the dialog is (re-)opened with one —
  // e.g. after the Cloud Connect popup finishes, the caller reopens with
  // initialTab="cloudConnect" so the user lands back where they left off.
  useEffect(() => {
    if (open && initialTab) setActiveTab(initialTab);
  }, [open, initialTab]);

  const tabs: { id: SettingsTab; icon: LucideIcon; label: string }[] = [
    { id: "language", icon: Languages, label: labels.languageTab() },
    {
      id: "spaceInstructions",
      icon: ScrollText,
      label: coreMessages.spaceInstructions.navLabel,
    },
    { id: "branding", icon: Palette, label: labels.brandingTab() },
    { id: "filePreview", icon: FileSearch, label: labels.filePreviewTab() },
    { id: "vault", icon: Vault, label: labels.vaultTab() },
    { id: "webhook", icon: Webhook, label: labels.webhookTab() },
    { id: "cloudConnect", icon: Cloud, label: labels.cloudConnectTab() },
  ];

  const promptPage = TAB_PROMPTS[activeTab];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        showCloseButton={false}
      >
        <DialogHeader className="border-b py-4 pr-32 pl-6 text-left sm:pr-60">
          <DialogTitle>{labels.title()}</DialogTitle>
          <DialogDescription>{labels.description()}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b p-2 sm:w-48 sm:flex-col sm:overflow-visible sm:border-b-0 sm:border-r sm:p-3">
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex shrink-0 items-center gap-2 rounded-md px-3 py-2 text-sm hover:bg-accent ${
                  activeTab === tab.id ? "bg-accent font-medium" : "text-muted-foreground"
                }`}
              >
                <tab.icon className="size-4" />
                {tab.label}
              </button>
            ))}
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 sm:p-6">
            {activeTab === "language" ? (
              <LanguageTabContent
                languageOptions={languageOptions}
                languagePref={languagePref}
                onLocaleChange={onLocaleChange}
              />
            ) : null}
            {activeTab === "spaceInstructions" ? (
              <div className="space-y-8">
                <SpaceInstructionsSettings canManage orpc={instructionsOrpc} spaceId="local" />
                {/* The other piece of space configuration a customer meets first:
                    which Doc/HTML page Home opens with. */}
                <div className="border-border border-t pt-6">
                  <SpaceWelcomeSettings canManage orpc={instructionsOrpc} spaceId="local" />
                </div>
              </div>
            ) : null}
            {activeTab === "branding" ? (
              <AppBrandingSettingsTab
                labels={brandingLabels}
                active={activeTab === "branding"}
                defaults={brandingDefaults}
              />
            ) : null}
            {activeTab === "filePreview" ? (
              <FilePreviewSettingsTab
                labels={filePreviewLabels}
                active={activeTab === "filePreview"}
              />
            ) : null}
            {activeTab === "vault" ? (
              <VaultSettingsTab labels={vaultLabels} active={activeTab === "vault"} />
            ) : null}
            {activeTab === "webhook" ? (
              <WebhookSettingsTab labels={webhookLabels} active={activeTab === "webhook"} />
            ) : null}
            {activeTab === "cloudConnect" ? (
              <CloudConnectSettingsTab
                labels={cloudConnectLabels}
                locale={locale}
                active={activeTab === "cloudConnect"}
              />
            ) : null}
          </div>
        </div>
        {promptPage ? (
          <div className="absolute top-2 right-12">
            <PageAgentPromptsButton
              agentIntegration={AGENT_INTEGRATION}
              key={promptPage}
              page={promptPage}
              path="/home"
            />
          </div>
        ) : null}
        <DialogClose
          aria-label={labels.close()}
          className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:bg-accent focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none"
          title={labels.close()}
        >
          <X aria-hidden="true" className="h-4 w-4" />
        </DialogClose>
      </DialogContent>
    </Dialog>
  );
}
