import { LibraryStore } from "./library.js";

/**
 * Studio's plugin library: the plugin-only .pbw files to reinstall after every
 * boot (`<userData>/plugins.json`). Same file shape and failure behaviour as
 * LibraryStore (atomic save, rollback, corrupt file starts empty).
 */
export class PluginLibrary {
  private readonly store: LibraryStore;
  /** pbw path -> plugin uuid, filled as pbws are installed or listed. */
  private readonly uuids = new Map<string, string>();

  constructor(file: string) {
    this.store = new LibraryStore(file);
  }

  list(): string[] {
    return this.store.list();
  }
  add(p: string): void {
    this.store.add(p);
  }
  remove(p: string): void {
    this.store.remove(p);
    this.uuids.delete(p);
  }
  /** Record which uuid a library pbw carries (the controller learns it from the pbw). */
  noteUuid(p: string, uuid: string): void {
    this.uuids.set(p, uuid);
  }
  byUuid(uuid: string): string | undefined {
    return this.list().find((p) => this.uuids.get(p) === uuid);
  }
}
