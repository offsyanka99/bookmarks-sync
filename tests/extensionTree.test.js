const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

describe('extension folder identity', () => {
  let folderCodec;
  let treeApply;
  let sync;

  before(async () => {
    const root = path.join(__dirname, '..', 'bookmarks-extension', 'chrome', 'lib');
    folderCodec = await import(pathToFileURL(path.join(root, 'folderCodec.js')).href);
    treeApply = await import(pathToFileURL(path.join(root, 'treeApply.js')).href);
    sync = await import(pathToFileURL(path.join(root, 'sync.js')).href);
  });

  it('keeps a slash inside a folder title as one segment', () => {
    const encoded = folderCodec.encodePath(['A/B', 'C']);
    assert.equal(encoded.includes('A/B'), false);
    assert.deepEqual(folderCodec.decodePath(encoded), ['A/B', 'C']);
    assert.equal(folderCodec.decodePath('Work/Notes').join('/'), 'Work/Notes');
  });

  it('reuses the old server id when the same URL is re-added', () => {
    const local = [
      {
        localId: 'local-new',
        parentLocalId: null,
        kind: 'url',
        title: 'a',
        url: 'https://a.com/',
        folder: 'other:',
        position: 0,
        tags: [],
        dateAdded: Date.parse('2026-02-01T00:00:00.000Z'),
      },
    ];
    const snapshot = {
      X: {
        sig: 'old',
        updatedAt: '2026-01-01T00:00:00.000Z',
        folder: 'other:',
        url: 'https://a.com/',
      },
    };
    const { payload, idMap } = treeApply.toServerPayload(
      local,
      { localToServer: {}, serverToLocal: {} },
      { snapshot, emitTombstones: true }
    );
    assert.equal(payload.some((row) => row.deletedAt && row.id === 'X'), false);
    assert.equal(payload[0].id, 'X');
    assert.equal(idMap.localToServer['local-new'], 'X');
  });

  it('does not map two local nodes onto one server id', () => {
    const merged = sync.applyServerMerges(
      {
        localToServer: { a: 'X', b: 'Y' },
        serverToLocal: { X: 'a', Y: 'b' },
      },
      [{ clientId: 'Y', serverId: 'X' }]
    );
    const owners = Object.values(merged.localToServer);
    assert.equal(owners.filter((id) => id === 'X').length, 1);
    assert.deepEqual(merged.duplicateLocalIds, ['b']);
    assert.equal(merged.localToServer.a, 'X');
    assert.equal(merged.localToServer.b, undefined);
  });

  it('clamps a bookmark index to the live child count', () => {
    assert.equal(treeApply.clampBookmarkIndex(5, 1), 1);
    assert.equal(treeApply.clampBookmarkIndex(0, 0), 0);
    assert.equal(treeApply.clampBookmarkIndex(2, 4), 2);
    assert.equal(treeApply.clampBookmarkIndex(-3, 4), 0);
    assert.equal(treeApply.clampBookmarkIndex(Number.NaN, 3), 0);
  });

  it('downloads a mixed tree without Index out of bounds', async () => {
    const fake = installFakeBookmarks();
    await assert.rejects(
      () => fake.bookmarks.create({ parentId: '2', title: 'Too soon', index: 1 }),
      /Index out of bounds/
    );

    const server = [
      link('tb-link', 'Toolbar link', 'https://toolbar.example/', 'toolbar:', 0, null),
      folder('tb-folder', 'Toolbar folder', 'toolbar:', 1, null),
      folder('work', 'Work', 'other:', 0, null),
      link('link', 'Link', 'https://link.example/', 'other:', 2, null),
      link('child', 'Child', 'https://child.example/', 'other:Work', 0, 'work'),
      folder('personal', 'Personal', 'other:', 5, null),
    ];

    const first = await treeApply.applyServerBookmarks(
      server,
      { localToServer: {}, serverToLocal: {} },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['Toolbar link', 'Toolbar folder']);
    assert.deepEqual(fake.titles('2'), ['Work', 'Link', 'Personal']);
    const workId = first.idMap.serverToLocal.work;
    assert.deepEqual(fake.titles(workId), ['Child']);
    assert.equal(first.created, 6);

    const second = await treeApply.applyServerBookmarks(server, first.idMap, {
      syncRoot: 'other',
      removeLocalMissing: false,
      matchByUrl: true,
    });
    assert.equal(second.created, 0);
    assert.equal(second.updated, 0);
    assert.deepEqual(fake.titles('2'), ['Work', 'Link', 'Personal']);
    assert.deepEqual(fake.titles(workId), ['Child']);
  });

  it('reorders an existing folder to server positions', async () => {
    const fake = installFakeBookmarks();
    const personalNode = await fake.bookmarks.create({ parentId: '2', title: 'Personal' });
    const linkNode = await fake.bookmarks.create({
      parentId: '2',
      title: 'Link',
      url: 'https://link.example/',
    });
    const workNode = await fake.bookmarks.create({ parentId: '2', title: 'Work' });
    assert.deepEqual(fake.titles('2'), ['Personal', 'Link', 'Work']);

    await treeApply.applyServerBookmarks(
      [
        link('link', 'Link', 'https://link.example/', 'other:', 0, null),
        folder('work', 'Work', 'other:', 1, null),
        folder('personal', 'Personal', 'other:', 2, null),
      ],
      {
        localToServer: {
          [linkNode.id]: 'link',
          [workNode.id]: 'work',
          [personalNode.id]: 'personal',
        },
        serverToLocal: {
          link: linkNode.id,
          work: workNode.id,
          personal: personalNode.id,
        },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('2'), ['Link', 'Work', 'Personal']);
  });

  it('keeps a new toolbar bookmark at its saved index when only that bookmark is returned', async () => {
    const fake = installFakeBookmarks();
    const a = await fake.bookmarks.create({ parentId: '1', title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: '1', title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: '1', title: 'C', url: 'https://c.example/' });
    const d = await fake.bookmarks.create({ parentId: '1', title: 'D', url: 'https://d.example/' });

    await treeApply.applyServerBookmarks(
      [link('d', 'D', 'https://d.example/', 'toolbar:', 3, null)],
      {
        localToServer: { [a.id]: 'a', [b.id]: 'b', [c.id]: 'c', [d.id]: 'd' },
        serverToLocal: { a: a.id, b: b.id, c: c.id, d: d.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: true }
    );

    assert.deepEqual(fake.titles('1'), ['A', 'B', 'C', 'D']);
  });

  it('keeps a bookmark inserted in a toolbar folder at that index', async () => {
    const fake = installFakeBookmarks();
    const work = await fake.bookmarks.create({ parentId: '1', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const added = await fake.bookmarks.create({
      parentId: work.id,
      title: 'New',
      url: 'https://new.example/',
    });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });

    await treeApply.applyServerBookmarks(
      [link('new', 'New', 'https://new.example/', 'toolbar:Work', 1, 'work')],
      {
        localToServer: {
          [work.id]: 'work',
          [a.id]: 'a',
          [added.id]: 'new',
          [b.id]: 'b',
        },
        serverToLocal: { work: work.id, a: a.id, new: added.id, b: b.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['Work']);
    assert.deepEqual(fake.titles(work.id), ['A', 'New', 'B']);
  });

  it('moves a returned bookmark to its stored index among siblings the server omitted', async () => {
    const fake = installFakeBookmarks();
    const a = await fake.bookmarks.create({ parentId: '1', title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: '1', title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: '1', title: 'C', url: 'https://c.example/' });
    const d = await fake.bookmarks.create({ parentId: '1', title: 'D', url: 'https://d.example/' });

    await treeApply.applyServerBookmarks(
      [link('d', 'D', 'https://d.example/', 'toolbar:', 0, null)],
      {
        localToServer: { [a.id]: 'a', [b.id]: 'b', [c.id]: 'c', [d.id]: 'd' },
        serverToLocal: { a: a.id, b: b.id, c: c.id, d: d.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['D', 'A', 'B', 'C']);
  });

  it('keeps a new bookmark at the end of a folder when only that bookmark is returned', async () => {
    const fake = installFakeBookmarks();
    const stay = await fake.bookmarks.create({ parentId: '1', title: 'Stay', url: 'https://stay.example/' });
    const work = await fake.bookmarks.create({ parentId: '1', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });
    const added = await fake.bookmarks.create({
      parentId: work.id,
      title: 'New',
      url: 'https://new.example/',
    });

    await treeApply.applyServerBookmarks(
      [link('new', 'New', 'https://new.example/', 'toolbar:Work', 2, 'work')],
      {
        localToServer: {
          [stay.id]: 'stay',
          [work.id]: 'work',
          [a.id]: 'a',
          [b.id]: 'b',
          [added.id]: 'new',
        },
        serverToLocal: {
          stay: stay.id,
          work: work.id,
          a: a.id,
          b: b.id,
          new: added.id,
        },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['Stay', 'Work']);
    assert.deepEqual(fake.titles(work.id), ['A', 'B', 'New']);
  });

  it('keeps a bookmark inserted in the middle when the shifted siblings are returned too', async () => {
    const fake = installFakeBookmarks();
    const work = await fake.bookmarks.create({ parentId: '2', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const added = await fake.bookmarks.create({
      parentId: work.id,
      title: 'New',
      url: 'https://new.example/',
    });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: work.id, title: 'C', url: 'https://c.example/' });

    await treeApply.applyServerBookmarks(
      [
        link('new', 'New', 'https://new.example/', 'other:Work', 1, 'work'),
        link('b', 'B', 'https://b.example/', 'other:Work', 2, 'work'),
        link('c', 'C', 'https://c.example/', 'other:Work', 3, 'work'),
      ],
      {
        localToServer: {
          [work.id]: 'work',
          [a.id]: 'a',
          [added.id]: 'new',
          [b.id]: 'b',
          [c.id]: 'c',
        },
        serverToLocal: { work: work.id, a: a.id, new: added.id, b: b.id, c: c.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles(work.id), ['A', 'New', 'B', 'C']);
  });

  it('does not pull a swapped pair to the front of the folder', async () => {
    const fake = installFakeBookmarks();
    const stay = await fake.bookmarks.create({ parentId: '1', title: 'Stay', url: 'https://stay.example/' });
    const work = await fake.bookmarks.create({ parentId: '1', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });
    const d = await fake.bookmarks.create({ parentId: work.id, title: 'D', url: 'https://d.example/' });
    const c = await fake.bookmarks.create({ parentId: work.id, title: 'C', url: 'https://c.example/' });
    assert.deepEqual(fake.titles(work.id), ['A', 'B', 'D', 'C']);

    await treeApply.applyServerBookmarks(
      [
        link('d', 'D', 'https://d.example/', 'toolbar:Work', 2, 'work'),
        link('c', 'C', 'https://c.example/', 'toolbar:Work', 3, 'work'),
      ],
      {
        localToServer: {
          [stay.id]: 'stay',
          [work.id]: 'work',
          [a.id]: 'a',
          [b.id]: 'b',
          [c.id]: 'c',
          [d.id]: 'd',
        },
        serverToLocal: {
          stay: stay.id,
          work: work.id,
          a: a.id,
          b: b.id,
          c: c.id,
          d: d.id,
        },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['Stay', 'Work']);
    assert.deepEqual(fake.titles(work.id), ['A', 'B', 'D', 'C']);
  });

  it('applies a new order inside a folder when only the moved bookmarks are returned', async () => {
    const fake = installFakeBookmarks();
    const work = await fake.bookmarks.create({ parentId: '2', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: work.id, title: 'C', url: 'https://c.example/' });
    const d = await fake.bookmarks.create({ parentId: work.id, title: 'D', url: 'https://d.example/' });
    assert.deepEqual(fake.titles(work.id), ['A', 'B', 'C', 'D']);

    await treeApply.applyServerBookmarks(
      [
        link('d', 'D', 'https://d.example/', 'other:Work', 1, 'work'),
        link('b', 'B', 'https://b.example/', 'other:Work', 2, 'work'),
        link('c', 'C', 'https://c.example/', 'other:Work', 3, 'work'),
      ],
      {
        localToServer: {
          [work.id]: 'work',
          [a.id]: 'a',
          [b.id]: 'b',
          [c.id]: 'c',
          [d.id]: 'd',
        },
        serverToLocal: { work: work.id, a: a.id, b: b.id, c: c.id, d: d.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('2'), ['Work']);
    assert.deepEqual(fake.titles(work.id), ['A', 'D', 'B', 'C']);
  });

  it('moves an existing folder child to the front when the whole folder is returned', async () => {
    const fake = installFakeBookmarks();
    const work = await fake.bookmarks.create({ parentId: '1', title: 'Work' });
    const a = await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: work.id, title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: work.id, title: 'C', url: 'https://c.example/' });

    await treeApply.applyServerBookmarks(
      [
        link('c', 'C', 'https://c.example/', 'toolbar:Work', 0, 'work'),
        link('a', 'A', 'https://a.example/', 'toolbar:Work', 1, 'work'),
        link('b', 'B', 'https://b.example/', 'toolbar:Work', 2, 'work'),
      ],
      {
        localToServer: { [work.id]: 'work', [a.id]: 'a', [b.id]: 'b', [c.id]: 'c' },
        serverToLocal: { work: work.id, a: a.id, b: b.id, c: c.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['Work']);
    assert.deepEqual(fake.titles(work.id), ['C', 'A', 'B']);
  });

  it('does not count a separator when placing a returned bookmark', async () => {
    const fake = installFakeBookmarks();
    const a = await fake.bookmarks.create({ parentId: '1', title: 'A', url: 'https://a.example/' });
    await fake.bookmarks.create({ parentId: '1', title: '-', type: 'separator' });
    const b = await fake.bookmarks.create({ parentId: '1', title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: '1', title: 'C', url: 'https://c.example/' });

    await treeApply.applyServerBookmarks(
      [
        link('d', 'D', 'https://d.example/', 'toolbar:', 2, null),
        link('c', 'C', 'https://c.example/', 'toolbar:', 3, null),
      ],
      {
        localToServer: { [a.id]: 'a', [b.id]: 'b', [c.id]: 'c' },
        serverToLocal: { a: a.id, b: b.id, c: c.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['A', '-', 'B', 'D', 'C']);
  });

  it('keeps a separator in place when the full sibling list is returned', async () => {
    const fake = installFakeBookmarks();
    const a = await fake.bookmarks.create({ parentId: '1', title: 'A', url: 'https://a.example/' });
    await fake.bookmarks.create({ parentId: '1', title: '-', type: 'separator' });
    const b = await fake.bookmarks.create({ parentId: '1', title: 'B', url: 'https://b.example/' });
    const c = await fake.bookmarks.create({ parentId: '1', title: 'C', url: 'https://c.example/' });

    await treeApply.applyServerBookmarks(
      [
        link('a', 'A', 'https://a.example/', 'toolbar:', 0, null),
        link('b', 'B', 'https://b.example/', 'toolbar:', 1, null),
        link('c', 'C', 'https://c.example/', 'toolbar:', 2, null),
      ],
      {
        localToServer: { [a.id]: 'a', [b.id]: 'b', [c.id]: 'c' },
        serverToLocal: { a: a.id, b: b.id, c: c.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('1'), ['A', '-', 'B', 'C']);
  });

  it('does not count the menu mirror folder when placing a returned bookmark', async () => {
    const fake = installFakeBookmarks();
    await fake.bookmarks.create({ parentId: '2', title: 'Bookmarks Menu' });
    const a = await fake.bookmarks.create({ parentId: '2', title: 'A', url: 'https://a.example/' });
    const b = await fake.bookmarks.create({ parentId: '2', title: 'B', url: 'https://b.example/' });

    await treeApply.applyServerBookmarks(
      [
        link('d', 'D', 'https://d.example/', 'other:', 1, null),
        link('b', 'B', 'https://b.example/', 'other:', 2, null),
      ],
      {
        localToServer: { [a.id]: 'a', [b.id]: 'b' },
        serverToLocal: { a: a.id, b: b.id },
      },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );

    assert.deepEqual(fake.titles('2'), ['Bookmarks Menu', 'A', 'D', 'B']);
  });

  it('does not tombstone a second server row mapped onto a live folder', () => {
    const local = [
      { localId: '10', parentLocalId: null, kind: 'folder', title: 'Work', folder: 'toolbar:', position: 0, tags: ['__dir__'] },
    ];
    const snapshot = {
      mine: { sig: 'x', updatedAt: '2026-01-01T00:00:00.000Z', folder: 'toolbar:', url: '' },
      twin: { sig: 'y', updatedAt: '2026-01-01T00:00:00.000Z', folder: 'toolbar:', url: '' },
    };
    const { payload } = treeApply.toServerPayload(
      local,
      { localToServer: { 10: 'mine' }, serverToLocal: { mine: '10', twin: '10' } },
      { snapshot, emitTombstones: true }
    );
    assert.equal(payload.some((row) => row._tombstone), false);
  });

  it('keeps a live folder when a tombstone names a second server row for it', async () => {
    const fake = installFakeBookmarks();
    const work = await fake.bookmarks.create({ parentId: '1', title: 'Work' });
    await fake.bookmarks.create({ parentId: work.id, title: 'A', url: 'https://a.example/' });

    const result = await treeApply.removeLocalByServerIds(['twin'], {
      localToServer: { [work.id]: 'mine' },
      serverToLocal: { mine: work.id, twin: work.id },
    });

    assert.equal(result.removed, 0);
    assert.deepEqual(fake.titles('1'), ['Work']);
    assert.equal(result.idMap.serverToLocal.twin, undefined);
    assert.equal(result.idMap.serverToLocal.mine, work.id);
  });

  it('gives same-titled sibling folders distinct paths', () => {
    const items = [
      { localId: 'w1', parentLocalId: null, kind: 'folder', title: 'Work', folder: 'other:', tags: ['__dir__'] },
      { localId: 'a', parentLocalId: 'w1', kind: 'url', title: 'A', url: 'https://a.example/', folder: 'other:Work' },
      { localId: 'w2', parentLocalId: null, kind: 'folder', title: 'Work', folder: 'other:', tags: ['__dir__'] },
      { localId: 'b', parentLocalId: 'w2', kind: 'url', title: 'B', url: 'https://b.example/', folder: 'other:Work' },
      { localId: 'p', parentLocalId: null, kind: 'folder', title: 'Personal', folder: 'other:', tags: ['__dir__'] },
      { localId: 'c', parentLocalId: 'p', kind: 'url', title: 'C', url: 'https://c.example/', folder: 'other:Personal' },
    ];
    const out = folderCodec.disambiguateFolderPaths(items, { w1: 'srv-w1', w2: 'srv-w2' });
    const byId = Object.fromEntries(out.map((item) => [item.localId, item.folder]));
    assert.notEqual(byId.a, byId.b);
    assert.ok(byId.a.includes('srv-w1'));
    assert.ok(byId.b.includes('srv-w2'));
    assert.equal(byId.c, 'other:Personal');
    assert.equal(byId.p, 'other:');
  });

  it('echoes snapshot notes and omits them when the snapshot has none', () => {
    const local = [
      {
        localId: 'l',
        parentLocalId: null,
        kind: 'url',
        title: 'A',
        url: 'https://a.example/',
        folder: 'other:',
        position: 0,
        tags: [],
        dateAdded: Date.parse('2026-01-01T00:00:00.000Z'),
      },
    ];
    const echoed = treeApply.toServerPayload(
      local,
      { localToServer: { l: 'S' }, serverToLocal: { S: 'l' } },
      {
        bumpAll: true,
        emitTombstones: false,
        snapshot: {
          S: {
            sig: 'x',
            updatedAt: '2026-01-01T00:00:00.000Z',
            folder: 'other:',
            url: 'https://a.example/',
            notes: 'hello',
            favicon: 'ico',
            tags: ['star'],
          },
        },
      }
    );
    assert.equal(echoed.payload[0].notes, 'hello');
    assert.equal(echoed.payload[0].favicon, 'ico');
    assert.deepEqual(echoed.payload[0].tags, ['star']);

    const omitted = treeApply.toServerPayload(
      local,
      { localToServer: { l: 'S' }, serverToLocal: { S: 'l' } },
      {
        bumpAll: true,
        emitTombstones: false,
        snapshot: {
          S: {
            sig: 'x',
            updatedAt: '2026-01-01T00:00:00.000Z',
            folder: 'other:',
            url: 'https://a.example/',
          },
        },
      }
    );
    assert.equal(Object.prototype.hasOwnProperty.call(omitted.payload[0], 'notes'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(omitted.payload[0], 'tags'), false);
  });

  it('keeps merges from every sync chunk and bookmarks from the last', () => {
    const combined = sync.combineSyncResponses([
      {
        created: 1,
        merged: 1,
        merges: [{ clientId: 'Y', serverId: 'X' }],
        conflicts: [{ id: 'A', reason: 'server_newer' }],
        bookmarks: [{ id: 'old' }],
        tombstones: [{ id: 'gone' }],
        syncCursor: 4,
      },
      {
        created: 2,
        merged: 0,
        merges: [],
        conflicts: [],
        bookmarks: [{ id: 'X' }, { id: 'Z' }],
        tombstones: [],
        syncCursor: 9,
        serverTime: '2026-06-01T00:00:00.000Z',
        count: 2,
      },
    ]);
    assert.equal(combined.created, 3);
    assert.equal(combined.merged, 1);
    assert.equal(combined.merges[0].serverId, 'X');
    assert.equal(combined.conflicts[0].id, 'A');
    assert.deepEqual(combined.bookmarks.map((row) => row.id), ['X', 'Z']);
    assert.equal(combined.syncCursor, 9);
  });

  it('uses merge for automatic runs and the saved strategy for Sync now', () => {
    assert.equal(sync.strategyForSync('download', { reason: 'startup' }), 'merge');
    assert.equal(sync.strategyForSync('upload', { reason: 'schedule' }), 'merge');
    assert.equal(sync.strategyForSync('upload', { reason: 'change' }), 'merge');
    assert.equal(sync.strategyForSync('download', { reason: 'manual' }), 'download');
    assert.equal(sync.strategyForSync('merge', { reason: 'manual', strategy: 'upload' }), 'upload');
  });

  it('requests only the API origin, not every site', async () => {
    const api = await import(
      pathToFileURL(path.join(__dirname, '..', 'bookmarks-extension', 'chrome', 'lib', 'api.js')).href
    );
    const remote = api.hostPermissionPatterns('http://10.1.2.3:31059');
    assert.deepEqual(remote, ['http://10.1.2.3:31059/*']);
    const loopback = api.hostPermissionPatterns('http://localhost:31059');
    assert.equal(loopback.includes('http://*/*'), false);
    assert.equal(loopback.includes('https://*/*'), false);
    assert.ok(loopback.includes('http://127.0.0.1:31059/*'));
    assert.ok(loopback.includes('http://localhost:31059/*'));
  });

  it('skips a bookmark the browser refuses and still applies the rest', async () => {
    const fake = installFakeBookmarks();
    const result = await treeApply.applyServerBookmarks(
      [
        link('good', 'Good', 'https://good.example/', 'other:', 0, null),
        link('bad', 'Bad', 'bad:nope', 'other:', 1, null),
      ],
      { localToServer: {}, serverToLocal: {} },
      { syncRoot: 'other', removeLocalMissing: false, matchByUrl: false }
    );
    assert.deepEqual(fake.titles('2'), ['Good']);
    assert.equal(result.created, 1);
    assert.ok(result.skipped >= 1);
  });

  it('splits a payload that would exceed the body limit', () => {
    const fat = 'x'.repeat(40000);
    const items = [
      { id: 'a', title: fat },
      { id: 'b', title: fat },
      { id: 'c', title: fat },
    ];
    const chunks = sync.chunkSyncItems(items, 100000);
    assert.ok(chunks.length >= 2);
    assert.equal(chunks.flat().length, 3);
  });
});

function folder(id, title, folderPath, position, parentId) {
  return {
    id,
    title,
    url: '',
    folder: folderPath,
    tags: ['__dir__'],
    position,
    parentId,
    deletedAt: null,
  };
}

function link(id, title, url, folderPath, position, parentId) {
  return {
    id,
    title,
    url,
    folder: folderPath,
    tags: [],
    position,
    parentId,
    deletedAt: null,
  };
}

/**
 * Chromium bookmarks.create/move throw "Index out of bounds." when
 * index > child count. index === child count appends. Same-parent moves
 * toward a higher index are adjusted as if the node was removed first.
 */
function installFakeBookmarks() {
  let nextId = 10;
  /** @type {Map<string, { id: string, parentId?: string, title: string, url?: string, children?: object[] }>} */
  const nodes = new Map();

  function add(node) {
    nodes.set(node.id, node);
    return node;
  }

  const root = add({ id: '0', title: '', children: [] });
  const toolbar = add({ id: '1', parentId: '0', title: 'Bookmarks bar', children: [] });
  const other = add({ id: '2', parentId: '0', title: 'Other bookmarks', children: [] });
  const mobile = add({ id: '3', parentId: '0', title: 'Mobile bookmarks', children: [] });
  root.children.push(toolbar, other, mobile);

  function must(id) {
    const node = nodes.get(String(id));
    if (!node) throw new Error("Can't find bookmark for id.");
    return node;
  }

  function view(node) {
    const out = {
      id: node.id,
      parentId: node.parentId,
      title: node.title || '',
    };
    if (node.url) out.url = node.url;
    if (node.type) out.type = node.type;
    return out;
  }

  function nest(node) {
    const out = view(node);
    if (!node.url && node.children) out.children = node.children.map(nest);
    return out;
  }

  const bookmarks = {
    async getTree() {
      return [nest(root)];
    },
    async get(id) {
      return [view(must(id))];
    },
    async getChildren(parentId) {
      const parent = must(parentId);
      if (parent.url || !parent.children) {
        throw new Error("Parameter 'parentId' does not specify a folder.");
      }
      return parent.children.map(view);
    },
    async create(details) {
      const parent = must(details.parentId);
      if (parent.url || !parent.children) {
        throw new Error("Parameter 'parentId' does not specify a folder.");
      }
      const index = details.index == null ? parent.children.length : details.index;
      if (index < 0 || index > parent.children.length) {
        throw new Error('Index out of bounds.');
      }
      if (details.url && String(details.url).startsWith('bad:')) {
        throw new Error('Invalid URL.');
      }
      const node = add({
        id: String(nextId),
        parentId: parent.id,
        title: details.title || '',
        children: details.url ? undefined : [],
        url: details.url || undefined,
      });
      nextId += 1;
      if (details.type === 'separator') {
        node.type = 'separator';
        delete node.children;
      }
      if (node.url) delete node.children;
      parent.children.splice(index, 0, node);
      return view(node);
    },
    async move(id, destination) {
      const node = must(id);
      const oldParent = must(node.parentId);
      const oldIndex = oldParent.children.findIndex((child) => child.id === node.id);
      const dest = must(destination.parentId);
      if (dest.url || !dest.children) {
        throw new Error("Parameter 'parentId' does not specify a folder.");
      }
      let index = destination.index == null ? dest.children.length : destination.index;
      if (index < 0 || index > dest.children.length) {
        throw new Error('Index out of bounds.');
      }
      oldParent.children.splice(oldIndex, 1);
      if (oldParent === dest && index > oldIndex) index -= 1;
      dest.children.splice(index, 0, node);
      node.parentId = dest.id;
      return view(node);
    },
    async update(id, changes) {
      const node = must(id);
      if (changes.title != null) node.title = changes.title;
      if (changes.url != null) node.url = changes.url;
      return view(node);
    },
    async remove(id) {
      const node = must(id);
      const parent = must(node.parentId);
      parent.children = parent.children.filter((child) => child.id !== node.id);
      nodes.delete(node.id);
    },
    async removeTree(id) {
      const node = must(id);
      const stack = [node];
      while (stack.length) {
        const current = stack.pop();
        for (const child of current.children || []) stack.push(child);
        nodes.delete(current.id);
      }
      const parent = nodes.get(node.parentId);
      if (parent?.children) {
        parent.children = parent.children.filter((child) => child.id !== node.id);
      }
    },
  };

  globalThis.chrome = { bookmarks };
  return {
    bookmarks,
    titles(parentId) {
      return (nodes.get(String(parentId))?.children || []).map((child) => child.title);
    },
  };
}
