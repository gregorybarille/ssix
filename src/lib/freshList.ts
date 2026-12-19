/**
 * For a store that keeps a whole list: changes kept in it are counted, and a
 * whole list read before one of them was saved, which would put it back as it
 * was, is read again instead. If that read fails, the first answer is kept.
 */
export function freshListGuard() {
  let changes = 0;
  return {
    /** Call after each change kept in the list. */
    changed: () => {
      changes += 1;
    },
    /** `load`'s answer, or `reread`'s once no change was kept while it came. */
    async read<T>(load: () => Promise<T>, reread: () => Promise<T>): Promise<T> {
      let seen = changes;
      let list = await load();
      while (seen !== changes) {
        seen = changes;
        try {
          list = await reread();
        } catch {
          break;
        }
      }
      return list;
    },
  };
}
