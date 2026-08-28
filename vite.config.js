import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';

// @kabelsalat/web@0.4.1 (a transitive dependency pulled in by @strudel/core
// for an unrelated feature -- Kabelsalat is a separate signal-graph
// language, not something Phase 0 uses) ships a package.json with no
// "exports" field, so Node's own ESM/CJS interop falls back to its CJS
// `main` build. That CJS build assigns its exports (e.g. `SalatRepl`) onto a
// local factory parameter inside a UMD wrapper rather than directly onto
// `exports`/`module.exports`, which Node's static cjs-module-lexer can't see
// -- so a plain `node` import of @strudel/core throws
// "SyntaxError: The requested module '@kabelsalat/web' does not provide an
// export named 'SalatRepl'" despite the export genuinely existing. Aliasing
// straight to the package's own ESM build sidesteps that interop bug. This
// only affects module *resolution*; it changes nothing about Strudel's
// actual API surface, which is what Phase 0 is here to verify.
const kabelsalatWebEsm = fileURLToPath(
  new URL('./node_modules/@kabelsalat/web/dist/index.mjs', import.meta.url),
);

export default defineConfig({
  resolve: {
    alias: {
      '@kabelsalat/web': kabelsalatWebEsm,
    },
  },
  test: {
    environment: 'node',
    // Without this, Vitest externalizes node_modules deps and loads them
    // via Node's native resolver for speed -- which bypasses the
    // resolve.alias above entirely and re-triggers the @kabelsalat/web
    // interop bug described above. Forcing these through Vite's own
    // transform/resolve pipeline is what makes the alias take effect.
    server: {
      deps: {
        inline: [/@strudel\//, /@kabelsalat\//],
      },
    },
  },
});
