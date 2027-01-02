// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { commonsGifs } from "./commonsGifs";
import { gifLevel } from "../../../../packages/om-ui/src/expressive/gifLevel";

const page = (over: Record<string, unknown> = {}, license = "CC BY-SA 4.0") => ({
  index: 1, title: "File:Waving cat.gif",
  imageinfo: [{
    mime: "image/gif", size: 1000, url: "https://upload.wikimedia.org/a/cat.gif", thumburl: "https://upload.wikimedia.org/a/200px-cat.gif",
    descriptionurl: "https://commons.wikimedia.org/wiki/File:Waving_cat.gif",
    extmetadata: { Artist: { value: "<a href=\"x\">Ann &amp; Bo</a>" }, LicenseShortName: { value: license }, LicenseUrl: { value: "https://creativecommons.org/licenses/by-sa/4.0" } },
    ...over,
  }],
});
const answering = (body: unknown) => vi.fn<typeof fetch>(() => Promise.resolve(new Response(JSON.stringify(body))));
const signal = new AbortController().signal;

afterEach(() => { commonsGifs().setEnabled("p", false); });

describe("Wikimedia Commons GIF search (ADR-0475)", () => {
  it("is off at first and asks nobody anything until turned on", async () => {
    const fetcher = answering({});
    const source = commonsGifs(fetcher);
    expect(source.enabled("p")).toBe(false);
    await expect(source.search("p", "cat", 10_000, signal)).rejects.toThrow("off");
    expect(fetcher).not.toHaveBeenCalled();
    source.setEnabled("p", true);
    expect(commonsGifs(fetcher).enabled("p")).toBe(true);
    expect(commonsGifs(fetcher).enabled("other")).toBe(false);
    source.setEnabled("p", false);
    expect(commonsGifs(fetcher).enabled("p")).toBe(false);
  });

  it("keeps only licensed GIFs that fit, from Wikimedia's own hosts, with plain credit", async () => {
    const source = commonsGifs(answering({ query: { pages: [
      page(), page({ size: 20_000 }), page({}, ""), page({ mime: "image/png" }), page({ url: "https://elsewhere.example/cat.gif" }),
    ] } }));
    source.setEnabled("p", true);
    const found = await source.search("p", "cat", 10_000, signal);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ title: "Waving cat", author: "Ann & Bo", license: "CC BY-SA 4.0" });
  });

  it("treats a busy reply as a failure", async () => {
    const source = commonsGifs(answering({ error: { code: "cirrussearch-too-busy-error" } }));
    source.setEnabled("p", true);
    await expect(source.search("p", "cat", 10_000, signal)).rejects.toThrow("refused");
  });

  it("reads an unknown privacy level as Maximum and a mix as Hardened (ADR-0475)", () => {
    expect(gifLevel(undefined)).toBe("maximum");
    expect(gifLevel("maximum")).toBe("maximum");
    expect(gifLevel("custom")).toBe("hardened");
    expect(gifLevel("recommended")).toBe("recommended");
  });
});
