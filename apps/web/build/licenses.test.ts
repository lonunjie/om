import { describe, expect, it } from "vitest";
import { renderLicenses } from "./licenses.ts";

describe("licenses.txt", () => {
  it("starts with OM's own licence, groups the libraries by where they run, and prints a shared text once", () => {
    const mit = "MIT License\n\nCopyright (c) Someone";
    const text = renderLicenses("OM is free software.", [
      { title: "Libraries in the app (JavaScript)", notices: [{ name: "b-lib", version: "2.0.0", license: "MIT", text: mit }, { name: "a-lib", version: "1.0.0", license: "MIT", text: mit }] },
      { title: "Libraries in OM's Core (Rust)", notices: [{ name: "crate", version: "0.1.0", license: "Apache-2.0", text: null }] },
    ]);
    expect(text.startsWith("OM\n==\n\nOM is free software.")).toBe(true);
    expect(text.indexOf("a-lib 1.0.0 (MIT)")).toBeLessThan(text.indexOf("b-lib 2.0.0 (MIT)"));
    expect(text.split(mit)).toHaveLength(2);
    expect(text).toContain("crate 0.1.0 (Apache-2.0)\n\n(No license file in the package. License: Apache-2.0)");
  });
});
