import { apiV1SearchQuerySchema, tagSearchSchema } from "@/contracts/nodes";
import { apiV1Handler } from "@/server/http/api-v1-handler";
import { searchByTags, searchItems } from "@/server/services/node.service";

/**
 * Searches the token's account like the web app:
 * - `?q=…` recent files (empty), items with every `#tag`, or names.
 * - `?tags=a,b` every item carrying all the tags.
 */
export const GET = apiV1Handler("files:read", async ({ req, caller }) => {
  const query = apiV1SearchQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
  if (query.q !== undefined) return searchItems(caller.account.id, query.q);
  const { tags } = tagSearchSchema.parse({ tags: query.tags ?? "" });
  return searchByTags(caller.account.id, tags);
});
