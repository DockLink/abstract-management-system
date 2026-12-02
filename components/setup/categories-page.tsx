"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { ConfirmDialog } from "@/components/shared/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/shared/data-table";
import { FormField } from "@/components/shared/form-field";
import { PageHeader } from "@/components/shared/page-header";
import { SidePanel } from "@/components/shared/side-panel";
import { toast } from "@/components/shared/toast";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { apiFetch } from "@/lib/api/client";
import { EventIcons } from "@/lib/events/icons";
import type { CategoryDto, EventRoleDto } from "@/lib/types/api";

const CHAIR_ROLES = new Set(["EVENT_ADMIN", "TRACK_CHAIR"]);
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type ChairUserSummary = {
  id: string;
  email: string;
  fullName: string | null;
};

function userDisplayName(user: Pick<ChairUserSummary, "email" | "fullName">): string {
  return user.fullName?.trim() || user.email;
}

function userInitials(user: Pick<ChairUserSummary, "email" | "fullName">): string {
  const name = userDisplayName(user);
  const parts = name.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

export function CategoriesPage({
  orgId,
  eventId,
}: {
  orgId: string;
  eventId: string;
}) {
  const CategoriesIcon = EventIcons.categories;
  const base = `/api/v1/orgs/${orgId}/events/${eventId}`;

  const [categories, setCategories] = useState<CategoryDto[]>([]);
  const [roles, setRoles] = useState<EventRoleDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editing, setEditing] = useState<CategoryDto | null>(null);
  const [name, setName] = useState("");
  const [chairEmail, setChairEmail] = useState("");
  const [chairName, setChairName] = useState("");
  const [saveLoading, setSaveLoading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<CategoryDto | null>(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [reorderLoadingId, setReorderLoadingId] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [chairError, setChairError] = useState<string | null>(null);

  const chairRoles = useMemo(
    () => {
      // Someone can be both event admin and track chair; list them once.
      const seen = new Set<string>();
      return roles.filter((r) => {
        if (!CHAIR_ROLES.has(r.role) || seen.has(r.userId)) return false;
        seen.add(r.userId);
        return true;
      });
    },
    [roles],
  );

  const chairByUserId = useMemo(() => {
    const map = new Map<string, EventRoleDto>();
    for (const role of chairRoles) {
      map.set(role.userId, role);
    }
    return map;
  }, [chairRoles]);

  const trimmedChairEmail = chairEmail.trim();
  const normalizedChairEmail = trimmedChairEmail.toLowerCase();
  const matchedChair = useMemo(
    () =>
      normalizedChairEmail
        ? chairRoles.find((r) => r.user.email.toLowerCase() === normalizedChairEmail) ?? null
        : null,
    [chairRoles, normalizedChairEmail],
  );

  const load = useCallback(async () => {
    const [catRes, rolesRes] = await Promise.all([
      apiFetch<CategoryDto[]>(`${base}/categories`),
      apiFetch<EventRoleDto[]>(`${base}/roles`),
    ]);

    if (catRes.ok) {
      setCategories(catRes.data);
      setLoadError(null);
    } else {
      setLoadError(catRes.error.message || "The categories couldn't be loaded.");
    }

    if (rolesRes.ok) setRoles(rolesRes.data);
    else toast.error("Couldn't load the list of possible chairs", { description: rolesRes.error.message });

    setLoading(false);
  }, [base]);

  useEffect(() => {
    void load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setName("");
    setChairEmail("");
    setChairName("");
    setNameError(null);
    setChairError(null);
    setSheetOpen(true);
  }

  function openEdit(category: CategoryDto) {
    const existingEmail =
      category.chair?.email ??
      (category.chairUserId ? chairByUserId.get(category.chairUserId)?.user.email : undefined) ??
      "";
    setEditing(category);
    setName(category.name);
    setChairEmail(existingEmail);
    setChairName("");
    setNameError(null);
    setChairError(null);
    setSheetOpen(true);
  }

  async function saveCategory() {
    const trimmed = name.trim();
    if (!trimmed) {
      setNameError("Enter a name for this track.");
      return;
    }
    setNameError(null);

    if (trimmedChairEmail && !EMAIL_PATTERN.test(trimmedChairEmail)) {
      setChairError("Enter a valid email address, like name@hospital.lk, or leave this blank.");
      return;
    }
    setChairError(null);

    const chairBody = !trimmedChairEmail
      ? { chairUserId: null }
      : matchedChair
        ? { chairUserId: matchedChair.userId }
        : {
            chairEmail: trimmedChairEmail,
            ...(chairName.trim() ? { chairName: chairName.trim() } : {}),
          };

    setSaveLoading(true);
    try {
      if (editing) {
        const result = await apiFetch<CategoryDto>(
          `${base}/categories/${editing.id}`,
          {
            method: "PATCH",
            body: { name: trimmed, ...chairBody },
          },
        );
        if (!result.ok) {
          toast.error("Couldn't save the track", { description: result.error.message });
          return;
        }
        if (result.data.chairInvited) {
          toast.success("Track saved", `Invitation sent to ${trimmedChairEmail} to set a password.`);
        } else {
          toast.success("Track saved");
        }
      } else {
        const maxOrder = categories.reduce(
          (max, c) => Math.max(max, c.sortOrder),
          -1,
        );
        const result = await apiFetch<CategoryDto>(`${base}/categories`, {
          method: "POST",
          body: {
            name: trimmed,
            ...chairBody,
            sortOrder: maxOrder + 1,
          },
        });
        if (!result.ok) {
          toast.error("Couldn't add the track", { description: result.error.message });
          return;
        }
        if (result.data.chairInvited) {
          toast.success("Track added", `Invitation sent to ${trimmedChairEmail} to set a password.`);
        } else {
          toast.success("Track added");
        }
      }
      setSheetOpen(false);
      await load();
    } finally {
      setSaveLoading(false);
    }
  }

  async function confirmDelete() {
    if (!deleteTarget) return;
    setDeleteLoading(true);
    try {
      const result = await apiFetch<{ id: string; deleted: boolean }>(
        `${base}/categories/${deleteTarget.id}`,
        { method: "DELETE" },
      );
      if (!result.ok) {
        toast.error("Couldn't delete the track", { description: result.error.message });
        return;
      }
      toast.success("Track deleted");
      setDeleteTarget(null);
      await load();
    } finally {
      setDeleteLoading(false);
    }
  }

  async function moveCategory(category: CategoryDto, direction: "up" | "down") {
    const sorted = [...categories].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = sorted.findIndex((c) => c.id === category.id);
    if (index < 0) return;
    const swapIndex = direction === "up" ? index - 1 : index + 1;
    if (swapIndex < 0 || swapIndex >= sorted.length) return;

    const other = sorted[swapIndex]!;
    setReorderLoadingId(category.id);
    try {
      const [a, b] = await Promise.all([
        apiFetch<CategoryDto>(`${base}/categories/${category.id}`, {
          method: "PATCH",
          body: { sortOrder: other.sortOrder },
        }),
        apiFetch<CategoryDto>(`${base}/categories/${other.id}`, {
          method: "PATCH",
          body: { sortOrder: category.sortOrder },
        }),
      ]);
      if (!a.ok || !b.ok) {
        toast.error("Couldn't change the order", { description: "Refresh the page and try again." });
        return;
      }
      await load();
    } finally {
      setReorderLoadingId(null);
    }
  }

  const sorted = useMemo(
    () => [...categories].sort((a, b) => a.sortOrder - b.sortOrder),
    [categories],
  );

  const columns: DataTableColumn<CategoryDto>[] = [
    {
      id: "order",
      header: "#",
      mobile: "meta",
      className: "w-12 tabular-nums text-muted-foreground",
      cell: (c) => <span className="text-sm text-muted-foreground tabular-nums">Track {sorted.indexOf(c) + 1}</span>,
    },
    { id: "name", header: "Track", mobile: "title", cell: (c) => <span className="font-medium">{c.name}</span> },
    {
      id: "chair",
      header: "Track chair",
      cell: (c) => {
        const chair =
          c.chair ?? (c.chairUserId ? chairByUserId.get(c.chairUserId)?.user : undefined);
        return chair ? (
          <span className="inline-flex items-center gap-2">
            <Avatar className="size-7">
              <AvatarFallback className="bg-primary-tint text-xs text-brand-ink">{userInitials(chair)}</AvatarFallback>
            </Avatar>
            <span>{userDisplayName(chair)}</span>
          </span>
        ) : (
          <span className="text-warning-foreground">No chair yet</span>
        );
      },
    },
  ];

  return (
    <div>
      <PageHeader
        title="Tracks and chairs"
        description="The categories authors choose from, each with a track chair who assigns reviewers."
        actions={
          <Button type="button" onClick={openCreate}>
            <Plus data-icon="inline-start" />
            Add track
          </Button>
        }
      />

      <DataTable
        caption="Tracks"
        columns={columns}
        rows={sorted}
        getRowId={(c) => c.id}
        loading={loading}
        error={loadError}
        onRetry={() => {
          setLoading(true);
          void load();
        }}
        empty={{
          icon: CategoriesIcon,
          title: "No tracks yet",
          description: "Add tracks such as Trauma, Spine or Paediatric Orthopaedics so authors can choose where their abstract fits.",
          action: (
            <Button onClick={openCreate}>
              <Plus data-icon="inline-start" />
              Add track
            </Button>
          ),
        }}
        rowActions={(category) => {
          const index = sorted.indexOf(category);
          const busy = reorderLoadingId === category.id;
          return (
            <>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={index === 0 || busy}
                aria-label={`Move ${category.name} up`}
                onClick={() => void moveCategory(category, "up")}
              >
                {busy ? <Loader2 className="animate-spin" /> : <ArrowUp />}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                disabled={index === sorted.length - 1 || busy}
                aria-label={`Move ${category.name} down`}
                onClick={() => void moveCategory(category, "down")}
              >
                <ArrowDown />
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="ghost" size="icon-sm" aria-label={`More actions for ${category.name}`}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => openEdit(category)}>
                    <Pencil />
                    Edit
                  </DropdownMenuItem>
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleteTarget(category)}>
                    <Trash2 />
                    Delete…
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          );
        }}
      />

      <SidePanel
        open={sheetOpen}
        onOpenChange={(o) => (saveLoading ? null : setSheetOpen(o))}
        title={editing ? "Edit track" : "Add track"}
        description="Name the track and optionally assign a chair by email. New chairs are invited automatically."
        footer={
          <>
            <Button variant="outline" disabled={saveLoading} onClick={() => setSheetOpen(false)}>
              Cancel
            </Button>
            <Button disabled={saveLoading} onClick={() => void saveCategory()}>
              {saveLoading ? <Loader2 className="animate-spin" data-icon="inline-start" /> : null}
              {saveLoading ? "Saving…" : editing ? "Save track" : "Add track"}
            </Button>
          </>
        }
      >
        <div className="grid gap-5">
          <FormField label="Track name" required error={nameError} help="e.g. Trauma & Emergency Orthopaedics">
            <Input
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (nameError) setNameError(null);
              }}
              autoFocus
            />
          </FormField>
          <FormField
            label="Track chair"
            optional
            error={chairError}
            help={
              matchedChair
                ? `${userDisplayName(matchedChair.user)} (${matchedChair.role === "EVENT_ADMIN" ? "Event admin" : "Track chair"}) will chair this track.`
                : "Enter an email to assign or invite a track chair. Leave blank if not decided yet."
            }
          >
            <Input
              type="email"
              inputMode="email"
              autoComplete="off"
              placeholder="name@hospital.lk"
              value={chairEmail}
              onChange={(e) => {
                setChairEmail(e.target.value);
                if (chairError) setChairError(null);
              }}
            />
          </FormField>
          {trimmedChairEmail &&
          !matchedChair &&
          editing?.chair?.email.toLowerCase() !== normalizedChairEmail ? (
            <FormField
              label="Chair's full name"
              optional
              help="Used if this person needs a new invitation email."
            >
              <Input
                placeholder="e.g. Dr. Sunil Perera"
                value={chairName}
                onChange={(e) => setChairName(e.target.value)}
              />
            </FormField>
          ) : null}
          {chairRoles.length > 0 ? (
            <FormField label="Or choose from existing team" optional>
              {(p) => (
                <Select
                  value={matchedChair ? matchedChair.userId : trimmedChairEmail ? "custom" : "none"}
                  onValueChange={(val) => {
                    setChairError(null);
                    if (val === "none") {
                      setChairEmail("");
                      setChairName("");
                    } else if (val !== "custom") {
                      const chosen = chairByUserId.get(val);
                      if (chosen) {
                        setChairEmail(chosen.user.email);
                        setChairName("");
                      }
                    }
                  }}
                >
                  <SelectTrigger {...p} className="w-full">
                    <SelectValue placeholder="Choose a chair" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No chair yet</SelectItem>
                    {trimmedChairEmail && !matchedChair ? (
                      <SelectItem value="custom">Use email above ({trimmedChairEmail})</SelectItem>
                    ) : null}
                    {chairRoles.map((role) => (
                      <SelectItem key={role.userId} value={role.userId}>
                        {userDisplayName(role.user)} · {role.role === "EVENT_ADMIN" ? "Event admin" : "Track chair"}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </FormField>
          ) : null}
        </div>
      </SidePanel>

      <ConfirmDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
        title="Delete this track?"
        description={
          deleteTarget
            ? `“${deleteTarget.name}” will no longer be offered to authors, and abstracts already in it will be left without a track. You can't undo this.`
            : "This track will be deleted."
        }
        confirmLabel="Delete track"
        destructive
        loading={deleteLoading}
        onConfirm={confirmDelete}
      />
    </div>
  );
}
