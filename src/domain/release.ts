/**
 * What a new release still has to change before it may serve (deploy/scripts/release.sh): with
 * nothing pending, the release restarts without the maintenance page.
 */
export interface MigrationState {
  /** SQL migration directories this code ships, and the ones the database finished. */
  shipped: readonly string[];
  applied: readonly string[];
  /** Data migration ids this code runs, and the ones the database recorded as finished. */
  dataSteps: readonly string[];
  dataFinished: readonly string[];
  /** Storage layout of each registered volume, and the layout this code writes. */
  volumes: readonly { id: string; layoutVersion: number }[];
  layoutVersion: number;
}

/** One line per pending migration ("schema …", "data …", "storage …"); empty when there is none. */
export function pendingMigrations(state: MigrationState): string[] {
  const applied = new Set(state.applied);
  const finished = new Set(state.dataFinished);
  return [
    ...state.shipped.filter((name) => !applied.has(name)).map((name) => `schema ${name}`),
    ...state.dataSteps.filter((id) => !finished.has(id)).map((id) => `data ${id}`),
    ...state.volumes.filter((volume) => volume.layoutVersion < state.layoutVersion).map((volume) => `storage ${volume.id} (layout ${volume.layoutVersion} → ${state.layoutVersion})`),
  ];
}
