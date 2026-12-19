import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { COMMANDS_AFTER_PENDING_DELETES } from "@/lib/pendingDeletes";

/**
 * Commands that go out while a deleted connection still waits for its Undo.
 * Each was looked at: it does not read the saved connections, or reading the
 * one about to go changes nothing (a status, a listing the page filters), or
 * waiting would end the Undo for no gain.
 */
const COMMANDS_THAT_DO_NOT_WAIT = new Set([
  "window_close_heard",
  "open_detached_window",
  "get_credentials",
  "get_credential_secrets",
  "list_agent_keys",
  "add_credential",
  "update_credential",
  "get_connections",
  "read_connections_export",
  "import_default_path",
  "delete_connection",
  "list_backups",
  "preview_restore",
  "delete_backup",
  "secrets_status",
  "secrets_unlock",
  "secrets_change_store",
  "secrets_forget_all",
  "get_settings",
  "save_settings",
  "git_sync_status",
  "git_sync_incoming",
  // Brings commits in; it exports nothing.
  "git_sync_pull",
  "git_sync_commit_changes",
  "git_sync_changes",
  "git_sync_history",
  "git_sync_check_repo",
  "git_sync_create_repo",
  "git_sync_create_branch",
  "ssh_connect",
  "ssh_write",
  "ssh_output_ack",
  "ssh_resize",
  "ssh_disconnect",
  "ssh_attach_output",
  "ssh_sessions_elsewhere",
  "ssh_trust_host_key",
  "scp_upload",
  "scp_download",
  "scp_stop",
  "get_scripts",
  "add_script",
  "update_script",
  "delete_script",
  "begin_script_run",
  "cancel_script_run",
  "run_script",
  "run_command",
  "record_run",
  "get_runs",
  "get_run",
  "delete_run",
  "clear_runs",
  "get_typed_commands",
  "add_typed_command",
  "clear_typed_commands",
  "generate_ssh_key",
  "ssh_install_public_key_by_credential",
  "check_for_update",
  "ssh_test_connection",
  "take_screenshot",
  "save_terminal_output",
  "get_logs",
  "clear_logs",
  "ssh_auth_answer",
  "ssh_auth_cancel",
  "git_sync_prompt_answer",
  "git_sync_prompt_cancel",
  "git_sync_saved_logins",
  "git_sync_forget_logins",
  "ssh_reconnect",
  "ssh_cancel_reconnect",
  "sftp_connect",
  "sftp_disconnect",
  "sftp_local_home",
  "sftp_list",
  "sftp_mkdir",
  "sftp_new_file",
  "sftp_rename",
  "sftp_delete",
  "sftp_chmod",
  "sftp_folder_size",
  "sftp_cancel_sizes",
  "sftp_start_transfer",
  "sftp_cancel_transfer",
  "sftp_conflict_answered",
  "sftp_edit_open",
  "sftp_edit_status",
  "sftp_edit_launch",
  "sftp_edit_read",
  "sftp_edit_write",
  "sftp_edit_save",
  "sftp_edit_close",
  "get_snippets",
  "lint_shell",
  "add_snippet",
  "update_snippet",
  "delete_snippet",
]);

/** The commands `src-tauri/src/lib.rs` registers. */
function registeredCommands(): string[] {
  const lib = readFileSync(resolve(__dirname, "../../src-tauri/src/lib.rs"), "utf8");
  const start = lib.indexOf("generate_handler![");
  const list = lib.slice(start, lib.indexOf("]", start + "generate_handler![".length));
  return [...list.matchAll(/([a-z_]+),/g)].map((m) => m[1]);
}

describe("commands and a delete that still offers Undo", () => {
  const registered = registeredCommands();

  it("finds the backend's commands", () => {
    expect(registered.length).toBeGreaterThan(90);
    expect(registered).toContain("add_connection");
  });

  it("has every command either wait for the delete or say it need not", () => {
    // A new command lands here: decide whether it must see the delete done
    // (it reads or writes the saved connections), and add it to one list.
    const undecided = registered.filter(
      (c) => !COMMANDS_AFTER_PENDING_DELETES.has(c) && !COMMANDS_THAT_DO_NOT_WAIT.has(c),
    );
    expect(undecided).toEqual([]);
  });

  it("lists no command twice, and none that is gone", () => {
    const known = new Set(registered);
    for (const c of COMMANDS_AFTER_PENDING_DELETES) {
      expect(known.has(c), c).toBe(true);
      expect(COMMANDS_THAT_DO_NOT_WAIT.has(c), c).toBe(false);
    }
    for (const c of COMMANDS_THAT_DO_NOT_WAIT) expect(known.has(c), c).toBe(true);
  });
});
