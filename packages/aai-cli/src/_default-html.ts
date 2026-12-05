// Copyright 2025 the AAI authors. MIT license.

/**
 * Default index.html for agents with a custom client.tsx but no index.html.
 * Used by both the dev server (Vite HMR) and the production bundler.
 * Users can override by placing their own index.html in the project root.
 */

import { existsSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { requestPath } from "@alexkroman1/aai/internal";
import type { Plugin, ViteDevServer } from "vite";
import { CliError } from "./_output.ts";
import { errorMessage } from "./_utils.ts";

export const DEFAULT_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>aai</title>
    <link rel="icon" href="./favicon.ico" />
    <style>html, body { background: #FAFAFA; margin: 0; }</style>
  </head>
  <body>
    <main id="app"></main>
    <script type="module" src="./client.tsx"></script>
  </body>
</html>`;

/** The one middleware {@link fallbackHtmlPlugin} installs, typed to what it touches. */
export type FallbackHtmlMiddleware = (
  req: { url?: string | undefined; originalUrl?: string | undefined },
  res: { setHeader(name: string, value: string): unknown; end(body: string): unknown },
  next: (err?: unknown) => void,
) => void;

/**
 * The slice of Vite's dev server the plugin uses. `ViteDevServer` satisfies it
 * structurally; naming the slice is what lets a spec hand the hook a plain
 * double instead of casting one to the whole server.
 */
export type FallbackHtmlServer = Pick<ViteDevServer, "transformIndexHtml"> & {
  middlewares: { use(fn: FallbackHtmlMiddleware): unknown };
};

/**
 * Vite plugin that serves a fallback index.html in dev mode when one doesn't
 * exist on disk. No-op if index.html exists (user override).
 */
export function fallbackHtmlPlugin(root: string) {
  const htmlExists = existsSync(path.join(root, "index.html"));
  return {
    name: "aai-fallback-html",
    configureServer(server: FallbackHtmlServer) {
      if (htmlExists) return;
      server.middlewares.use((req, res, next) => {
        // By PATH: the query is the page's (`?resume=1`, an OAuth return's
        // `?status=success`), and matching the raw url 404'd every page opened with one.
        const pathname = requestPath(req.url);
        if (pathname === "/" || pathname === "/index.html") {
          // .catch (not a two-arg .then) so a throw in the fulfillment
          // callback is also routed to next() instead of going unhandled.
          server
            .transformIndexHtml("/", DEFAULT_HTML, req.originalUrl)
            .then((html) => {
              res.setHeader("Content-Type", "text/html");
              res.end(html);
            })
            .catch(next);
          return;
        }
        next();
      });
    },
  } satisfies Plugin;
}

/**
 * Write a temporary index.html for Vite build (HTML must be on disk for build).
 * Returns a cleanup function to remove it. No-op if index.html already exists.
 */
export function writeTempHtml(root: string): () => void {
  const htmlPath = path.join(root, "index.html");
  if (existsSync(htmlPath))
    return () => {
      /* no-op: user-provided */
    };
  const cleanup = () => {
    try {
      unlinkSync(htmlPath);
    } catch {
      /* best-effort cleanup */
    }
  };
  try {
    writeFileSync(htmlPath, DEFAULT_HTML);
  } catch (err) {
    // A partial write (ENOSPC) must not leave a stray index.html behind.
    cleanup();
    // Guidance stays in the MESSAGE: published `/client-bundler` reaches this.
    throw CliError.wrap(
      err,
      "build_failed",
      `Failed to write a temporary index.html at ${htmlPath} for the client build — ` +
        `is the project directory writable? (${errorMessage(err)})`,
    );
  }
  return cleanup;
}
