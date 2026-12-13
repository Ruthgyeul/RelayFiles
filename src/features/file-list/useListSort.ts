"use client";

import { useState } from "react";
import { LIST_PARAMS } from "@/domain/list-query";
import { useUrlParams } from "@/shared/hooks/useUrlParams";

/**
 * A list's sort order: the one chosen on this page (kept in the URL as `?sort=`, so a reload or
 * a shared link keeps it), else the device's saved one. Choosing a sort also saves it for the
 * device. `initial`: a valid sort from the page's URL, or null.
 */
export function useListSort<S extends string>(saved: S, save: (sort: S) => void, initial: S | null): [S, (sort: S) => void] {
  const [chosen, setChosen] = useState<S | null>(initial);
  useUrlParams({ [LIST_PARAMS.sort]: chosen });
  return [
    chosen ?? saved,
    (sort: S) => {
      setChosen(sort);
      save(sort);
    },
  ];
}
