import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

// A frozen input is sufficient for a fully offline replay. Never overwrite a previous run.
export async function runReplay({ name, options = {}, usage = '', fetchInputs, calculate, summarize }) {
  const { values } = parseArgs({ options: {
    input: { type: 'string' },
    'save-input': { type: 'string' },
    output: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
    ...options,
  } });
  if (values.help) {
    console.log(`npm run backtest:${name} -- [--input snapshot.json | --save-input snapshot.json] [--output result.json]${usage}
With --input the calculation runs offline. Otherwise it requests public history.
Use new filenames in an existing directory. No wallets or keys are required.`);
    return;
  }
  const { input, output, 'save-input': save } = values;
  if (input !== undefined && save !== undefined) throw new Error('Choose --input or --save-input.');
  const paths = [input, save, output].filter((p) => p !== undefined).map((p) => resolve(p));
  if (new Set(paths).size !== paths.length) throw new Error('Use different files for inputs and results.');
  for (const file of [save, output]) {
    if (file !== undefined && existsSync(file)) throw new Error('File already exists: ' + file);
  }
  const data = input === undefined ? await fetchInputs(values) : JSON.parse(readFileSync(input, 'utf8'));
  const result = calculate(data, values);
  const snapshot = JSON.stringify(data, null, 2) + '\n';
  if (save !== undefined) writeFileSync(save, snapshot, { flag: 'wx' });
  if (output !== undefined) writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  console.log('Normalized input SHA-256', createHash('sha256').update(snapshot).digest('hex'));
  summarize(result);
}

export const percent = (value) => Number.isFinite(value) ? value.toFixed(2) + '%' : '—';
