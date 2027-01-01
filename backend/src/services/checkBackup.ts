import Database from 'better-sqlite3';

/** Throws unless the file is a whole Nexora database. Leaves it as a single file. */
export function checkBackup(file: string): void {
  const db = new Database(file, { fileMustExist: true });
  try {
    if (db.pragma('quick_check', { simple: true }) !== 'ok') throw new Error('it is damaged');
    for (const table of ['users', 'settings', 'integrations', 'metrics']) {
      if (!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)) throw new Error('it is not from Nexora Lab');
    }
    db.pragma('journal_mode = DELETE');
  } finally {
    db.close();
  }
}
