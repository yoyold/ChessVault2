import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import license from 'rollup-plugin-license';

/**
 * Packages whose files are deployed without passing through the bundle, so the
 * license plugin cannot see them: the Stockfish engine is served from
 * `public/engine/`, and the fonts are pulled in through CSS imports.
 */
function copiedAssetPackages() {
  return [
    { name: 'stockfish', licenseFile: 'Copying.txt' },
    { name: '@fontsource/archivo', licenseFile: 'LICENSE' },
    { name: '@fontsource/jetbrains-mono', licenseFile: 'LICENSE' },
    { name: '@fontsource/source-sans-3', licenseFile: 'LICENSE' },
  ].map(({ name, licenseFile }) => {
    const dir = fileURLToPath(new URL(`./node_modules/${name}/`, import.meta.url));
    const pkg = JSON.parse(readFileSync(`${dir}package.json`, 'utf8')) as {
      version: string;
      license: string;
      repository?: { url: string } | string;
    };
    return {
      name,
      version: pkg.version,
      license: pkg.license,
      repository: pkg.repository,
      licenseText: readFileSync(`${dir}${licenseFile}`, 'utf8'),
    };
  });
}

/**
 * Bundled dependencies (MIT, BSD, Apache-2.0, OFL, GPL) require their copyright
 * and license notices to accompany redistributed code. Minification strips
 * them, so they are collected into a file deployed next to index.html.
 */
const thirdPartyNotices = {
  ...license({
    thirdParty: {
      includePrivate: false,
      output: {
        file: fileURLToPath(new URL('./dist/THIRD-PARTY-NOTICES.txt', import.meta.url)),
        template: (dependencies) =>
          [
            'Third-party software bundled with ChessVault2',
            '==============================================',
            '',
            'ChessVault2 itself is licensed under GPL-3.0-or-later.',
            'Source code: https://github.com/yoyold/ChessVault2',
            '',
            '-'.repeat(78),
            '',
            ...[...dependencies, ...copiedAssetPackages()]
              .sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''))
              .map((dep) => {
                const repo = typeof dep.repository === 'string' ? dep.repository : dep.repository?.url;
                return [
                  `${dep.name ?? 'unknown'} ${dep.version ?? ''}`.trim(),
                  `License: ${dep.license ?? 'unknown'}`,
                  ...(repo ? [`Repository: ${repo}`] : []),
                  '',
                  dep.licenseText?.trim() ?? '(no license text shipped with the package)',
                  '',
                  '-'.repeat(78),
                  '',
                ].join('\n');
              }),
          ].join('\n'),
      },
    },
  }),
  apply: 'build',
} as Plugin;

/**
 * Build identity the app shows at the bottom and in the settings (see `src/lib/build.ts`).
 * The dev server and the test run define none of it, which reads as an unbuilt run there.
 */
function buildInfo() {
  const pkg = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')) as { version: string };
  let commit = '';
  try {
    commit = execSync('git rev-parse --short HEAD', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    // built outside a git checkout
  }
  return {
    __BUILD_VERSION__: JSON.stringify(pkg.version),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
    __BUILD_COMMIT__: JSON.stringify(commit),
  };
}

/**
 * Cross-origin isolation for the multi-threaded engine (see `src/lib/isolation.ts`). The dev and
 * preview servers send the headers themselves; on a static host the service worker adds them.
 */
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

// base './' => runs unchanged on GitHub Pages, Cloudflare Pages, Netlify or locally.
export default defineConfig({
  base: './',
  define: buildInfo(),
  plugins: [react(), thirdPartyNotices],
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
});
