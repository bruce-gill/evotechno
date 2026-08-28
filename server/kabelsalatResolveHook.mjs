// Node module-customization resolve hook (`node:module` `register()` API), needed so that
// plain `node server/index.js` (no Vite, no Vitest) can import `@strudel/core` /
// `@strudel/webaudio` at all.
//
// The problem (documented in PHASE0-FINDINGS.md "Packaging surprise not in the plan"):
// `@strudel/core` depends on `@kabelsalat/web@^0.4.1`, whose package.json has no "exports"
// field, so Node's plain ESM resolution falls back to its CJS `main` build. That CJS build is a
// UMD bundle that assigns its exports (including `SalatRepl`, which `@strudel/core` imports) to
// a local factory variable rather than directly to `exports`/`module.exports`, which Node's
// static `cjs-module-lexer` can't see. Result: a plain `import` of `@strudel/core` throws
// "SyntaxError: The requested module '@kabelsalat/web' does not provide an export named
// 'SalatRepl'" even though the export genuinely exists.
//
// vite.config.js works around this for `npm run dev` / `npm test` with a `resolve.alias`
// straight to `@kabelsalat/web`'s own ESM build. This hook does the exact same redirect, but at
// the Node module-loader level, so the plain-`node` server process (no Vite involved) can
// resolve it too. It changes nothing about Strudel's actual runtime API.
export async function resolve(specifier, context, nextResolve) {
  if (specifier === '@kabelsalat/web') {
    return nextResolve('@kabelsalat/web/dist/index.mjs', context);
  }
  return nextResolve(specifier, context);
}
