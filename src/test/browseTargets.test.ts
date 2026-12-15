import { describe, it, expect } from "vitest";
import { browseTargets } from "@/lib/browseTargets";
import type { Connection } from "@/types";

const conn = (id: string): Connection => ({ id, name: id, host: id, port: 22, type: "direct" });
const web = conn("web");
const db = conn("db");
const folders: Record<string, string> = { a: "/var/www", b: "/etc", c: "/srv/db" };
const folderOf = (id: string) => folders[id];
const panes = [
  { sessionId: "a", connection: web },
  { sessionId: "b", connection: web },
  { sessionId: "c", connection: db },
  { sessionId: "failed" },
];

describe("browseTargets", () => {
  it("lists each server once, at its first pane's folder", () => {
    expect(browseTargets(panes, undefined, folderOf)).toEqual([
      { connection: web, folder: "/var/www" },
      { connection: db, folder: "/srv/db" },
    ]);
  });

  it("opens a server at the folder of the pane the keyboard is in", () => {
    expect(browseTargets(panes, "b", folderOf)).toEqual([
      { connection: web, folder: "/etc" },
      { connection: db, folder: "/srv/db" },
    ]);
  });

  it("keeps the first pane's folder when the focused pane's shell reported none", () => {
    const more = [...panes, { sessionId: "quiet", connection: web }];
    expect(browseTargets(more, "quiet", folderOf)[0].folder).toBe("/var/www");
  });

  it("leaves the other servers alone when the focus is on one of them", () => {
    expect(browseTargets(panes, "c", folderOf)[0]).toEqual({ connection: web, folder: "/var/www" });
  });
});
