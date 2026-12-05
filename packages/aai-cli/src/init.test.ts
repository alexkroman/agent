// Copyright 2025 the AAI authors. MIT license.

import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, type MockInstance, vi } from "vitest";
import { patchPackageJsonForWorkspace, runInit } from "./_init.ts";
import { createFakeUi, type FakeUi, test, writeFiles } from "./_test-utils.ts";
import { fileExists } from "./_utils.ts";
import { executeInit, promptTemplate } from "./init.ts";

/**
 * Create a fake templates root (real scaffold files + test extras) and point
 * template resolution at it via AAI_TEMPLATES_DIR.
 */
async function useFakeTemplates(dir: string): Promise<void> {
  const rootDir = path.join(dir, "fake-root");
  // Copy real scaffold files so tests validate actual scaffold content
  const realScaffold = path.resolve(import.meta.dirname, "../../aai-templates/scaffold");
  await fs.cp(realScaffold, path.join(rootDir, "scaffold"), { recursive: true });
  await writeFiles(rootDir, {
    "scaffold/shared.txt": "from shared",
    "scaffold/.env.example": "MY_KEY=",
    "templates/quickstart-agent/agent.json": JSON.stringify({ name: "Default Name" }),
    "templates/quickstart-agent/readme.txt": "hello",
    // Empty package.json. It no longer keeps the install away — the scaffold's
    // dependencies are merged UNDER a template manifest rather than skipped
    // (layerScaffold) — so tests that reach installDeps stub execa.
    "templates/quickstart-agent/package.json": "{}",
  });
  vi.stubEnv("AAI_TEMPLATES_DIR", rootDir);
}

/**
 * The terminal `executeInit` is handed: a recording spinner (so a spec can
 * assert it was stopped) and a template picker whose default answers with
 * `initialValue` — a user pressing Enter — so a spec asserting the picker was
 * NOT reached (`--yes`, JSON mode) fails on the call count rather than on a
 * stray `undefined` three functions later.
 */
let ui: FakeUi;

// executeInit shells out (a `--version` probe per manager, safe-chain, the
// install) only when the scaffolded project has dependencies; it is handed
// this recorder in place of execa so those paths are testable hermetically.
const execaMock = vi.fn();

/**
 * `init` SCAFFOLDS and stops — it must never publish. It used to deploy to
 * production as a side effect of creating a directory, so the specs below
 * assert that nothing reached the network, rather than assume it.
 */
let fetchSpy: MockInstance<typeof fetch>;

beforeEach(() => {
  ui = createFakeUi();
  ui.prompts.select.mockImplementation(async ({ initialValue }) => initialValue ?? "");
  fetchSpy = vi.spyOn(globalThis, "fetch");
});

/**
 * Pin the invoking manager for a spec.
 *
 * `npm_config_user_agent` is set by whatever ran this suite — pnpm in CI — and
 * detection reads it FIRST, so a spec that does not stub it is asserting about
 * the machine rather than about the code. Duplicated in
 * `init-package-manager.test.ts`, which owns the detection groups: three lines
 * of env stub, and routing it through `_test-utils.ts` would put a helper only
 * two files want into the module every spec in the package imports.
 */
function stubUserAgent(ua: string | undefined): void {
  vi.stubEnv("npm_config_user_agent", ua ?? "");
}

/** Add a template whose package.json declares deps, so installDeps runs. */
async function addDepsTemplate(dir: string): Promise<void> {
  await writeFiles(path.join(dir, "fake-root"), {
    "templates/deps/agent.json": JSON.stringify({ name: "Deps" }),
    "templates/deps/package.json": JSON.stringify({ dependencies: { zod: "^4.0.0" } }),
  });
}

describe("runInit", () => {
  test("copies template and shared files to target", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "output");
    await runInit({ targetDir: target, template: "quickstart-agent" });
    expect(await fs.readFile(path.join(target, "agent.json"), "utf-8")).toContain("Default Name");
    expect(await fs.readFile(path.join(target, "readme.txt"), "utf-8")).toBe("hello");
    expect(await fs.readFile(path.join(target, "shared.txt"), "utf-8")).toBe("from shared");
  });

  test("skips node_modules", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "output");
    await runInit({ targetDir: target, template: "quickstart-agent" });
    expect(await fileExists(path.join(target, "node_modules"))).toBe(false);
    expect(await fileExists(path.join(target, "package.json"))).toBe(true);
  });

  test("copies .env.example to .env from shared", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "output");
    await runInit({ targetDir: target, template: "quickstart-agent" });
    expect(await fileExists(path.join(target, ".env"))).toBe(true);
    expect(await fs.readFile(path.join(target, ".env"), "utf-8")).toBe("MY_KEY=");
  });
});

describe("scaffold client.tsx", () => {
  test("scaffold does not include client.tsx (default UI served by dev server)", async ({
    tmpDir: dir,
  }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "output");
    await runInit({ targetDir: target, template: "quickstart-agent" });
    const clientPath = path.join(target, "client.tsx");
    expect(await fileExists(clientPath)).toBe(false);
  });
});

describe("executeInit", () => {
  beforeEach(() => {
    // `restoreMocks` restores SPIES; a module-level `vi.fn()` was never one, so
    // its calls would accumulate across this file.
    execaMock.mockReset();
  });

  test("installs deps when the template declares dependencies", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "with-deps");
    stubUserAgent("pnpm/10.29.3 npm/? node/v24.10.0 linux x64");
    // safe-chain missing, pnpm install ok. There is no `corepack enable`
    // any more — the install only ever runs a manager that answered
    // `--version`, which is what made that call unnecessary.
    execaMock.mockImplementation((cmd: string) =>
      Promise.resolve({ failed: cmd === "safe-chain" }),
    );
    const result = await executeInit(
      { dir: target, template: "deps" },
      { silent: true, ui, exec: execaMock },
    );

    expect(result.ok).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
    const pnpmCall = execaMock.mock.calls.find(([cmd]) => cmd === "pnpm");
    expect(pnpmCall?.[1]).toContain("install");
    expect(pnpmCall?.[2]).toEqual({ cwd: target });
  });

  test("`install: false` scaffolds and runs no install", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "no-install");
    stubUserAgent("pnpm/10.29.3 npm/? node/v24.10.0 linux x64");
    execaMock.mockImplementation((cmd: string) =>
      Promise.resolve({ failed: cmd === "safe-chain" }),
    );
    const result = await executeInit(
      { dir: target, template: "deps", install: false },
      { silent: true, ui, exec: execaMock },
    );

    expect(result.ok).toBe(true);
    expect(await fileExists(path.join(target, "package.json"))).toBe(true);
    const installCalls = execaMock.mock.calls.filter(([, args]) =>
      (args as string[] | undefined)?.includes("install"),
    );
    expect(installCalls).toEqual([]);
  });

  test("routes the install through safe-chain when it is on PATH", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "safe-chained");
    stubUserAgent("pnpm/10.29.3 npm/? node/v24.10.0 linux x64");
    execaMock.mockResolvedValue({ failed: false });

    await executeInit({ dir: target, template: "deps" }, { silent: true, ui, exec: execaMock });

    // Skip the `safe-chain --version` probe; find the actual install.
    const installCall = execaMock.mock.calls.find(
      ([cmd, args]) => cmd === "safe-chain" && (args as string[]).includes("install"),
    );
    expect(installCall?.[1]).toEqual(
      expect.arrayContaining(["pnpm", "--safe-chain-skip-minimum-package-age", "install"]),
    );
  });

  test("reports the diagnostics when the install fails", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "broken-install");
    stubUserAgent("pnpm/10.29.3 npm/? node/v24.10.0 linux x64");
    execaMock.mockImplementation((cmd: string) =>
      cmd === "pnpm"
        ? Promise.reject(new Error("registry unreachable"))
        : Promise.resolve({ failed: true }),
    );

    const result = await executeInit(
      { dir: target, template: "deps" },
      { silent: true, ui, exec: execaMock },
    );

    // Both diagnostics ride the RESULT as well as `log.warn`, which JSON
    // mode silences: without them a scripted `aai init` could not tell this
    // outcome from a clean run, both being `{ ok: true }`.
    expect(result).toMatchObject({
      ok: true,
      data: {
        dir: target,
        template: "deps",
        warnings: [
          expect.stringContaining("pnpm install failed: registry unreachable"),
          // The remedy names the manager that RAN. It used to say "Install
          // pnpm (`npm install -g pnpm`)" whatever had failed, which for an
          // npm user is advice to install a second manager to work around a
          // bug in this command.
          expect.stringContaining("pnpm install"),
        ],
      },
    });
  });

  test("an npm user gets npm — the install, the README and the manifest pin", async ({
    tmpDir: dir,
  }) => {
    await useFakeTemplates(dir);
    // Not dev mode: `patchPackageJsonForWorkspace` DROPS `packageManager`
    // for a project linked into this workspace, so the stamp is only
    // observable on the path a real `aai init` takes.
    vi.stubEnv("AAI_NO_DEV", "1");
    stubUserAgent("npm/10.9.2 node/v25.1.0 linux x64");
    execaMock.mockResolvedValue({ failed: false });
    const target = path.join(dir, "npm-user");

    const result = await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });
    expect(result.ok).toBe(true);

    // The install RAN npm. Node >= 25 ships no corepack, so the old
    // `corepack enable` + pnpm path could not install this project at all.
    expect(execaMock.mock.calls).toEqual([["npm", ["install"], { cwd: target }]]);
    // `--ignore-workspace` is pnpm's flag; passing it to npm is an unknown
    // argument.
    expect(execaMock.mock.calls[0]?.[1]).not.toContain("--ignore-workspace");

    const manifest = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf-8")) as {
      packageManager?: string;
    };
    // The scaffold ships `pnpm@…`, which pnpm and Yarn both READ and refuse
    // to run against — so a project installed with npm must not carry it.
    expect(manifest.packageManager).toBe("npm@10.9.2");

    const readme = await fs.readFile(path.join(target, "README.md"), "utf-8");
    expect(readme).toContain("npm install");
    expect(readme).not.toContain("pnpm");
  });

  test("a pnpm user keeps the pnpm pin and the pnpm README", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    vi.stubEnv("AAI_NO_DEV", "1");
    stubUserAgent("pnpm/10.29.3 npm/? node/v24.10.0 linux x64");
    execaMock.mockResolvedValue({ failed: false });
    const target = path.join(dir, "pnpm-user");

    await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });

    const manifest = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf-8")) as {
      packageManager?: string;
    };
    expect(manifest.packageManager).toBe("pnpm@10.29.3");
    const readme = await fs.readFile(path.join(target, "README.md"), "utf-8");
    expect(readme).toContain("pnpm install");
    expect(readme).toContain("pnpm run dev");
  });

  test("skips the install entirely when node_modules already exists", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "preinstalled");
    await fs.mkdir(path.join(target, "node_modules"), { recursive: true });

    await executeInit({ dir: target, template: "deps" }, { silent: true, ui, exec: execaMock });

    expect(execaMock).not.toHaveBeenCalled();
  });

  test("scaffolds a project without publishing it", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "my-agent");

    // execa is mocked with no implementation, so the scaffold's install
    // fails — hence the warnings; the files below are what say the scaffold
    // itself ran.
    const result = await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });

    expect(result).toMatchObject({
      ok: true,
      data: { dir: target, template: "quickstart-agent" },
    });
    expect(await fileExists(path.join(target, "agent.json"))).toBe(true);
    expect(await fileExists(path.join(target, "shared.txt"))).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test("picks a template through the selector when --template is omitted", async ({
    tmpDir: dir,
  }) => {
    await useFakeTemplates(dir);
    await addDepsTemplate(dir);
    const target = path.join(dir, "picked");
    // The author scrolls off the pre-selected default and chooses `deps`.
    ui.prompts.select.mockResolvedValueOnce("deps");

    const result = await executeInit({ dir: target }, { ui, exec: execaMock });

    expect(ui.prompts.select).toHaveBeenCalledTimes(1);
    if (result.ok) expect(result.data.template).toBe("deps");
    // The template's own file, not the scaffold's — the pick reached the copy.
    expect(await fileExists(path.join(target, "agent.json"))).toBe(true);
    expect(await fileExists(path.join(target, "readme.txt"))).toBe(false);
  });

  test("--yes takes the default template without prompting", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    // A SECOND template, so the assertion below is about the `--yes` guard
    // rather than about promptTemplate's "one choice is not a choice" exit.
    await addDepsTemplate(dir);
    const target = path.join(dir, "yes-mode");

    const result = await executeInit({ dir: target, yes: true }, { ui, exec: execaMock });

    expect(ui.prompts.select).not.toHaveBeenCalled();
    if (result.ok) expect(result.data.template).toBe("quickstart-agent");
  });

  /**
   * JSON mode is AUTO-DETECTED on a pipe and reaches here as `silent`, so a
   * prompt on this path would hang a scripted `aai init | jq` on a terminal
   * read nobody is watching.
   */
  test("silent mode takes the default template without prompting", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    // Two templates, for the same reason as the spec above.
    await addDepsTemplate(dir);
    const target = path.join(dir, "silent-mode");

    const result = await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });

    expect(ui.prompts.select).not.toHaveBeenCalled();
    if (result.ok) expect(result.data.template).toBe("quickstart-agent");
  });

  test("refuses to overwrite an existing agent.ts without --force", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "existing");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, "agent.ts"), "// existing agent");

    await expect(
      executeInit({ dir: target }, { silent: true, ui, exec: execaMock }),
    ).rejects.toThrow("agent.ts already exists");
  });

  test("refuses a `*-preview` directory at init, with the publish-time reason", async ({
    tmpDir: dir,
  }) => {
    // The failure this pins: `aai init my-agent-preview` scaffolded happily
    // and only `aai publish` refused the name, days later. The studio's
    // orphan-preview sweep reaps that slug hourly (`projectNameFromDir`).
    await useFakeTemplates(dir);
    const target = path.join(dir, "my-agent-preview");
    await expect(
      executeInit(
        { dir: target, template: "quickstart-agent" },
        { silent: true, ui, exec: execaMock },
      ),
    ).rejects.toThrow(/Can't derive a project name from my-agent-preview.*-preview/);
    expect(await fileExists(path.join(target, "agent.ts"))).toBe(false);
  });

  // `slugifyName` strips these from the PROJECT name, so the `-preview` check
  // above passed them; the directory on disk kept a newline or a U+202E that
  // makes it render as a different name. Built from code points so this file
  // itself carries no invisible characters.
  test.for([
    ["a newline", `my${String.fromCodePoint(0x0a)}agent`],
    ["a right-to-left override", `evil${String.fromCodePoint(0x20_2e)}st.ta`],
    ["a bidi isolate", `my${String.fromCodePoint(0x20_66)}agent`],
  ] as const)(
    "refuses a directory name containing %s, writing nothing",
    async ([, name], { tmpDir: dir }) => {
      await useFakeTemplates(dir);
      const target = path.join(dir, name);
      await expect(
        executeInit(
          { dir: target, template: "quickstart-agent" },
          { silent: true, ui, exec: execaMock },
        ),
      ).rejects.toMatchObject({
        code: "invalid_dir",
        // Escaped: the refusal must not render the trick it refuses.
        message: expect.not.stringContaining(name),
      });
      expect(await fileExists(target)).toBe(false);
    },
  );

  test("--force overwrites an existing project", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "existing");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(path.join(target, "agent.ts"), "// existing agent");

    const result = await executeInit(
      { dir: target, force: true },
      { silent: true, ui, exec: execaMock },
    );
    expect(result.ok).toBe(true);
    expect(await fileExists(path.join(target, "agent.json"))).toBe(true);
  });

  /**
   * The regression this file exists to hold: `init` used to publish to
   * production once the install succeeded, so scaffolding a directory reached
   * for credentials the author might not have and shipped a template agent
   * nobody had run. An install that SUCCEEDS is the precondition it used to
   * need, which is why this spec lets it.
   */
  test("never publishes, even when the install succeeds", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "not-deployed");
    execaMock.mockResolvedValue({ failed: false });

    const result = await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, data: { dir: target, template: "quickstart-agent" } });
  });

  test("a clean init carries no warnings field at all", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);
    const target = path.join(dir, "clean");
    execaMock.mockResolvedValue({ failed: false });

    const result = await executeInit({ dir: target }, { silent: true, ui, exec: execaMock });

    expect(result).toEqual({ ok: true, data: { dir: target, template: "quickstart-agent" } });
  });

  test("a scaffold failure stops the spinner instead of leaking it", async ({ tmpDir: dir }) => {
    await useFakeTemplates(dir);

    // No such template: runInit throws inside the spinner's window. The
    // leak this guards is a clack spinner whose interval and raw-mode
    // stdin hook outlive the throw — it is only ever started when the UI
    // is not suppressed, so this runs without `{ silent: true }`.
    await expect(
      executeInit(
        { dir: path.join(dir, "boom"), template: "no-such-template" },
        { ui, exec: execaMock },
      ),
    ).rejects.toThrow();

    expect(ui.spinner.started).toHaveLength(1);
    expect(ui.spinner.stopped).toEqual([expect.stringContaining("Could not create")]);
  });
});

describe("patchPackageJsonForWorkspace", () => {
  test("rewrites workspace deps to link: paths", async ({ tmpDir: dir }) => {
    const target = path.join(dir, "my-agent");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(
      path.join(target, "package.json"),
      JSON.stringify({
        packageManager: "pnpm@10.29.3",
        dependencies: {
          "@alexkroman1/aai": "^0.12.3",
          "@alexkroman1/aai-ui": "^0.12.3",
          preact: "^10.29.0",
        },
        devDependencies: {
          "@alexkroman1/aai-cli": "^0.12.3",
          vitest: "^4.1.1",
        },
      }),
    );

    await patchPackageJsonForWorkspace(target);

    const result = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf-8"));
    expect(result.name).toBe("my-agent");
    expect(result.packageManager).toBeUndefined();
    expect(result.dependencies["@alexkroman1/aai"]).toMatch(/^link:/);
    expect(result.dependencies["@alexkroman1/aai"]).toContain("/aai");
    expect(result.dependencies["@alexkroman1/aai-ui"]).toMatch(/^link:/);
    expect(result.dependencies.preact).toBe("^10.29.0");
    expect(result.devDependencies["@alexkroman1/aai-cli"]).toMatch(/^link:/);
    expect(result.devDependencies.vitest).toBe("^4.1.1");
  });

  /**
   * The expected set is DERIVED from the scaffold rather than listed, because
   * the map it checks is hand-kept and the spec above hand-lists the same three
   * names it did — so the two agreed with each other while `aai-runtime`, split
   * out into its own published package, was linked by neither. `aai init` then
   * resolved it from the real npm registry: a 404 before that package's first
   * release, and a stale published copy after it, in a project whose whole
   * point is running against the working tree.
   */
  test("links every @alexkroman1 dependency the scaffold declares", async ({ tmpDir: dir }) => {
    const scaffold = JSON.parse(
      await fs.readFile(
        path.resolve(import.meta.dirname, "../../aai-templates/scaffold/package.json"),
        "utf-8",
      ),
    ) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

    const declared = ["dependencies", "devDependencies"].flatMap((field) =>
      Object.keys(scaffold[field as "dependencies" | "devDependencies"] ?? {}).filter((name) =>
        name.startsWith("@alexkroman1/"),
      ),
    );
    // A floor: an empty list would make every assertion below vacuous, which
    // is the shape of a spec that passes because it stopped measuring.
    expect(declared.length).toBeGreaterThanOrEqual(4);

    const target = path.join(dir, "my-agent");
    await fs.mkdir(target, { recursive: true });
    await fs.writeFile(
      path.join(target, "package.json"),
      JSON.stringify({
        dependencies: scaffold.dependencies,
        devDependencies: scaffold.devDependencies,
      }),
    );

    await patchPackageJsonForWorkspace(target);

    const result = JSON.parse(await fs.readFile(path.join(target, "package.json"), "utf-8")) as {
      dependencies: Record<string, string>;
      devDependencies: Record<string, string>;
    };
    for (const name of declared) {
      const range = result.dependencies[name] ?? result.devDependencies[name];
      expect(range, `${name} must be linked to the working tree`).toMatch(/^link:/);
      // The directory under packages/ is the package name without the scope,
      // so a link pointing at the wrong sibling fails here too.
      expect(range).toContain(`/${name.slice("@alexkroman1/".length)}`);
    }
  });
});

describe("promptTemplate", () => {
  test("offers every shipped template, default first and hinted", async () => {
    const picked = await promptTemplate(
      () => Promise.resolve(["topic-briefing-agent", "pizza-ordering-agent", "quickstart-agent"]),
      ui,
    );

    expect(picked).toBe("quickstart-agent");
    const opts = ui.prompts.select.mock.calls[0]?.[0] as {
      initialValue: string;
      options: { value: string; hint?: string }[];
    };
    expect(opts.initialValue).toBe("quickstart-agent");
    // Hoisted to the top so the pre-selected entry is the one under the cursor,
    // rather than somewhere down a two-dozen-entry scroll.
    expect(opts.options.map((o) => o.value)).toEqual([
      "quickstart-agent",
      "topic-briefing-agent",
      "pizza-ordering-agent",
    ]);
    expect(opts.options[0]?.hint).toBeTruthy();
    expect(opts.options[1]?.hint).toBeUndefined();
  });

  test("keeps the listed order when the default is not among them", async () => {
    await promptTemplate(() => Promise.resolve(["alpha", "beta"]), ui);

    const opts = ui.prompts.select.mock.calls[0]?.[0] as {
      initialValue: string;
      options: { value: string }[];
    };
    expect(opts.initialValue).toBe("alpha");
    expect(opts.options.map((o) => o.value)).toEqual(["alpha", "beta"]);
  });

  test("does not prompt when there is nothing to choose between", async () => {
    expect(await promptTemplate(() => Promise.resolve(["only-one"]), ui)).toBe("only-one");
    // An empty list is a broken install; the error belongs to the copy step,
    // which names the templates it did find.
    expect(await promptTemplate(() => Promise.resolve([]), ui)).toBe("quickstart-agent");
    expect(ui.prompts.select).not.toHaveBeenCalled();
  });
});
