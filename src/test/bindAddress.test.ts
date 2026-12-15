import { describe, it, expect } from "vitest";
import { bindAddressError, isLoopbackAddress, isOpenToNetwork, listenAddress } from "@/lib/bindAddress";

describe("bindAddressError", () => {
  it.each(["", "  ", "127.0.0.1", " 192.168.1.5 ", "0.0.0.0", "255.255.255.255", "::1", "::", "fe80::1", "2001:db8::2"])(
    "accepts %j",
    (text) => expect(bindAddressError(text)).toBeNull(),
  );

  it.each(["localhost", "example.com", "1.2.3", "1.2.3.4.5", "256.0.0.1", "01.2.3.4", "127.0.0.1:80", "[::1]", "1:2", "fe80::1%en0", "::1/64", "::\t1", "::\n1", ":: 1"])(
    "refuses %j",
    (text) => expect(bindAddressError(text)).toMatch(/IP address/),
  );
});

describe("isLoopbackAddress", () => {
  it.each(["", " ", "127.0.0.1", "127.0.0.2", "::1", "0:0:0:0:0:0:0:1", "::ffff:127.0.0.1", "::FFFF:127.8.9.10", "::ffff:7f00:1"])("%j reaches only this computer", (text) =>
    expect(isLoopbackAddress(text)).toBe(true),
  );

  it.each(["0.0.0.0", "::", "192.168.1.5", "128.0.0.1", "fe80::1", "::\t1", "::ffff:128.0.0.1", "::ffff:0.0.0.0", "::fffe:127.0.0.1"])("%j can be reached from elsewhere", (text) =>
    expect(isLoopbackAddress(text)).toBe(false),
  );
});

describe("listenAddress", () => {
  it("falls back on loopback and puts brackets around IPv6", () => {
    expect(listenAddress({ local_port: 80 })).toBe("127.0.0.1:80");
    expect(listenAddress({ bind_address: "", local_port: 80 })).toBe("127.0.0.1:80");
    expect(listenAddress({ bind_address: "10.0.0.5", local_port: 80 })).toBe("10.0.0.5:80");
    expect(listenAddress({ bind_address: "::1", local_port: 80 })).toBe("[::1]:80");
  });
});

describe("isOpenToNetwork", () => {
  it.each([
    ["port_forward", "0.0.0.0", true],
    ["dynamic_forward", "192.168.1.5", true],
    ["port_forward", "::", true],
    ["port_forward", undefined, false],
    ["port_forward", "", false],
    ["port_forward", "127.0.0.2", false],
    ["dynamic_forward", "::1", false],
    // Not a valid address: the form refuses it, and nothing listens there.
    ["port_forward", "example.com", false],
    // A remote forward listens on the server, not here.
    ["remote_forward", "0.0.0.0", false],
  ])("a %s on %s: %s", (type, bind_address, open) => {
    expect(isOpenToNetwork({ type, bind_address })).toBe(open);
  });
});
