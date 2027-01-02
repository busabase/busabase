"use client";

// A File node's versions: the topbar History button and the dialog it opens.
//
// Uploading a new version writes `nodes.updateContent({ kind: "file", assetId })`
// — the same Change Request every content write is: it lands at once with write
// access and waits for review otherwise. The node keeps its id, link, name and
// place in the tree; the replaced file stays listed here (`files.listVersions`)
// to download or make current again, which is that same write with the earlier
// version's `assetId`.

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  type ApiKeyPermissionLevel,
  hasApiKeyLevel,
} from "busabase-contract/access-control/api-key-level";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import type { ChangeRequestVO, FileVersionVO } from "busabase-contract/types";
import { Badge } from "kui/badge";
import { Button } from "kui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "kui/dialog";
import { Download, History, Upload } from "lucide-react";
import { markdownOneLine, markdownWithoutMarks } from "openlib/utils/markdown-preview";
import { type ChangeEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { fmt, useCoreI18n, useCoreLocale } from "../../../i18n";
import { fileVersionsMessages } from "../../../i18n/file-versions";
import { presentCoreError } from "../../../i18n/localize-error";
import { useAssetDownloadUrlBuilder } from "../../assets/hooks/asset-content-url-context";
import { PersonName } from "../../people/components/person-name";
import { toUserRef } from "../../people/utils/person-ref";
import { formatAttachmentSize, formatFullTime } from "../helpers/format";
import { useFileTreeAssetUpload } from "../hooks/use-file-tree-asset-upload";
import { useNodePermissionLevel } from "../hooks/use-node-permission-level";
import { useIsAnonymousVisitor } from "../visitor-context";
import { DialogContent } from "./localized-dialog-content";
import { ShimmerSkeleton as Skeleton } from "./shimmer-skeleton";

type UploadState = { phase: "uploading"; progress: number } | { phase: "confirming" } | null;

const isMerged = (changeRequest: ChangeRequestVO) => changeRequest.status === "merged";

function useFileVersionsCopy() {
  return fileVersionsMessages[useCoreLocale()];
}

function VersionRow({
  version,
  number,
  canChange,
  pending,
  onMakeCurrent,
}: {
  version: FileVersionVO;
  number: number;
  canChange: boolean;
  pending: boolean;
  onMakeCurrent: (version: FileVersionVO) => void;
}) {
  const locale = useCoreLocale();
  const copy = useFileVersionsCopy();
  const buildDownloadUrl = useAssetDownloadUrlBuilder();
  return (
    <li
      className="flex items-start justify-between gap-3 px-3 py-2.5"
      data-current={version.current ? "true" : undefined}
      data-testid="file-version-row"
    >
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">
            {fmt(copy.versionNumber, { number })}
          </span>
          <span className="truncate font-medium text-sm" title={version.fileName}>
            {version.fileName}
          </span>
          {version.current ? (
            <Badge className="shrink-0" variant="secondary">
              {copy.current}
            </Badge>
          ) : version.kind === "created" ? (
            <Badge className="shrink-0" variant="outline">
              {copy.original}
            </Badge>
          ) : null}
        </div>
        <div className="mt-0.5 text-muted-foreground text-xs">
          {formatAttachmentSize(version.size)}
          {version.author ? (
            <>
              {" · "}
              <PersonName className="" user={toUserRef(version.author)} />
            </>
          ) : null}
          {" · "}
          {formatFullTime(version.createdAt, locale)}
        </div>
        {version.message ? (
          <div
            className="mt-0.5 truncate text-muted-foreground text-xs"
            title={markdownWithoutMarks(version.message)}
          >
            {markdownOneLine(version.message)}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button asChild size="icon-sm" title={copy.download} variant="ghost">
          <a
            aria-label={`${copy.download} ${version.fileName}`}
            download={version.fileName}
            href={buildDownloadUrl(version.assetId, version.fileName)}
          >
            <Download aria-hidden className="size-3.5" />
          </a>
        </Button>
        {canChange && !version.current ? (
          <Button
            data-testid="file-version-make-current"
            disabled={pending}
            onClick={() => onMakeCurrent(version)}
            size="sm"
            type="button"
            variant="outline"
          >
            {pending ? copy.makingCurrent : copy.makeCurrent}
          </Button>
        ) : null}
      </div>
    </li>
  );
}

export function FileVersionsDialog({
  open,
  onOpenChange,
  orpc,
  nodeId,
  viewerPermissionLevel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  orpc: BusabaseQueryUtils;
  nodeId: string;
  /** What this viewer may do on the File; the workspace level when absent. */
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}) {
  const messages = useCoreI18n();
  const locale = useCoreLocale();
  const copy = useFileVersionsCopy();
  const queryClient = useQueryClient();
  const isAnonymous = useIsAnonymousVisitor();
  const permissionLevel = useNodePermissionLevel({ viewerPermissionLevel });
  // The server is the authority (`changeRequest` on the node); this only keeps
  // a reader from being offered buttons that would be refused.
  const canChange = !isAnonymous && hasApiKeyLevel(permissionLevel, "changeRequest");
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploadState, setUploadState] = useState<UploadState>(null);
  const [switchingAssetId, setSwitchingAssetId] = useState<string | null>(null);
  const uploadAsset = useFileTreeAssetUpload(orpc, { context: "file-node" });
  const updateContent = useMutation(orpc.nodes.updateContent.mutationOptions());

  const versionsQuery = useQuery({
    ...orpc.files.listVersions.queryOptions({ input: { nodeId } }),
    enabled: open,
  });
  const versions = versionsQuery.data?.versions ?? [];

  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.files.listVersions.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.nodes.get.key() }),
    ]);
  };

  const writeVersion = async (assetId: string, message: string) =>
    updateContent.mutateAsync({ nodeId, content: { kind: "file", assetId }, message });

  const handleFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Reset so choosing the same file again still fires `change`.
    event.target.value = "";
    if (!file) return;
    setUploadState({ phase: "uploading", progress: 0 });
    try {
      const uploaded = await uploadAsset(file, {
        onPhase: (phase) =>
          setUploadState(
            phase === "confirming" ? { phase: "confirming" } : { phase: "uploading", progress: 0 },
          ),
        onProgress: (progress) => setUploadState({ phase: "uploading", progress }),
      });
      if (!uploaded.assetId) throw new Error(copy.uploadFailed);
      setUploadState({ phase: "confirming" });
      const changeRequest = await writeVersion(
        uploaded.assetId,
        fmt(copy.uploadMessage, { fileName: file.name }),
      );
      toast.success(isMerged(changeRequest) ? copy.uploaded : copy.submitted);
      await refresh();
    } catch (error) {
      toast.error(presentCoreError(messages, locale, error, copy.uploadFailed));
    } finally {
      setUploadState(null);
    }
  };

  const makeCurrent = async (version: FileVersionVO) => {
    setSwitchingAssetId(version.assetId);
    try {
      const changeRequest = await writeVersion(
        version.assetId,
        fmt(copy.makeCurrentMessage, { fileName: version.fileName }),
      );
      toast.success(
        isMerged(changeRequest)
          ? fmt(copy.madeCurrent, { fileName: version.fileName })
          : copy.submitted,
      );
      await refresh();
    } catch (error) {
      toast.error(presentCoreError(messages, locale, error, copy.makeCurrentFailed));
    } finally {
      setSwitchingAssetId(null);
    }
  };

  const busy = uploadState !== null || switchingAssetId !== null;

  return (
    <Dialog onOpenChange={(next) => (busy ? undefined : onOpenChange(next))} open={open}>
      <DialogContent
        className="flex max-h-[85vh] max-w-2xl flex-col"
        data-testid="file-versions-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History aria-hidden className="size-4" />
            {copy.title}
          </DialogTitle>
          <DialogDescription>{copy.description}</DialogDescription>
        </DialogHeader>
        {canChange ? (
          <div className="flex items-center gap-3">
            <input
              className="hidden"
              data-testid="file-version-input"
              onChange={handleFile}
              ref={inputRef}
              type="file"
            />
            <Button
              data-testid="file-version-upload"
              disabled={busy}
              onClick={() => inputRef.current?.click()}
              size="sm"
              type="button"
            >
              <Upload aria-hidden className="size-3.5" />
              {copy.upload}
            </Button>
            {uploadState ? (
              <span aria-live="polite" className="text-muted-foreground text-xs" role="status">
                {uploadState.phase === "uploading"
                  ? fmt(copy.uploading, { progress: uploadState.progress })
                  : copy.confirming}
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
          {versionsQuery.isLoading ? (
            <div aria-busy className="space-y-2 py-1">
              <span className="sr-only">{copy.loading}</span>
              <Skeleton className="h-12 w-full" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : versionsQuery.error ? (
            <div
              className="rounded-md border border-rejected/35 bg-rejected/17 px-3 py-2.5 text-rejected-strong text-sm dark:text-rejected-soft"
              role="alert"
            >
              {presentCoreError(messages, locale, versionsQuery.error, copy.loadFailed)}
            </div>
          ) : (
            <>
              <ul className="divide-y rounded-md border" data-testid="file-version-list">
                {versions.map((version, index) => (
                  <VersionRow
                    canChange={canChange}
                    // Newest first; numbered oldest = 1, so a number never moves
                    // once given. Index-keyed: a restore repeats an assetId.
                    key={`${version.assetId}-${versions.length - index}`}
                    number={versions.length - index}
                    onMakeCurrent={(next) => void makeCurrent(next)}
                    pending={switchingAssetId === version.assetId}
                    version={version}
                  />
                ))}
              </ul>
              {versions.length === 1 ? (
                <p className="mt-2 text-muted-foreground text-xs">{copy.onlyOne}</p>
              ) : null}
            </>
          )}
        </div>
        <DialogFooter>
          <Button
            disabled={busy}
            onClick={() => onOpenChange(false)}
            type="button"
            variant="outline"
          >
            {copy.close}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Topbar entry for a File node: opens its version history. */
export function FileVersionsButton({
  orpc,
  nodeId,
  viewerPermissionLevel,
}: {
  orpc: BusabaseQueryUtils;
  nodeId: string;
  viewerPermissionLevel?: ApiKeyPermissionLevel;
}) {
  const copy = useFileVersionsCopy();
  const isAnonymous = useIsAnonymousVisitor();
  const [open, setOpen] = useState(false);
  if (isAnonymous) return null;
  return (
    <>
      <Button
        aria-label={copy.button}
        data-testid="file-versions-button"
        onClick={() => setOpen(true)}
        size="icon-sm"
        title={copy.button}
        type="button"
        variant="outline"
      >
        <History aria-hidden className="size-3.5" />
      </Button>
      {open ? (
        <FileVersionsDialog
          nodeId={nodeId}
          onOpenChange={setOpen}
          open={open}
          orpc={orpc}
          viewerPermissionLevel={viewerPermissionLevel}
        />
      ) : null}
    </>
  );
}
