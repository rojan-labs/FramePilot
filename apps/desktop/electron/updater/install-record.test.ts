import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fileInstallRecordStore, installResultFor } from './install-record.js';

const record = { from: '1.0.0', to: '1.1.0', at: 5, backupApp: '/Apps/F (previous).app' };

describe('fileInstallRecordStore', () => {
  let folder: string;
  let file: string;
  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'fp-record-'));
    file = path.join(folder, 'record.json');
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('round-trips a record and forgets it', () => {
    const store = fileInstallRecordStore(file);
    expect(store.read()).toBeNull();
    store.write(record);
    expect(store.read()).toEqual(record);
    store.clear();
    store.clear();
    expect(store.read()).toBeNull();
  });

  it('reads a record that names no backup', () => {
    writeFileSync(file, '{"from":"1.0.0","to":"1.1.0","at":5}');
    expect(fileInstallRecordStore(file).read()).toEqual({ ...record, backupApp: null });
  });

  it.each(['not json', 'null', '{"from":"1.0.0"}', '{"from":"x","to":"1.1.0","at":1}'])(
    'reads a damaged file as no record: %s',
    (text) => {
      writeFileSync(file, text);
      expect(fileInstallRecordStore(file).read()).toBeNull();
    },
  );
});

describe('installResultFor', () => {
  it('judges by the version running now', () => {
    expect(installResultFor(record, '1.1.0')?.outcome).toBe('applied');
    expect(installResultFor(record, '1.0.0')?.outcome).toBe('not-applied');
  });

  it('says nothing when another version was installed by hand since', () => {
    expect(installResultFor(record, '1.2.0')).toBeNull();
  });
});
