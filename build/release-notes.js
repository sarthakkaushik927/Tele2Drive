'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const file = path.join(__dirname, '..', 'RELEASE_NOTES.md');

function readReleaseNotes() {
  const bytes = fs.readFileSync(file);
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim();
  assert.ok(text && bytes.length <= 8192, 'RELEASE_NOTES.md must contain release notes of up to 8 KiB');
  return bytes;
}

if (require.main === module) readReleaseNotes();
module.exports = { readReleaseNotes };
