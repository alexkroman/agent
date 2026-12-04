import { describe, expect, test } from "vitest";
import { hostLabels, namedLabels, registrableLabel } from "./host-labels.ts";

describe("registrableLabel", () => {
  test.each([
    // The doc comment's own examples, which the old `at(-2)` got wrong for
    // the first: it answered `co`, a word inside "according".
    ["bbc.co.uk", "bbc"],
    ["www.bbc.co.uk", "bbc"],
    ["en.wikipedia.org", "wikipedia"],
    ["ft.com", "ft"],
    ["www.ft.com", "ft"],
    // Other registries' generic second levels.
    ["abc.net.au", "abc"],
    ["example.com.au", "example"],
    ["www.ox.ac.uk", "ox"],
    // A ccTLD whose second level IS the name.
    ["www.spiegel.de", "spiegel"],
    ["news.bbc.com", "bbc"],
    ["BBC.CO.UK.", "bbc"],
  ])("%s → %s", (host, label) => {
    expect(registrableLabel(host)).toBe(label);
  });

  test.each(["127.0.0.1", "[::1]", "localhost", ""])("%s names no outlet", (host) => {
    expect(registrableLabel(host)).toBeUndefined();
  });
});

describe("hostLabels", () => {
  test("reads every result URL, deduped, and skips what is not one", () => {
    const turn = {
      toolCalls: [
        {
          result: JSON.stringify([
            { url: "https://www.bbc.co.uk/news/1" },
            { url: "https://en.wikipedia.org/wiki/Neil_Armstrong" },
            { url: "https://www.bbc.co.uk/news/2" },
          ]),
        },
        { result: JSON.stringify({ url: "https://www.ft.com/content/x" }) },
        { result: JSON.stringify({ url: "http://127.0.0.1:9/" }) },
        {},
      ],
    };
    expect(hostLabels(turn)).toEqual(["bbc", "wikipedia", "ft"]);
  });
});

describe("namedLabels", () => {
  test("matches a label as a word, in any case", () => {
    expect(namedLabels(["bbc", "ft"], "According to the BBC, it was Armstrong.")).toEqual(["bbc"]);
    expect(namedLabels(["ft"], "The FT reports it.")).toEqual(["ft"]);
    expect(namedLabels(["wikipedia"], "Wikipedia says Neil Armstrong.")).toEqual(["wikipedia"]);
  });

  test("does not find a label inside another word", () => {
    // The two false passes the substring test allowed: `ft` in "after", and
    // the `co` a two-level suffix used to produce in "according".
    expect(namedLabels(["ft"], "Shortly after landing, Armstrong stepped out.")).toEqual([]);
    expect(namedLabels(["co"], "According to records, it was Armstrong.")).toEqual([]);
  });
});
