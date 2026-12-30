import { useQuery } from "@tanstack/react-query";
import type { NodeVO, RecordVO } from "busabase-contract/types";
import { Button } from "kui/button";
import { Dialog, DialogDescription, DialogHeader, DialogTitle } from "kui/dialog";
import { Input } from "kui/input";
import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { useCoreI18n } from "../../../i18n";
import { getRecordTitle } from "../helpers/change-request";
import { useDashboardOrpc } from "../orpc-context";
import { recordShareUrl } from "../utils/share-url";
import { DialogContent } from "./localized-dialog-content";
import { useRecordLayout } from "./record-layout";
import { restoreToolbarFocus } from "./record-toolbar-button";
import { ShareLinkActions } from "./share-link-actions";

function findNodeById(nodes: NodeVO[], nodeId: string): NodeVO | undefined {
  for (const node of nodes) {
    if (node.id === nodeId) return node;
    const child = findNodeById(node.children, nodeId);
    if (child) return child;
  }
  return undefined;
}

interface RecordShareDialogProps {
  record: RecordVO;
  onClose: () => void;
  returnFocusTo?: HTMLButtonElement;
}

export function RecordShareDialog({ record, onClose, returnFocusTo }: RecordShareDialogProps) {
  const messages = useCoreI18n();
  const orpc = useDashboardOrpc();
  const reading = useRecordLayout();
  const [shareCopied, setShareCopied] = useState(false);
  const nodesOptions = orpc?.nodes.list.queryOptions({});
  const nodesQuery = useQuery<NodeVO[]>({
    ...(nodesOptions ?? {
      queryKey: ["record-share", "unavailable", record.base.nodeId],
      queryFn: async () => [],
    }),
    enabled: Boolean(orpc),
  });
  const baseNode = findNodeById(nodesQuery.data ?? [], record.base.nodeId);
  const hasPublicLink = Boolean(baseNode?.shared || baseNode?.sharedViaAncestor);

  const recordUrl =
    typeof window === "undefined"
      ? null
      : recordShareUrl(
          window.location.href,
          record.base.nodeId,
          record.id,
          reading.layout?.id ?? "default",
        );

  const copyRecordUrl = async () => {
    if (!recordUrl) return;
    try {
      await navigator.clipboard.writeText(recordUrl);
      setShareCopied(true);
      toast.success(messages.share.linkCopied, {
        id: "record-link-copied",
        position: "bottom-center",
      });
    } catch {
      setShareCopied(false);
      toast.error(messages.share.failed);
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open
    >
      <DialogContent
        className="max-w-md"
        data-testid="record-share-dialog"
        onCloseAutoFocus={(event) => restoreToolbarFocus(event, returnFocusTo)}
      >
        <DialogHeader>
          <DialogTitle>{messages.share.recordLinkTitle}</DialogTitle>
          <DialogDescription>{getRecordTitle(record, messages)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2 rounded-md border border-border/70 p-3 text-sm">
            <p className="font-medium">{messages.share.recordPrivateTitle}</p>
            <p className="text-muted-foreground">{messages.share.recordPrivateHint}</p>
            <p className="text-muted-foreground">{messages.share.recordPublicHint}</p>
          </div>
          {recordUrl && (
            <div className="space-y-3">
              <div className="flex gap-2">
                <Input
                  aria-label={messages.share.recordLinkTitle}
                  className="min-w-0 flex-1"
                  readOnly
                  value={recordUrl}
                />
                <Button onClick={() => void copyRecordUrl()} type="button">
                  {shareCopied ? (
                    <Check aria-hidden="true" className="size-4" />
                  ) : (
                    <Copy aria-hidden="true" className="size-4" />
                  )}
                  {messages.share.copyLink}
                </Button>
              </div>
              {hasPublicLink && (
                <ShareLinkActions title={getRecordTitle(record, messages)} url={recordUrl} />
              )}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
