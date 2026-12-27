import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { closeDatabase, openDatabase, withTx } from "./db.js";

const dirs: string[] = [];
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "relay-tx-"));
  dirs.push(dir);
  const db = openDatabase(dir);
  db.exec("CREATE TABLE samples (value BLOB)");
  return { dir, db };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) {
    closeDatabase(dir);
    rmSync(dir, { recursive: true, force: true });
  }
});

it("reports SQLITE_FULL after SQLite rolls back and allows a later retry", () => {
  const { dir, db } = fixture();
  const pages = Number(db.prepare("PRAGMA page_count").get()?.page_count);
  db.exec(`PRAGMA max_page_count=${pages}`);
  expect(() => withTx(dir, (tx) => {
    tx.exec("INSERT INTO samples VALUES (1)");
    withTx(dir, (nested) => nested.exec("INSERT INTO samples VALUES (zeroblob(1000000))"));
  })).toThrow(expect.objectContaining({ errcode: 13 }));
  expect(db.isTransaction).toBe(false);
  expect(db.prepare("SELECT * FROM samples").all()).toEqual([]);
  db.exec(`PRAGMA max_page_count=${pages + 1024}`);
  withTx(dir, (tx) => tx.exec("INSERT INTO samples VALUES (2)"));
  expect(db.prepare("SELECT value FROM samples").get()?.value).toBe(2);
});

it("preserves the initial error and any subsequent rollback failure", () => {
  const { dir, db } = fixture();
  const original = new Error("write failed");
  const rollback = new Error("rollback failed");
  const exec = db.exec.bind(db);
  vi.spyOn(db, "exec").mockImplementation((sql) => {
    exec(sql);
    if (sql === "ROLLBACK") throw rollback;
  });
  expect(() => withTx(dir, (tx) => {
    tx.exec("INSERT INTO samples VALUES (1)");
    throw original;
  })).toThrow(expect.objectContaining({ cause: rollback, errors: [original, rollback] }));
  expect(db.prepare("SELECT * FROM samples").all()).toEqual([]);
});
