#!/usr/bin/env node
// Chat with the coach in the terminal: npm run chat
import readline from 'node:readline/promises';
import { Store } from './store.js';
import { handle, HELP } from './session.js';

if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Set ANTHROPIC_API_KEY first.');
  process.exit(1);
}

const store = new Store();
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
console.log(`${HELP}\n\nType "exit" to quit.\n`);
for (;;) {
  const line = await rl.question('you> ');
  if (line.trim().toLowerCase() === 'exit') break;
  if (!line.trim()) continue;
  try {
    console.log(`\ncoach> ${await handle(store, 'terminal', line)}\n`);
  } catch (err) {
    console.error(`Error: ${err.message}\n`);
  }
}
rl.close();
