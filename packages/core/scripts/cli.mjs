#!/usr/bin/env node
import { runStoreSetupCli } from "./store-setup-cli.mjs";

try {
  await runStoreSetupCli(process.argv.slice(2));
} catch (error) {
  // Avoid printing request bodies, session cookies or provider response details.
  const message =
    error instanceof Error && !["ZodError", "SyntaxError", "TypeError"].includes(error.name)
      ? error.message
      : "Invalid configuration, JSON or CMS response.";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}
