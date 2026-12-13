#!/usr/bin/env node
import { main } from '../src/cli.js';

const [major] = process.versions.node.split('.').map(Number);
if (major < 20) {
  process.stderr.write(`aiboom-studio requires Node.js 20 or newer (found ${process.versions.node}).\n`);
  process.exit(1);
}

main().then(
  (code) => {
    if (typeof code === 'number') process.exitCode = code;
  },
  (err) => {
    const code = /^[A-Z][A-Z0-9_]{1,30}$/.test(err?.code || '') ? ' (' + err.code + ')' : '';
    process.stderr.write('aiboom-studio: could not start the local studio' + code + '. Check the data directory and port.\n');
    process.exitCode = 1;
  },
);
