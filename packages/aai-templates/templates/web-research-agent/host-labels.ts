/**
 * Which outlets a turn READ, and which of them a reply NAMED — the two halves
 * of the citation check in `agent.eval.test.ts`, kept here so each has a unit
 * spec (`host-labels.test.ts`) and the eval's verdict is not resting on string
 * handling nobody tested.
 *
 * Both halves were wrong in the same direction once, and that direction is the
 * dangerous one: a check that passes too easily. Taking the second-to-last
 * label turned `bbc.co.uk` into `co`, and a plain substring test then found
 * `co` in "according" — so a reply that cited nothing, or invented an outlet,
 * passed the very case written to catch it.
 */

/**
 * Second-level labels that are a registry's own category rather than anybody's
 * name: `bbc.co.uk`, `abc.net.au`, `ox.ac.uk`, `gov.uk`'s neighbours.
 *
 * A deliberately small rule, not the Public Suffix List — the list is a large
 * moving file and this is one eval's sanity check. It only fires under a
 * two-letter country TLD, which is where these appear as a suffix; under
 * `.com` or `.org` the second-level label IS the name.
 */
const GENERIC_SECOND_LEVEL: ReadonlySet<string> = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "gov",
  "net",
  "org",
]);

/**
 * The label a person would SAY for a host — `bbc` for `bbc.co.uk`,
 * `wikipedia` for `en.wikipedia.org`, `ft` for `ft.com` — or `undefined` for a
 * host that has none (an IP address, a bare `localhost`).
 */
export function registrableLabel(hostname: string): string | undefined {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  // An IPv6 literal, or an IPv4 one: an address names no outlet.
  if (host.includes(":") || /^\d+(\.\d+)*$/.test(host)) return undefined;
  const parts = host.split(".").filter((part) => part !== "");
  if (parts.length < 2) return undefined;
  const tld = parts.at(-1) ?? "";
  const second = parts.at(-2) ?? "";
  if (parts.length >= 3 && tld.length === 2 && GENERIC_SECOND_LEVEL.has(second)) {
    return parts.at(-3);
  }
  return second;
}

/** The URL fields a `web_search` result carries, as JSON. */
const URL_FIELD = /"url"\s*:\s*"(https?:\/\/[^"]+)"/g;

/**
 * The registrable label of every host this turn's tool results mentioned,
 * deduped.
 *
 * Reading the hosts out of the RESULTS rather than listing outlets by hand is
 * what makes the citation case self-calibrating: the claim is "it named a site
 * it just read", which stays true whatever the search engine returned today,
 * and which a fabricated source cannot satisfy.
 */
export function hostLabels(turn: { toolCalls: readonly { result?: string }[] }): string[] {
  const labels = turn.toolCalls.flatMap((call) =>
    [...(call.result ?? "").matchAll(URL_FIELD)].flatMap((match) => {
      const hostname = URL.parse(match[1] ?? "")?.hostname;
      const label = hostname === undefined ? undefined : registrableLabel(hostname);
      return label === undefined ? [] : [label];
    }),
  );
  return [...new Set(labels)];
}

/**
 * The labels `spoken` names as a WORD — so `ft` is found in "the FT reports"
 * and not in "after", and `bbc` in "the BBC says" and not in "bbcode".
 */
export function namedLabels(labels: readonly string[], spoken: string): string[] {
  const text = spoken.toLowerCase();
  return labels.filter((label) => {
    const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`).test(text);
  });
}
