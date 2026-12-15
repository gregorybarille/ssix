import { describe, it, expect } from "vitest";
import {
  BackendError,
  errorMessage,
  fromRejection,
  hostKeyMismatchOf,
  otherError,
  toCommandError,
} from "@/lib/errors";

const MISMATCH = {
  code: "host_key_mismatch" as const,
  message: "The host key for h:22 has changed.",
  host_key: { host: "h", port: 22, fingerprint: "SHA256:abc" },
};

describe("backend errors", () => {
  it("turns a command's rejection into a BackendError that reads as its message", () => {
    const err = fromRejection(MISMATCH);
    expect(err).toBeInstanceOf(BackendError);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).toBe("The host key for h:22 has changed.");
    expect(`${err}`).toBe("The host key for h:22 has changed.");
    expect((err as BackendError).code).toBe("host_key_mismatch");
  });

  it("leaves anything else as it was rejected", () => {
    const thrown = new Error("x");
    expect(fromRejection(thrown)).toBe(thrown);
    expect(fromRejection("plain")).toBe("plain");
    expect(fromRejection(null)).toBeNull();
  });

  it("keeps the code and host key of what the backend said", () => {
    expect(toCommandError(new BackendError(MISMATCH))).toEqual(MISMATCH);
    expect(hostKeyMismatchOf(new BackendError(MISMATCH))).toEqual(MISMATCH.host_key);
    expect(toCommandError({ code: "secrets_locked", message: "locked" })).toEqual({
      code: "secrets_locked",
      message: "locked",
    });
  });

  it("makes an error from the page itself an `other` one", () => {
    expect(toCommandError(new Error("boom"))).toEqual(otherError("boom"));
    expect(toCommandError("refused")).toEqual(otherError("refused"));
    expect(hostKeyMismatchOf("HOST_KEY_MISMATCH host=h port=22 fingerprint=x")).toBeNull();
    expect(hostKeyMismatchOf(otherError("x"))).toBeNull();
  });

  it("reads the message of anything caught", () => {
    expect(errorMessage(new BackendError({ code: "other", message: "refused" }))).toBe("refused");
    expect(errorMessage(new Error("x"))).toBe("x");
    expect(errorMessage("text")).toBe("text");
    expect(errorMessage(42)).toBe("42");
  });
});
