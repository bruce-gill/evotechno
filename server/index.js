// Process entry point. Two jobs that must happen, in this order, before anything else:
//   1. Load .env (ANTHROPIC_API_KEY etc.) — not exported in the shell environment, so the
//      server must read the file itself. No `dotenv` dependency; the format needed is tiny.
//   2. Register the @kabelsalat/web resolve hook (see kabelsalatResolveHook.mjs) BEFORE any
//      module that transitively imports @strudel/core / @strudel/webaudio is loaded — including
//      transitively through server/anthropic.js, src/validate.js, src/soundCheck.js.
//
// Both must run before step 3, which is why the actual app (server/app.js, and everything it
// pulls in) is imported dynamically here rather than with a static `import` at the top of this
// file: static imports are resolved before this file's own body executes, which would resolve
// @strudel/core before the hook is registered and reproduce the exact
// "@kabelsalat/web does not provide an export named 'SalatRepl'" failure PHASE0-FINDINGS.md
// documents. A dynamic `import()` after `register()` has actually run does not have this
// problem.

import { register } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './dotenv.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

loadDotEnv(path.join(projectRoot, '.env'));

register(new URL('./kabelsalatResolveHook.mjs', import.meta.url));

const { createApp, DEFAULT_PORT } = await import('./app.js');
const { DEFAULT_DB_PATH } = await import('./db.js');

// createApp() defaults to an in-memory (':memory:') store so every existing test that calls it
// with no args stays hermetic (see server/app.js). The real running server is the one place that
// wants durable, on-disk persistence, so it opts in explicitly here.
const app = await createApp({ dbPath: DEFAULT_DB_PATH });
const port = Number(process.env.PORT) || DEFAULT_PORT;
app.listen(port, () => {
  console.log(`evotechno render server listening on http://localhost:${port}`);
});
