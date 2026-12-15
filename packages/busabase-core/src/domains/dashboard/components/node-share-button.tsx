"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { publicAccessOf } from "busabase-contract/domains";
import { Badge } from "kui/badge";
import { Button } from "kui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "kui/dialog";
import { Input } from "kui/input";
import { Label } from "kui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "kui/select";
import { Switch } from "kui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "kui/tabs";
import { Check, Copy, ExternalLink, FolderOpen, Globe2, Lock, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useLocation } from "wouter";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { formatDayKey, localDateToCalendarDay } from "../../base/utils/date-value";
import { FormPublicSubmissionModeSettings } from "../../form/components/form-public-submission-mode-settings";
import {
  expiryIsoForPreset,
  generateSharePassword,
  isSharePasswordLengthValid,
  nearestSharedAncestor,
  publicPreviewUrl,
  type ShareExpiryPreset,
  toDatetimeLocalValue,
} from "../utils/share-dialog-utils";
import { dashboardNodeShareUrl } from "../utils/share-url";
import { useIsAnonymousVisitor } from "../visitor-context";
import { DayTimePicker } from "./day-time-picker";
import {
  EmbedLinkSection,
  EmbedLinkStillLiveNotice,
  useActiveEmbedLinkCount,
  useCanManageEmbedLinks,
} from "./embed-link-section";
import { DialogContent } from "./localized-dialog-content";
import { ShareLinkActions } from "./share-link-actions";
import { useWorkspacePermissionLevel } from "./split-submit-button";

type NodeShareCapability = "read" | "submit";

export function NodeShareDialog({
  orpc,
  nodeId,
  nodeName,
  spaceId,
  nodeType,
  nodeSlug,
  viewerPermissionLevel,
  open,
  onOpenChange,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  nodeName: string;
  spaceId?: string;
  nodeType: string;
  nodeSlug: string;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const messages = useCoreI18n();
  const t = messages.share;
  const queryClient = useQueryClient();

  // Public sharing and Embed Links have independent node-capability gates.
  // A Form can be shared to the web but never embedded. Drive and Skill support
  // both public detail pages and Embed Links. An AirApp qualifies for both too:
  // its `publicAccess: "runtime"` resolves a public link through the relayed
  // runtime rather than an anonymous detail route (see the history note on
  // `airappNodeType`), and it is embeddable too. So neither gate may hide the
  // other's section. Both procedure families still require workspace
  // manage, so the dialog disappears when the viewer cannot manage sharing or
  // when both node-capability gates say no.
  const isAnonymous = useIsAnonymousVisitor();
  const workspacePermissionLevel = useWorkspacePermissionLevel();
  const permissionLevel = viewerPermissionLevel ?? workspacePermissionLevel;
  const canManageShareSettings = !isAnonymous && hasApiKeyLevel(permissionLevel, "manage");
  const canShareToWeb = canManageShareSettings && publicAccessOf(nodeType) !== "no";
  const embedTarget = useMemo(
    () => ({ type: "node" as const, typeId: nodeId, nodeType }),
    [nodeId, nodeType],
  );
  const canEmbed = useCanManageEmbedLinks(embedTarget);

  const shareQuery = useQuery({
    ...orpc.nodes.share.get.queryOptions({ input: { nodeId } }),
    // Don't ask about public-share settings for a type that can't have them —
    // this dialog opens for Drive/Skill purely for the embed half.
    enabled: canShareToWeb,
  });
  const share = shareQuery.data ?? null;
  const shareExpired = Boolean(share?.expiresAt && Date.parse(share.expiresAt) <= Date.now());
  const isPublic = share?.scope === "public" && !shareExpired;

  // A node with no share of its own can still be public: a shared ancestor's
  // link reaches everything under it (`recomputeEffectivePublicScope`). Showing
  // "Restricted" there is the misleading answer this dialog used to give, so
  // resolve the ancestor that actually gates it — the NEAREST ancestor carrying
  // its own live share, which is exactly the "nearer wins" rule the server
  // materializes. Built from two existing reads rather than a new endpoint:
  // `share.get` is public API and documents `null` for "never shared", and
  // `share.list` is already manage-gated like this dialog.
  const inheritedLookupEnabled = canShareToWeb && open && shareQuery.isSuccess && !isPublic;
  const ancestorsQuery = useQuery({
    ...orpc.nodes.ancestors.queryOptions({ input: { nodeId } }),
    enabled: inheritedLookupEnabled,
  });
  const sharedListQuery = useQuery({
    ...orpc.nodes.share.list.queryOptions({ input: {} }),
    enabled: inheritedLookupEnabled,
  });
  const inheritedFrom = useMemo(() => {
    if (isPublic) return null;
    const ancestorIds = ancestorsQuery.data?.ancestorIds;
    const sharedNodes = sharedListQuery.data;
    if (!ancestorIds || !sharedNodes) return null;
    return nearestSharedAncestor(ancestorIds, sharedNodes);
  }, [isPublic, ancestorsQuery.data, sharedListQuery.data]);
  const inheritedLookupPending =
    inheritedLookupEnabled && (ancestorsQuery.isPending || sharedListQuery.isPending);
  const inheritedLookupError =
    inheritedLookupEnabled && (ancestorsQuery.isError || sharedListQuery.isError);
  const [, setLocation] = useLocation();

  // Feeds the "turning the switch off does not revoke these" notice below. Same
  // query key as the embed section's own list, so React Query serves both from
  // a single request.
  const activeEmbedLinkCount = useActiveEmbedLinkCount(orpc, embedTarget, canEmbed && open);

  const setShare = useMutation(orpc.nodes.share.set.mutationOptions());

  // A Form carries a SECOND, form-specific gate next to the node's public
  // capability: `form.share.anonymousSubmit`. The server has always enforced it
  // (`submitForm` rejects an anonymous caller when it is false — see
  // form-ops.ts), but nothing in the UI could ever turn it off, so "public link,
  // but only signed-in people may submit" was reachable through the API alone.
  // Only fetched for Form nodes; every other type ignores this entirely.
  const isForm = nodeType === "form";
  const formQuery = useQuery({
    ...orpc.forms.getByNode.queryOptions({ input: { nodeId } }),
    enabled: isForm && open,
    retry: false,
  });
  const form = formQuery.data ?? null;
  const updateForm = useMutation(orpc.forms.update.mutationOptions());
  const [submissionModeError, setSubmissionModeError] = useState<string | null>(null);

  const handleSubmissionMode = async (submissionMode: "direct" | "review") => {
    if (!form || updateForm.isPending) return;
    setSubmissionModeError(null);
    try {
      const updated = await updateForm.mutateAsync({
        nodeId,
        share: { ...form.share, submissionMode },
      });
      queryClient.setQueryData(orpc.forms.getByNode.queryOptions({ input: { nodeId } }).queryKey, {
        ...form,
        share: updated.share,
        updatedAt: updated.updatedAt,
      });
      // The main Form route may read by slug while this dialog reads by id.
      await queryClient.invalidateQueries({ queryKey: orpc.forms.getByNode.key() });
      toast.success(t.updated);
    } catch {
      setSubmissionModeError(t.submissionModeFailed);
    }
  };

  const handleRequireSignIn = async (requireSignIn: boolean) => {
    if (!form) return;
    try {
      const updated = await updateForm.mutateAsync({
        nodeId,
        share: { ...form.share, anonymousSubmit: !requireSignIn },
      });
      queryClient.setQueryData(orpc.forms.getByNode.queryOptions({ input: { nodeId } }).queryKey, {
        ...form,
        share: updated.share,
        updatedAt: updated.updatedAt,
      });
      await queryClient.invalidateQueries({ queryKey: orpc.forms.getByNode.key() });
      toast.success(t.updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  // Local drafts for the optional fields. The password draft only exists while
  // "Change" is open — turning protection on generates the password instead;
  // expiry is a local `YYYY-MM-DDTHH:mm` string (from DayTimePicker) converted
  // to ISO on submit.
  const [passwordEditing, setPasswordEditing] = useState(false);
  const [passwordDraft, setPasswordDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const [linkAndPasswordCopied, setLinkAndPasswordCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<"share" | "embed">(canShareToWeb ? "share" : "embed");
  const [expiryPreset, setExpiryPreset] = useState<ShareExpiryPreset>("never");
  const [customExpiry, setCustomExpiry] = useState("");
  const locale = useCoreLocale();
  const customExpiryText = customExpiry
    ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
        new Date(customExpiry),
      )
    : null;
  const [hasUncopiedEmbedSecret, setHasUncopiedEmbedSecret] = useState(false);
  const submittedExpiryRef = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (share?.expiresAt === submittedExpiryRef.current) {
      setCustomExpiry(toDatetimeLocalValue(share?.expiresAt));
      submittedExpiryRef.current = undefined;
      return;
    }
    if (!share?.expiresAt) {
      setExpiryPreset("never");
      setCustomExpiry("");
      return;
    }
    setExpiryPreset("custom");
    setCustomExpiry(toDatetimeLocalValue(share.expiresAt));
  }, [share?.expiresAt]);

  const publicUrl = useMemo(() => {
    if (typeof window === "undefined") return null;
    return dashboardNodeShareUrl({
      currentHref: window.location.href,
      spaceId,
      nodeType,
      nodeSlug: nodeType === "base" ? nodeId : nodeSlug,
    });
  }, [spaceId, nodeId, nodeType, nodeSlug]);

  // Both the share row itself AND the node listings: `NodeVO.shared` is what
  // draws the sidebar's "shared publicly" marker, so publishing/revoking here
  // has to refresh the tree (and Favorites, built from the same rows) or the
  // marker would lag a full page load behind the switch the user just flipped.
  // `nodes.list` is keyed by its input (the sidebar's lazy per-folder fetches
  // each have their own entry), so this invalidates the whole `nodes.list`
  // prefix rather than one input.
  const invalidate = async () => {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: orpc.nodes.share.get.queryOptions({ input: { nodeId } }).queryKey,
      }),
      queryClient.invalidateQueries({ queryKey: orpc.nodes.list.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.nodes.listFavorites.key() }),
      ...(isForm ? [queryClient.invalidateQueries({ queryKey: orpc.forms.getByNode.key() })] : []),
      // Descendants' dialogs read their inherited state off this list.
      queryClient.invalidateQueries({ queryKey: orpc.nodes.share.list.key() }),
    ]);
  };

  const handleToggle = async (next: boolean) => {
    try {
      // The Form's own gate must be ready before publishing the node link.
      // Revoking the node link closes public access without losing Form policy.
      if (next && isForm) {
        if (!form) {
          toast.error(t.loadFailed);
          return;
        }
        const updated = await updateForm.mutateAsync({
          nodeId,
          share: { ...form.share, isPublic: true },
        });
        queryClient.setQueryData(
          orpc.forms.getByNode.queryOptions({ input: { nodeId } }).queryKey,
          { ...form, share: updated.share, updatedAt: updated.updatedAt },
        );
      }
      await setShare.mutateAsync({
        nodeId,
        scope: next ? "public" : "none",
        ...(next && isForm && !share ? { capability: "submit" as const } : {}),
        ...(next && shareExpired ? { expiresAt: null } : {}),
      });
      await invalidate();
      toast.success(next ? t.enabled : t.disabled);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  const handleCapability = async (capability: NodeShareCapability) => {
    try {
      await setShare.mutateAsync({ nodeId, scope: "public", capability });
      await invalidate();
      toast.success(t.updated);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  // `null` removes the password. Returns whether it saved, so the editor only
  // closes on success and a rejected value stays in the box to be fixed.
  const handlePassword = async (password: string | null): Promise<boolean> => {
    try {
      await setShare.mutateAsync({ nodeId, scope: "public", password });
      await invalidate();
      toast.success(t.updated);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
      return false;
    }
  };

  // Feishu-style: switching protection on does not ask the owner to invent a
  // password — it generates one and shows it, ready to copy with the link.
  const handlePasswordToggle = async (next: boolean) => {
    setPasswordEditing(false);
    setPasswordDraft("");
    await handlePassword(next ? generateSharePassword() : null);
  };

  const startPasswordEdit = () => {
    setPasswordDraft(share?.password ?? "");
    setPasswordEditing(true);
  };

  const cancelPasswordEdit = () => {
    setPasswordEditing(false);
    setPasswordDraft("");
  };

  const savePasswordDraft = async () => {
    if (!isSharePasswordLengthValid(passwordDraft)) return;
    if (await handlePassword(passwordDraft)) cancelPasswordEdit();
  };

  const handleExpiry = async (preset: ShareExpiryPreset, customValue = customExpiry) => {
    if (preset === "custom" && !customValue) return;
    const expiresAt = expiryIsoForPreset(preset, customValue);
    submittedExpiryRef.current = expiresAt;
    try {
      await setShare.mutateAsync({ nodeId, scope: "public", expiresAt });
      await invalidate();
      toast.success(t.updated);
    } catch (err) {
      submittedExpiryRef.current = undefined;
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  const handleExpiryPreset = (preset: ShareExpiryPreset) => {
    setExpiryPreset(preset);
    if (preset !== "custom") void handleExpiry(preset);
  };

  const handleCopy = async () => {
    if (!publicUrl) return;
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      toast.success(t.linkCopied);
      setTimeout(() => setCopied(false), 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  // One paste carries everything a recipient needs; the password stays out of
  // the URL so it never lands in browser history or server logs.
  const handleCopyLinkAndPassword = async () => {
    if (!publicUrl || !share?.password) return;
    try {
      await navigator.clipboard.writeText(
        fmt(t.linkAndPasswordClipboard, { url: publicUrl, password: share.password }),
      );
      setLinkAndPasswordCopied(true);
      toast.success(t.linkAndPasswordCopied);
      setTimeout(() => setLinkAndPasswordCopied(false), 1500);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t.failed);
    }
  };

  const busy = setShare.isPending || updateForm.isPending;
  const passwordDraftInvalid =
    passwordDraft.length > 0 && !isSharePasswordLengthValid(passwordDraft);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && hasUncopiedEmbedSecret && !window.confirm(t.closeUncopiedEmbedConfirm)) {
      return;
    }
    if (!nextOpen) setHasUncopiedEmbedSecret(false);
    onOpenChange(nextOpen);
  };

  // Keep direct call sites fail-closed too. Menus apply the same capability
  // before opening this dialog, but the dialog is a public component and must
  // never mint a dead link for an unsupported node type on its own. Nothing to
  // offer at all = render nothing, rather than an empty shell.
  if (!canShareToWeb && !canEmbed) return null;

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      {/* The embed half roughly doubles this dialog's height on a node that
          already has links, so it has to be able to scroll — same treatment
          every other tall dialog in this folder gets. */}
      <DialogContent
        className="max-h-[85vh] max-w-lg overflow-y-auto"
        data-testid="node-share-dialog"
        showCloseButton={false}
      >
        <button
          aria-label={t.close}
          className="absolute right-4 top-4 rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 disabled:pointer-events-none data-[state=open]:bg-accent data-[state=open]:text-muted-foreground"
          onClick={() => handleOpenChange(false)}
          type="button"
        >
          <X aria-hidden="true" className="h-4 w-4" />
          <span className="sr-only">{t.close}</span>
        </button>
        <DialogHeader>
          <DialogTitle>{t.dialogTitle}</DialogTitle>
          <DialogDescription>{nodeName}</DialogDescription>
        </DialogHeader>

        <Tabs onValueChange={(value) => setActiveTab(value as "share" | "embed")} value={activeTab}>
          {canShareToWeb && canEmbed && (
            <TabsList className="grid w-full grid-cols-2" data-testid="share-dialog-tabs">
              <TabsTrigger value="share">{t.shareLinkTab}</TabsTrigger>
              <TabsTrigger value="embed">
                {t.embedTab}
                {activeEmbedLinkCount > 0 && (
                  <Badge className="ml-1.5" variant="secondary">
                    {activeEmbedLinkCount}
                  </Badge>
                )}
              </TabsTrigger>
            </TabsList>
          )}

          {canShareToWeb && (
            <TabsContent className="mt-4 space-y-5" value="share">
              {/* Share-to-web toggle */}
              {shareQuery.isPending || inheritedLookupPending ? (
                <div
                  aria-live="polite"
                  className="py-8 text-center text-muted-foreground text-sm"
                  role="status"
                >
                  {t.loading}
                </div>
              ) : shareQuery.isError || inheritedLookupError ? (
                <div className="rounded-md border border-destructive/30 p-3 text-sm">
                  <p className="font-medium">{t.loadFailed}</p>
                  <Button
                    className="mt-2"
                    onClick={() => {
                      void shareQuery.refetch();
                      if (inheritedLookupEnabled) {
                        void ancestorsQuery.refetch();
                        void sharedListQuery.refetch();
                      }
                    }}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    {t.retry}
                  </Button>
                </div>
              ) : inheritedFrom ? (
                <>
                  {/* Public through an ancestor. No switch: this node has no
                      grant of its own to turn off, and turning one ON here
                      would leave a second share behind that keeps this node
                      public after the folder is closed. The honest controls
                      are "copy the link that already works" and "go to the
                      share that governs it". */}
                  <div
                    className="flex items-start gap-3 rounded-md border border-border/60 p-3"
                    data-testid="node-share-inherited"
                  >
                    <div className="mt-0.5 rounded-md bg-muted p-2">
                      <Globe2 aria-hidden="true" className="size-4" />
                    </div>
                    <div className="flex min-w-0 flex-col gap-1">
                      <span className="font-medium text-sm">
                        {fmt(t.inheritedTitle, { name: inheritedFrom.name })}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {fmt(t.inheritedHint, { name: inheritedFrom.name })}
                      </span>
                      <Button
                        className="mt-1 self-start"
                        data-testid="node-share-open-ancestor"
                        onClick={() => {
                          handleOpenChange(false);
                          setLocation(`/${inheritedFrom.type}/${inheritedFrom.slug}`);
                        }}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        <FolderOpen aria-hidden="true" className="size-3.5" />
                        {fmt(t.openAncestor, { name: inheritedFrom.name })}
                      </Button>
                    </div>
                  </div>
                  {publicUrl && (
                    <div className="space-y-2">
                      <Label className="font-medium text-sm">{t.linkLabel}</Label>
                      <div className="flex items-center gap-2">
                        <Input
                          className="h-9 flex-1"
                          data-testid="node-share-public-url"
                          readOnly
                          value={publicUrl}
                        />
                        <Button
                          data-testid="node-share-copy-link"
                          onClick={handleCopy}
                          type="button"
                        >
                          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                          {t.copyLink}
                        </Button>
                      </div>
                      <ShareLinkActions title={nodeName} url={publicUrl} />
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between gap-4 rounded-md border border-border/60 p-3">
                    <div className="flex min-w-0 items-start gap-3">
                      <div className="mt-0.5 rounded-md bg-muted p-2">
                        {isPublic ? (
                          <Globe2 aria-hidden="true" className="size-4" />
                        ) : (
                          <Lock aria-hidden="true" className="size-4" />
                        )}
                      </div>
                      <Label className="flex flex-col gap-1" htmlFor="node-share-public">
                        <span className="font-medium text-sm">
                          {isPublic ? t.anyoneWithLink : t.restricted}
                        </span>
                        <span className="text-muted-foreground text-xs">
                          {/* An AirApp is a program, so "anyone with the link can open
                    this" understates what sharing does: the visitor's browser
                    downloads and RUNS its files. Say so where the decision is
                    made, not in a doc nobody reads. */}
                          {nodeType === "airapp" ? t.shareToWebAirAppHint : t.shareToWebHint}
                        </span>
                      </Label>
                    </div>
                    <Switch
                      checked={isPublic}
                      disabled={busy || (isForm && !form)}
                      id="node-share-public"
                      onCheckedChange={handleToggle}
                    />
                  </div>
                  {isForm && formQuery.isError && !isPublic ? (
                    <div className="space-y-2" role="alert">
                      <p className="text-destructive text-sm">{t.loadFailed}</p>
                      <Button
                        disabled={formQuery.isFetching}
                        onClick={() => void formQuery.refetch()}
                        variant="outline"
                      >
                        {t.retry}
                      </Button>
                    </div>
                  ) : null}

                  {/* THE MENTAL-MODEL FIX. The switch above is the only kill switch a
              human can see, and it does not touch `busabase_embed_links` — an
              agent may have minted a capability URL through MCP hours ago, and
              it stays live. Saying nothing here means the product teaches that
              "share is off" equals "nobody outside can see this", which is
              false. Only shown when there is actually something still live. */}
                  {canShareToWeb && !isPublic && (
                    <EmbedLinkStillLiveNotice count={activeEmbedLinkCount} />
                  )}

                  {isPublic && publicUrl && (
                    <div className="space-y-2">
                      <Label className="font-medium text-sm">{t.linkLabel}</Label>
                      <div className="flex items-center gap-2">
                        <Input
                          className="h-9 flex-1"
                          data-testid="node-share-public-url"
                          readOnly
                          value={publicUrl}
                        />
                        <Button
                          data-testid="node-share-copy-link"
                          onClick={handleCopy}
                          type="button"
                        >
                          {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                          {t.copyLink}
                        </Button>
                      </div>
                      <ShareLinkActions title={nodeName} url={publicUrl} />
                      <Button
                        className="px-0"
                        data-testid="node-share-preview"
                        onClick={() =>
                          window.open(publicPreviewUrl(publicUrl), "_blank", "noopener,noreferrer")
                        }
                        size="sm"
                        type="button"
                        variant="link"
                      >
                        <ExternalLink aria-hidden="true" className="size-3.5" />
                        {t.previewAsVisitor}
                      </Button>
                      {isForm && (share?.capability ?? "read") === "submit" ? (
                        <p className="text-muted-foreground text-xs">{t.formPreviewSubmitHint}</p>
                      ) : null}
                    </div>
                  )}

                  {isPublic && (
                    <div
                      className="space-y-4 border-border/60 border-t pt-4"
                      data-testid="node-share-settings"
                    >
                      <div>
                        <h3 className="font-medium text-sm">{t.settingsTitle}</h3>
                        <p className="text-muted-foreground text-xs">{t.settingsHint}</p>
                      </div>
                      {/* Capability — only where "submit" is a real option. The server
                  only ever routes ONE procedure through the submit tier
                  (`forms.submit`), so on every other type this select offered a
                  choice with no effect: you could pick "Allow submissions", it
                  saved, and nothing anywhere behaved differently. */}
                      {publicAccessOf(nodeType) === "submit" && (
                        <div className="flex items-center justify-between gap-3">
                          <Label className="font-medium text-sm">{t.capabilityLabel}</Label>
                          <Select
                            onValueChange={(value) =>
                              handleCapability(value as NodeShareCapability)
                            }
                            value={share?.capability ?? "read"}
                          >
                            <SelectTrigger className="h-8 w-44">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="read">{t.capabilityRead}</SelectItem>
                              <SelectItem value="submit">{t.capabilitySubmit}</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      )}

                      {/* Only meaningful once the link may submit at all — on a
                  view-only link there is nothing to require a sign-in for. */}
                      {isForm && (share?.capability ?? "read") === "submit" ? (
                        form ? (
                          <FormPublicSubmissionModeSettings
                            disabled={busy || updateForm.isPending}
                            error={submissionModeError}
                            onChange={handleSubmissionMode}
                            saving={updateForm.isPending}
                            value={form.share.submissionMode ?? "direct"}
                          />
                        ) : formQuery.isError ? (
                          <div className="space-y-2" role="alert">
                            <p className="text-destructive text-sm">{t.loadFailed}</p>
                            <Button onClick={() => void formQuery.refetch()} variant="outline">
                              {t.retry}
                            </Button>
                          </div>
                        ) : (
                          <p className="text-muted-foreground text-sm" role="status">
                            {t.loading}
                          </p>
                        )
                      ) : null}
                      {isForm && form && (share?.capability ?? "read") === "submit" && (
                        <div className="flex items-start justify-between gap-3">
                          <Label
                            className="flex flex-col gap-1"
                            htmlFor="node-share-require-signin"
                          >
                            <span className="font-medium text-sm">{t.requireSignInLabel}</span>
                            <span className="text-muted-foreground text-xs">
                              {t.requireSignInHint}
                            </span>
                          </Label>
                          <Switch
                            checked={!form.share.anonymousSubmit}
                            data-testid="node-share-require-signin"
                            disabled={busy || updateForm.isPending}
                            id="node-share-require-signin"
                            onCheckedChange={handleRequireSignIn}
                          />
                        </div>
                      )}

                      {/* Password. Shown in plaintext to the people who can open
                  this dialog (node managers — the server returns it to no one
                  else), so the link and its password can be sent together at
                  any time, not only at the moment it was set. */}
                      <div className="space-y-2" data-testid="node-share-password">
                        <div className="flex items-start justify-between gap-3">
                          <Label
                            className="flex flex-col gap-1"
                            htmlFor="node-share-password-switch"
                          >
                            <span className="font-medium text-sm">{t.passwordProtectionLabel}</span>
                            <span className="text-muted-foreground text-xs">
                              {t.passwordProtectionHint}
                            </span>
                          </Label>
                          <Switch
                            checked={share?.hasPassword ?? false}
                            data-testid="node-share-password-switch"
                            disabled={busy}
                            id="node-share-password-switch"
                            onCheckedChange={handlePasswordToggle}
                          />
                        </div>

                        {share?.hasPassword &&
                          (passwordEditing ? (
                            <div className="space-y-1.5">
                              <div className="flex items-center gap-2">
                                <Input
                                  aria-describedby="node-share-password-length"
                                  aria-invalid={passwordDraftInvalid}
                                  aria-label={t.passwordLabel}
                                  autoComplete="off"
                                  autoFocus
                                  className="h-8 flex-1 font-mono"
                                  data-testid="node-share-password-input"
                                  id="node-share-password"
                                  onChange={(e) => setPasswordDraft(e.target.value)}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") void savePasswordDraft();
                                  }}
                                  type="text"
                                  value={passwordDraft}
                                />
                                <Button
                                  data-testid="node-share-password-save"
                                  disabled={busy || !isSharePasswordLengthValid(passwordDraft)}
                                  onClick={() => void savePasswordDraft()}
                                  size="sm"
                                  type="button"
                                >
                                  {t.passwordSave}
                                </Button>
                                <Button
                                  data-testid="node-share-password-cancel"
                                  disabled={busy}
                                  onClick={cancelPasswordEdit}
                                  size="sm"
                                  type="button"
                                  variant="outline"
                                >
                                  {t.passwordCancel}
                                </Button>
                              </div>
                              <p
                                className={
                                  passwordDraftInvalid
                                    ? "text-destructive text-xs"
                                    : "text-muted-foreground text-xs"
                                }
                                id="node-share-password-length"
                              >
                                {t.passwordLengthHint}
                              </p>
                            </div>
                          ) : share.password !== null ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <code
                                className="rounded-md bg-muted px-2 py-1 font-mono text-sm tracking-widest"
                                data-testid="node-share-password-value"
                              >
                                {share.password}
                              </code>
                              <Button
                                data-testid="node-share-password-edit"
                                disabled={busy}
                                onClick={startPasswordEdit}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {t.passwordChange}
                              </Button>
                              {publicUrl && (
                                <Button
                                  data-testid="node-share-copy-link-and-password"
                                  onClick={handleCopyLinkAndPassword}
                                  size="sm"
                                  type="button"
                                >
                                  {linkAndPasswordCopied ? (
                                    <Check className="size-4" />
                                  ) : (
                                    <Copy className="size-4" />
                                  )}
                                  {t.copyLinkAndPassword}
                                </Button>
                              )}
                            </div>
                          ) : (
                            // Locked before passwords became retrievable: only
                            // the hash exists, so there is nothing to show.
                            <div className="flex items-start justify-between gap-3">
                              <p
                                className="text-muted-foreground text-xs"
                                data-testid="node-share-password-legacy"
                              >
                                {t.passwordLegacy}
                              </p>
                              <Button
                                data-testid="node-share-password-edit"
                                disabled={busy}
                                onClick={startPasswordEdit}
                                size="sm"
                                type="button"
                                variant="outline"
                              >
                                {t.passwordChange}
                              </Button>
                            </div>
                          ))}
                      </div>

                      {/* Expiry */}
                      <div className="space-y-1.5">
                        <Label className="font-medium text-sm" htmlFor="node-share-expiry">
                          {t.expiryLabel}
                        </Label>
                        <Select
                          onValueChange={(value) => handleExpiryPreset(value as ShareExpiryPreset)}
                          value={expiryPreset}
                        >
                          <SelectTrigger
                            className="h-8"
                            id="node-share-expiry"
                            data-testid="node-share-expiry-preset"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="never">{t.expiryNever}</SelectItem>
                            <SelectItem value="1-day">{t.expiryOneDay}</SelectItem>
                            <SelectItem value="7-days">{t.expirySevenDays}</SelectItem>
                            <SelectItem value="30-days">{t.expiryThirtyDays}</SelectItem>
                            <SelectItem value="custom">{t.expiryCustom}</SelectItem>
                          </SelectContent>
                        </Select>
                        {expiryPreset === "custom" && (
                          <div className="flex items-center gap-2">
                            <DayTimePicker
                              ariaLabel={t.expiryCustom}
                              className="h-8 flex-1"
                              dataAttributes={{ "data-testid": "node-share-custom-expiry" }}
                              day={customExpiry.slice(0, 10)}
                              disabled={busy}
                              id="node-share-custom-expiry"
                              includeTime
                              minDay={formatDayKey(localDateToCalendarDay(new Date()))}
                              onPick={(day, time) => setCustomExpiry(`${day}T${time}`)}
                              text={customExpiryText}
                              time={customExpiry.slice(11, 16)}
                            />
                            <Button
                              disabled={busy || !customExpiry}
                              onClick={() => handleExpiry("custom")}
                              size="sm"
                              type="button"
                            >
                              {t.apply}
                            </Button>
                          </div>
                        )}
                        <p className="text-muted-foreground text-xs">{t.expiryHint}</p>
                      </div>
                    </div>
                  )}
                </>
              )}
            </TabsContent>
          )}

          {/* "Embed on another site" — the capability-URL half. Gates itself
              (anonymous visitor / non-manager / non-embeddable type all render
              nothing), so there is no second copy of that policy here. */}
          {canEmbed && (
            <TabsContent className="mt-4 data-[state=inactive]:hidden" forceMount value="embed">
              <EmbedLinkSection
                divider={false}
                enabled={open}
                onUncopiedSecretChange={setHasUncopiedEmbedSecret}
                orpc={orpc}
                target={embedTarget}
              />
            </TabsContent>
          )}
        </Tabs>

        <DialogFooter>
          <Button onClick={() => handleOpenChange(false)} type="button" variant="outline">
            {t.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
