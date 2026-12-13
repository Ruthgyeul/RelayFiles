"use client";

import { useState } from "react";
import type { FolderNode } from "@/contracts/nodes";
import { useApiQuery } from "@/shared/hooks/useApiQuery";
import { useMutation } from "@/shared/hooks/useMutation";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/Button";
import { Icon } from "@/shared/ui/icon/Icon";
import { Modal, ModalHeader } from "@/shared/ui/Modal";
import { filesApi } from "@/shared/lib/files-api";
import { FolderTree } from "./FolderTree";
import { NewFolderField } from "./NewFolderField";
import { useFolderPicker } from "./useFolderPicker";

export interface MoveRequest {
  ids: string[];
  mode: "move" | "copy";
  /** Title target: one name in quotes, or "N items". */
  label: string;
  /** Parent folder ids of the items (a single shared parent is marked "current" when moving). */
  parentIds: string[];
}

/**
 * "Move …" / "Copy …" dialog (440px): the account's folder tree, open down to the items' folder,
 * with a name filter, the destinations used last on this device and a new folder in place.
 */
export function MoveDialog({ request, onClose, onDone }: { request: MoveRequest | null; onClose: () => void; onDone: (message: string) => void }) {
  // Every open asks again: the tree may have changed since the last move.
  const tree = useApiQuery<FolderNode[]>(request ? "folders" : null, () => filesApi.folderTree());
  const picker = useFolderPicker(tree.data, request);
  const [creating, setCreating] = useState(false);
  const sending = useMutation();
  const busy = sending.busy;
  const error = sending.error || (tree.status === "error" ? "Couldn't load folders." : "");

  const copy = request?.mode === "copy";
  const targetFolder = picker.target ? picker.byId.get(picker.target) : undefined;
  const rootFolder = tree.data?.find((folder) => folder.parentId === null);
  const newParent = targetFolder ?? rootFolder;

  const close = () => {
    picker.reset();
    setCreating(false);
    sending.clearError();
    onClose();
  };
  const submit = async () => {
    if (!request || !targetFolder) return;
    const sent = await sending.run(() => filesApi.transfer(request.ids, targetFolder.id, request.mode));
    if (!sent?.ok) return;
    picker.remember(targetFolder.id);
    const result = sent.value;
    const items = `${result.done} ${result.done === 1 ? "item" : "items"}`;
    onDone(`${copy ? "Copied" : "Moved"} ${items} to ${result.targetName}${result.renamed ? ` · renamed ${result.renamed} to avoid duplicates` : ""}`);
    close();
  };
  const createFolder = async (name: string) => {
    if (!newParent) return;
    const made = await sending.run(() => filesApi.createFolder(newParent.id, name));
    if (!made?.ok) return;
    setCreating(false);
    picker.setFilter("");
    picker.setOpen(newParent.id, true);
    picker.setTarget(made.value.folder.id);
    tree.reload();
  };

  return (
    <Modal open={request !== null} onClose={close} width={440} layer="subdialog" className="overflow-hidden">
      <ModalHeader title={`${copy ? "Copy" : "Move"} ${request?.label ?? ""}`} icon={copy ? "copy" : "arrow-bend-up-right"} onClose={close} closeSize={36} />
      <div className="flex flex-col gap-2 px-4 pt-1">
        <label className="flex h-9 items-center gap-2 rounded-[10px] border border-ctrl bg-card px-3">
          <Icon name="magnifying-glass" className="text-t4" />
          <input
            type="search"
            value={picker.filter}
            onChange={(event) => picker.setFilter(event.target.value)}
            placeholder="Search folders"
            aria-label="Search folders"
            className="min-w-0 flex-1 border-0 bg-transparent text-[14px] text-t1 outline-none"
          />
        </label>
        {picker.recent.length > 0 && !picker.filter && (
          <div role="group" aria-label="Recent folders" className="flex flex-wrap items-center gap-1.5">
            <Icon name="clock-counter-clockwise" size={16} className="text-t4" />
            {picker.recent.map((folder) => (
              <button
                key={folder.id}
                type="button"
                aria-pressed={picker.target === folder.id}
                onClick={() => picker.reveal(folder.id)}
                className={cn(
                  "h-7 max-w-[160px] truncate rounded-full border px-2.5 text-[12px] font-bold",
                  picker.target === folder.id ? "border-accent-hi bg-accent-soft text-t1" : "border-ctrl bg-btn text-t2",
                )}
              >
                {folder.name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="max-h-[50vh] min-h-[120px] flex-1 overflow-auto p-2">
        <FolderTree rows={picker.rows} target={picker.target} onPick={picker.setTarget} onOpen={picker.setOpen} empty={tree.data ? "No folders match" : ""} />
      </div>
      {error && <p className="m-0 px-5 pb-2 text-[13px] text-danger-text">{error}</p>}
      {creating && newParent ? (
        <NewFolderField parentName={newParent.name} busy={busy} onCreate={(name) => void createFolder(name)} onCancel={() => setCreating(false)} />
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t border-card-line px-5 py-3">
          <Button size={38} icon="folder-plus" onClick={() => setCreating(true)} disabled={!newParent} aria-label={newParent ? `New folder in ${newParent.name}` : "New folder"}>
            New
          </Button>
          <span className="min-w-[120px] flex-1 truncate text-[13px] text-t3">{targetFolder ? `${copy ? "Copy to" : "Move to"} ${targetFolder.name}` : "Choose a folder"}</span>
          <Button size={38} onClick={close}>
            Cancel
          </Button>
          <button
            type="button"
            disabled={!targetFolder || busy}
            onClick={() => void submit()}
            className={cn("h-[38px] rounded-[10px] border border-ctrl px-4 text-[14px] font-bold", targetFolder ? "bg-accent text-on-accent" : "bg-btn text-t4")}
          >
            {copy ? "Copy here" : "Move here"}
          </button>
        </div>
      )}
    </Modal>
  );
}
