"use client";

import { useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { useAuthedQuery } from "@/hooks/useAuthedQuery";
import { useRoundedMinute } from "@/hooks/useRoundedMinute";
import { Badge, Button, Card, EmptyState, PageHeading, Skeleton } from "@/components/ui";
import { ConfirmDialog, StatusMessage } from "@/components/ConfirmDialog";
import { formatDate } from "@/lib/dates";

/**
 * Admin panel.
 *
 * The page is only *rendered* for admins, but the real authorization lives in
 * the Convex functions: `listUsers`, `listAllTools`, `listAllLoans` and
 * `setUserFlags` all call `requireAdmin`, so a non-admin calling them
 * directly gets `forbidden` regardless of what the UI shows.
 */
export default function AdminPage() {
  const me = useAuthedQuery(api.users.me, {});
  const users = useAuthedQuery(api.users.listUsers, {});
  // The time is `undefined` until the client has mounted; the query waits
  // for it. See `useRoundedMinute`.
  const now = useRoundedMinute();
  const tools = useAuthedQuery(
    api.tools.listAllTools,
    now === undefined ? "skip" : { now },
  );
  const loans = useAuthedQuery(api.loans.listAllLoans, {});
  const setUserFlags = useMutation(api.users.setUserFlags);

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    userId: string;
    name: string;
    action: "trust" | "untrust" | "promote" | "demote";
  } | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirm() {
    if (pending === null) return;
    setBusy(true);
    setError(null);
    try {
      if (pending.action === "trust") {
        await setUserFlags({ userId: pending.userId as never, trustedLender: true });
      } else if (pending.action === "untrust") {
        await setUserFlags({
          userId: pending.userId as never,
          trustedLender: false,
        });
      } else if (pending.action === "promote") {
        await setUserFlags({ userId: pending.userId as never, role: "admin" });
      } else {
        await setUserFlags({ userId: pending.userId as never, role: "user" });
      }
      setPending(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (me === undefined || me === null) {
    return (
      <div className="mx-auto w-full max-w-6xl px-4 py-10">
        <Skeleton className="h-64" />
      </div>
    );
  }

  if (!me.isAdmin) {
    return (
      <div className="mx-auto w-full max-w-3xl px-4 py-16">
        <EmptyState
          title="Administrators only"
          description="You don't have access to this area."
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10">
      <PageHeading
        title="Administration"
        description="Moderate listings, manage trusted lenders, and review every loan."
      />

      {error ? (
        <div className="mb-4">
          <StatusMessage kind="error">{error}</StatusMessage>
        </div>
      ) : null}

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">Users</h2>
        {users === undefined ? (
          <Skeleton className="h-40" />
        ) : users.length === 0 ? (
          <EmptyState title="No users yet" />
        ) : (
          <ul className="grid gap-3">
            {users.map((user) => (
              <li key={user.id}>
                <Card>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-medium">{user.name ?? "Unnamed user"}</p>
                      <p className="mt-0.5 text-sm text-muted">{user.email ?? "—"}</p>
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        <Badge tone={user.role === "admin" ? "approved" : "neutral"}>
                          {user.role}
                        </Badge>
                        {user.trustedLender ? (
                          <Badge tone="available">trusted lender</Badge>
                        ) : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setPending({
                            userId: user.id,
                            name: user.name ?? "this user",
                            action: user.trustedLender ? "untrust" : "trust",
                          })
                        }
                      >
                        {user.trustedLender ? "Revoke trust" : "Mark trusted"}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          setPending({
                            userId: user.id,
                            name: user.name ?? "this user",
                            action: user.role === "admin" ? "demote" : "promote",
                          })
                        }
                      >
                        {user.role === "admin" ? "Remove admin" : "Make admin"}
                      </Button>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-lg font-semibold">All listings</h2>
        {tools === undefined ? (
          <Skeleton className="h-40" />
        ) : tools.length === 0 ? (
          <EmptyState title="No listings yet" />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3">Tool</th>
                  <th className="px-4 py-3">Owner</th>
                  <th className="px-4 py-3">Category</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {tools.map((tool) => (
                  <tr key={tool.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3 font-medium">{tool.name}</td>
                    <td className="px-4 py-3 text-muted">{tool.ownerName}</td>
                    <td className="px-4 py-3 text-muted">{tool.category}</td>
                    <td className="px-4 py-3">
                      <Badge tone={tool.status as never}>{tool.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-lg font-semibold">All loans</h2>
        {loans === undefined ? (
          <Skeleton className="h-40" />
        ) : loans.length === 0 ? (
          <EmptyState title="No loans yet" />
        ) : (
          <div className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-4 py-3">Tool</th>
                  <th className="px-4 py-3">Due</th>
                  <th className="px-4 py-3">Returned</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {loans.map((loan) => (
                  <tr key={loan.id} className="border-b border-border last:border-0">
                    <td className="px-4 py-3 font-medium">{loan.toolName}</td>
                    <td className="px-4 py-3 text-muted">
                      {formatDate(loan.dueDate)}
                    </td>
                    <td className="px-4 py-3 text-muted">
                      {loan.returnedAt ? formatDate(loan.returnedAt) : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <Badge tone={loan.status as never}>{loan.status}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ConfirmDialog
        open={pending !== null}
        title={
          pending?.action === "trust"
            ? "Mark as a trusted lender?"
            : pending?.action === "untrust"
              ? "Revoke trusted lender status?"
              : pending?.action === "promote"
                ? "Grant administrator access?"
                : "Remove administrator access?"
        }
        description={
          pending
            ? `This changes the permissions of ${pending.name}.`
            : undefined
        }
        confirmLabel="Confirm"
        destructive={
          pending?.action === "demote" || pending?.action === "untrust"
        }
        busy={busy}
        onConfirm={confirm}
        onCancel={() => setPending(null)}
      />
    </div>
  );
}
