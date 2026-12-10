import type { Id } from "../_generated/dataModel";
import type { QueryCtx, MutationCtx } from "../_generated/server";

/**
 * Resolve a set of tool ids to their display names.
 *
 * The dashboard renders tool names next to requests and loans. Fetching them
 * one at a time keeps the query code simple; at scale this would become a
 * single indexed join.
 */
export async function toolNameMap(
  ctx: QueryCtx | MutationCtx,
  toolIds: Id<"tools">[],
): Promise<Map<Id<"tools">, string>> {
  const map = new Map<Id<"tools">, string>();
  for (const toolId of toolIds) {
    const tool = await ctx.db.get(toolId);
    if (tool !== null) {
      map.set(toolId, tool.name);
    }
  }
  return map;
}
