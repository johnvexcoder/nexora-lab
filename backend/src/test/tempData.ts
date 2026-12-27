import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Import this before anything that reads the config, so a test never opens the database of a real installation. */
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexora-test-'));
process.env.DATA_DIR = dataDir;
process.on('exit', () => fs.rmSync(dataDir, { recursive: true, force: true }));
