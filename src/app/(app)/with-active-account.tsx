import type { ReactNode } from "react";
import { SEARCH } from "@/config/policy";
import { nodeIdSchema } from "@/contracts/nodes";
import { parseListQuery, type ListQuery } from "@/domain/list-query";
import { currentDevice } from "@/server/auth/current";
import type { DeviceAccount } from "@/server/auth/device-session";
import Loading from "./loading";

/** The `?view=` file to open in the viewer right away (global search), when it is a node id. */
export function initialViewOf(param: string | string[] | undefined): string | undefined {
  return typeof param === "string" && nodeIdSchema.safeParse(param).success ? param : undefined;
}

/** A file list's search, type filter and sort from the page's URL (`?q=`, `?type=`, `?sort=`). */
export function listQueryOf(params: Readonly<Record<string, string | string[] | undefined>>): ListQuery {
  return parseListQuery(params, SEARCH.maxQueryLength);
}

/**
 * Renders a page for the active account. A first visit has no account yet: the shell creates
 * one and refreshes the page, which shows the loading state until then.
 */
export async function withActiveAccount(render: (active: DeviceAccount) => ReactNode | Promise<ReactNode>): Promise<ReactNode> {
  const device = await currentDevice();
  if (!device.active) return <Loading />;
  return render(device.active);
}
