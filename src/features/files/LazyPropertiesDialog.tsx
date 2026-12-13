"use client";

import { lazy, Suspense, useState } from "react";
import type { PropertiesDialogProps } from "./PropertiesDialog";

const PropertiesDialog = lazy(() => import("./PropertiesDialog").then((module) => ({ default: module.PropertiesDialog })));

/**
 * Properties, loaded the first time it opens and kept mounted afterwards (so it closes like any
 * dialog): the file pages' first load stays within its budget (scripts/bundle-budget.json).
 */
export function LazyPropertiesDialog(props: PropertiesDialogProps) {
  const [used, setUsed] = useState(false);
  if (props.nodeId !== null && !used) setUsed(true);
  if (!used) return null;
  return (
    <Suspense fallback={null}>
      <PropertiesDialog {...props} />
    </Suspense>
  );
}
