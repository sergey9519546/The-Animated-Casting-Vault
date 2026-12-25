/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs');
const file = process.argv[2] || '/tmp/p2.json';
let j;
try { j = JSON.parse(fs.readFileSync(file, 'utf-8')); } catch (e) { console.log('unreadable:', e.message); process.exit(1); }
for (const [k, v] of Object.entries(j.jobs)) {
  console.log(k.padEnd(16), v.running ? 'RUNNING' : 'idle   ', (v.lastMessage || '').slice(0, 130));
}
