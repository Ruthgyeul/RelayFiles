"use client";

import { useState } from "react";
import { Button } from "@/shared/ui/Button";
import { TextInput } from "@/shared/ui/Field";

interface Props {
  /** Where the folder goes, for the label ("New folder in Photos"). */
  parentName: string;
  busy: boolean;
  onCreate: (name: string) => void;
  onCancel: () => void;
}

/** Inline "New folder" name field of the move/copy picker (a dialog over a dialog would stack). */
export function NewFolderField({ parentName, busy, onCreate, onCancel }: Props) {
  const [name, setName] = useState("New folder");
  const submit = () => name.trim() && onCreate(name.trim());
  return (
    <form
      className="flex flex-wrap items-center gap-2 border-t border-card-line px-5 py-3"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <TextInput
        autoFocus
        height={36}
        value={name}
        onChange={(event) => setName(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => event.key === "Escape" && (event.stopPropagation(), onCancel())}
        aria-label={`New folder in ${parentName}`}
        className="min-w-[140px] flex-1"
      />
      <Button size={36} onClick={onCancel}>
        Cancel
      </Button>
      <Button size={36} variant="primary" type="submit" disabled={busy || !name.trim()}>
        Create
      </Button>
    </form>
  );
}
