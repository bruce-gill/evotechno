// Minimal .env loader shared by server/index.js and any test that needs a real
// ANTHROPIC_API_KEY (e.g. the prompt-cache verification test). No `dotenv` dependency for
// something this small: KEY=VALUE per line, `#` comments, optional surrounding quotes.
// Existing process.env values always win, matching conventional dotenv precedence, so an
// operator's real exported env var still overrides the file.

import { readFileSync, existsSync } from 'node:fs';

/**
 * @param {string} file - absolute path to a .env file
 */
export function loadDotEnv(file) {
  if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8');
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) {
      process.env[key] = value;
    }
  }
}
