"use client";

import { useQuery } from "@tanstack/react-query";
import type { BusabaseQueryUtils } from "busabase-contract/api-client/react-query";
import { parseWorkflowApprovers } from "busabase-contract/domains/workflow/run";
import { Button } from "kui/button";
import { Input } from "kui/input";
import { Popover, PopoverContent, PopoverTrigger } from "kui/popover";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { fmt, useCoreI18n } from "../../../i18n";

interface Props {
  orpc: BusabaseQueryUtils;
  value: string;
  onChange: (approver: string) => void;
}

export function WorkflowApproverPicker({ orpc, value, onChange }: Props) {
  const messages = useCoreI18n();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState(false);
  const membersQuery = useQuery(orpc.spaces.members.queryOptions());
  const named = parseWorkflowApprovers(value);
  const members = membersQuery.data ?? [];
  const choices = members.filter(
    (member) =>
      Boolean(member.email) &&
      !named.some((email) => email.toLowerCase() === member.email?.toLowerCase()) &&
      `${member.name ?? ""} ${member.email ?? ""}`.toLowerCase().includes(search.toLowerCase()),
  );
  return (
    <div className="grid min-w-0 gap-2" data-workflow-approver-picker="">
      {named.length ? (
        <div className="flex flex-wrap gap-1">
          {named.map((email) => {
            const member = members.find(
              (item) => item.email?.toLowerCase() === email.toLowerCase(),
            );
            const label = member?.name || email;
            return (
              <span
                key={email}
                className="inline-flex max-w-full items-center gap-1 rounded border border-border bg-muted px-2 py-1 text-xs"
                title={email}
              >
                <span className="min-w-0 truncate">{label}</span>
                <button
                  type="button"
                  aria-label={fmt(messages.base.removeMember, { name: label })}
                  onClick={() => {
                    onChange(
                      value
                        .split(/[\s,;]+/)
                        .filter((token) => token && token.toLowerCase() !== email.toLowerCase())
                        .join(", "),
                    );
                  }}
                >
                  <X className="size-3" />
                </button>
              </span>
            );
          })}
        </div>
      ) : null}
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="w-full justify-start">
            <Plus className="size-4" />
            {messages.richNodes.addApprover}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-72 max-w-[80vw] p-2">
          <Input
            aria-label={messages.base.searchMembers}
            placeholder={messages.base.searchMembers}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="mt-1 max-h-52 overflow-y-auto">
            {membersQuery.isPending ? (
              <p className="p-2 text-muted-foreground text-xs">{messages.common.loading}</p>
            ) : membersQuery.isError ? (
              <p className="p-2 text-muted-foreground text-xs">{messages.base.membersLoadFailed}</p>
            ) : choices.length === 0 ? (
              <p className="p-2 text-muted-foreground text-xs">
                {messages.base.noMembersAvailable}
              </p>
            ) : (
              choices.map((member) => (
                <button
                  type="button"
                  key={member.id}
                  className="flex w-full flex-col items-start rounded px-2 py-1.5 text-left hover:bg-accent"
                  onClick={() => {
                    if (!member.email) return;
                    const current = value.trim();
                    onChange(
                      current
                        ? `${current.replace(/[\s,;]+$/, "")}, ${member.email}`
                        : member.email,
                    );
                    setSearch("");
                    setOpen(false);
                  }}
                >
                  <span className="max-w-full truncate text-sm">{member.name || member.email}</span>
                  <span className="max-w-full truncate text-muted-foreground text-xs">
                    {member.email}
                  </span>
                </button>
              ))
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
