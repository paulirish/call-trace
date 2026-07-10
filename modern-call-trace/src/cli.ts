#!/usr/bin/env node

import fs from 'fs';
import path from 'path';
import yargs from 'yargs';
import { hideBin } from 'yargs/helpers';
import { instrumentCode } from './instrumenter.ts';

const argv = yargs(hideBin(process.argv))
  .usage('Usage: modern-call-trace <file> [--time]')
  .demandCommand(1, 1, 'Error: You must provide exactly one file to instrument.')
  .option('time', {
    alias: 't',
    type: 'boolean',
    default: false,
    describe: 'Track function execution time.',
  })
  .strict()
  .help()
  .parseSync();

const filePath = argv._[0] as string;
const absolutePath = path.resolve(filePath);

if (!fs.existsSync(absolutePath)) {
  console.error(`Error: File does not exist at ${absolutePath}`);
  process.exit(1);
}

const src = fs.readFileSync(absolutePath, 'utf8');

try {
  const instrumented = instrumentCode(src, {
    fileName: filePath,
    time: argv.time,
  });
  console.log(instrumented);
} catch (err: any) {
  console.error(`Error during instrumentation: ${err.message}`);
  process.exit(1);
}
