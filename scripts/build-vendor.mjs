import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PUBLIC_VENDOR = path.join(ROOT, 'public', 'vendor');

fs.mkdirSync(PUBLIC_VENDOR, { recursive: true });

const sharedBuildOpts = {
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  define: {
    global: 'globalThis',
    'process.env.NODE_ENV': '"production"',
  },
};

const entries = [
  { in: 'src/client/solana-web3.ts', out: 'solana-web3.js' },
  { in: 'src/client/coinbase-sdk.ts', out: 'coinbase-sdk.js' },
  { in: 'src/client/walletconnect-sdk.ts', out: 'walletconnect-sdk.js' },
  { in: 'src/client/gsap-vendor.ts', out: 'gsap.js' },
];

await Promise.all(
  entries.map(async (entry) => {
    const outFile = path.join(PUBLIC_VENDOR, entry.out);
    await build({
      ...sharedBuildOpts,
      entryPoints: [path.join(ROOT, entry.in)],
      outfile: outFile,
    });
    const sizeKb = (fs.statSync(outFile).size / 1024).toFixed(1);
    console.log(`  public/vendor/${entry.out}  ${sizeKb}kb`);
  })
);
