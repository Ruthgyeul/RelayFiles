import { fileActivityQuerySchema, nodeIdSchema } from "@/contracts/nodes";
import { apiHandler } from "@/server/http/api-handler";
import { fileActivityPage } from "@/server/services/file-activity.service";

/** What happened to an item (and, for a folder, to what is inside it), newest first, a page at a time. */
export const GET = apiHandler<unknown, { id: string }>({ auth: "active" }, async ({ req, params, active: { account } }) => {
  const { before } = fileActivityQuerySchema.parse(Object.fromEntries(req.nextUrl.searchParams));
  return fileActivityPage(account, nodeIdSchema.parse(params.id), before);
});
