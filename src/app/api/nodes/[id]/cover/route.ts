import { coverSettingSchema, folderRefSchema } from "@/contracts/nodes";
import { apiHandler } from "@/server/http/api-handler";
import { setFolderCover } from "@/server/services/folder-cover.service";

/** Sets how the folder's grid card picks its picture: `auto`, `icon` or a chosen `file` inside it. */
export const PUT = apiHandler<unknown, { id: string }>({ auth: "active" }, async ({ req, params, active: { account } }) => {
  return setFolderCover(account, folderRefSchema.parse(params.id), coverSettingSchema.parse(await req.json()));
});
