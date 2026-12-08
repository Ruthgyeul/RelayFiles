"use client";

import { useState } from "react";
import { LIST_PARAMS, type ListQuery } from "@/domain/list-query";
import { withTagQuery } from "@/domain/tags";
import type { FilterKey } from "@/domain/tree";
import { useUrlParams } from "@/shared/hooks/useUrlParams";

const NO_QUERY: Pick<ListQuery, "q" | "type"> = { q: "", type: "all" };

/**
 * The File Manager's type filter and in-folder search (text or "#tag" query), kept in the URL
 * (`?q=`, `?type=`) so a reload or the back button finds them again. `initial`: what the page's
 * URL asked for.
 */
export function useFileSearch(initial: Pick<ListQuery, "q" | "type"> = NO_QUERY) {
  const [filter, setFilter] = useState<FilterKey>(initial.type);
  const [searchOpen, setSearchOpen] = useState(initial.q !== "");
  const [query, setQuery] = useState(initial.q);
  useUrlParams({ [LIST_PARAMS.query]: query.trim() === "" ? null : query, [LIST_PARAMS.type]: filter === "all" ? null : filter });
  return {
    filter,
    setFilter,
    searchOpen,
    openSearch: () => setSearchOpen(true),
    /** The toolbar's search button: opens or closes the box, starting empty. */
    toggleSearch: () => {
      setSearchOpen((value) => !value);
      setQuery("");
    },
    query,
    setQuery,
    /** A tag clicked on an item: searches for it along with the tags already asked for. */
    searchTag: (tag: string) => {
      setSearchOpen(true);
      setQuery((current) => withTagQuery(current, tag));
    },
    /** Leaves tag mode. */
    clear: () => {
      setQuery("");
      setSearchOpen(false);
    },
  };
}
