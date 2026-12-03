import { describe, it, expect } from "vitest";
import { credentialFieldErrors } from "@/lib/credentialValidation";

describe("credentialFieldErrors", () => {
  it("accepts a complete password credential", () => {
    expect(
      credentialFieldErrors({ name: "prod", username: "root", type: "password", password: "x" }),
    ).toEqual({});
  });

  it("requires a name and a username, ignoring surrounding spaces", () => {
    expect(credentialFieldErrors({ name: "  ", username: " ", type: "password" })).toEqual({
      name: "Credential name is required",
      username: "Username is required",
    });
  });

  it("refuses a username starting with -, as the backend does", () => {
    expect(credentialFieldErrors({ name: "c", username: " -l", type: "agent" })).toEqual({
      username: "Username cannot start with -",
    });
    expect(credentialFieldErrors({ name: "c", username: "a-b", type: "agent" })).toEqual({});
    // Rust's trim, not JS's: U+0085 is a space to it, U+FEFF is not.
    expect(credentialFieldErrors({ name: "c", username: "\u0085-l", type: "agent" })).toEqual({
      username: "Username cannot start with -",
    });
    expect(credentialFieldErrors({ name: "c", username: "﻿-l", type: "agent" })).toEqual({});
  });

  it("skips the name for an unnamed (private) credential", () => {
    expect(credentialFieldErrors({ name: null, username: "root", type: "password" })).toEqual({});
  });

  it("rejects a name that is already taken", () => {
    expect(
      credentialFieldErrors(
        { name: " prod ", username: "root", type: "password" },
        { takenNames: ["prod"] },
      ),
    ).toEqual({ name: "A credential named 'prod' already exists" });
    // The backend trims the saved names too.
    expect(
      credentialFieldErrors(
        { name: "prod", username: "root", type: "password" },
        { takenNames: [" prod "] },
      ),
    ).toEqual({ name: "A credential named 'prod' already exists" });
  });

  it("refuses a name over 128 characters and a username over 256, as the backend counts them", () => {
    // Counted in characters after trimming: an emoji is one, surrounding spaces are none.
    const ok = credentialFieldErrors({
      name: ` ${"😀".repeat(128)} `,
      username: ` ${"u".repeat(256)} `,
      type: "agent",
    });
    expect(ok).toEqual({});
    expect(
      credentialFieldErrors({ name: "n".repeat(129), username: "u".repeat(257), type: "agent" }),
    ).toEqual({
      name: "Credential name must be 128 characters or fewer",
      username: "Username must be 256 characters or fewer",
    });
    // A private credential has no name to check, but its username is.
    expect(
      credentialFieldErrors({ name: null, username: "u".repeat(257), type: "agent" }),
    ).toEqual({ username: "Username must be 256 characters or fewer" });
  });

  it("takes an agent credential with any key, or one key by its SHA256 fingerprint", () => {
    const agent = (agentKey?: string) =>
      credentialFieldErrors({ name: "a", username: "root", type: "agent", agentKey });
    expect(agent()).toEqual({});
    expect(agent("")).toEqual({});
    // `ssh-keygen -lf` output; the backend decodes the same 32 bytes.
    expect(agent("SHA256:z/fSv0Z0RZS+Lccbc6ZoOWwt/fbj1VFJGSBKQbo4icE")).toEqual({});
    const error = {
      agent_key: "The agent key must be given by its SHA256 fingerprint, as ssh-add -l prints it",
    };
    for (const bad of [
      "laptop",
      "SHA256:",
      "SHA256:abc",
      "MD5:z/fSv0Z0RZS+Lccbc6ZoOWwt/fbj1VFJGSBKQbo4icE",
      // The last character's two spare bits are not zero, which base64 decoding refuses.
      "SHA256:z/fSv0Z0RZS+Lccbc6ZoOWwt/fbj1VFJGSBKQbo4icF",
    ]) {
      expect(agent(bad), bad).toEqual(error);
    }
  });

  it("only requires a password when asked to", () => {
    const draft = { name: null, username: "root", type: "password" as const, password: "" };
    expect(credentialFieldErrors(draft)).toEqual({});
    expect(credentialFieldErrors(draft, { requirePassword: true })).toEqual({
      password: "Password is required",
    });
  });

  it("requires a key path for a path-based SSH key", () => {
    expect(
      credentialFieldErrors({ name: null, username: "root", type: "ssh_key", privateKeyPath: " " }),
    ).toEqual({ key_path: "Private key path is required" });
  });

  it("requires inline key contents unless the stored secrets are kept", () => {
    const draft = {
      name: null,
      username: "root",
      type: "ssh_key" as const,
      keySource: "inline" as const,
      privateKey: "",
    };
    expect(credentialFieldErrors(draft)).toEqual({
      key_inline: "Private key contents are required",
    });
    expect(credentialFieldErrors(draft, { keepSecrets: true })).toEqual({});
  });
});
