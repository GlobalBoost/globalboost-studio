import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addPost, cleanRoom, createRoom, inviteLink, join, joinByCode, leave, makeInviteCode, normalizeCode, parseJoinCode, sanitizeImportedRooms, starterRooms, withStarterRooms } from '../src/core/rooms.js';

const fixed = { random: () => 0.42, now: () => 1_765_000_000_000 };

test('createRoom builds a public room with the creator as its member', () => {
  const room = createRoom({ name: '  Weekend builders  ', topic: 'Local agents' }, fixed);
  assert.equal(room.name, 'Weekend builders');
  assert.equal(room.kind, 'public');
  assert.equal(room.inviteCode, '');
  assert.deepEqual(room.members, ['You']);
  assert.equal(room.joined, true);
  assert.equal(room.createdHere, true);
  assert.deepEqual(room.posts, []);
});

test('createRoom gives a private room an invite code and refuses an empty name', () => {
  const room = createRoom({ name: 'Family', kind: 'private' }, fixed);
  assert.match(room.inviteCode, /^[A-HJ-NP-Z2-9]{8}$/);
  assert.throws(() => createRoom({ name: '   ' }), /needs a name/);
  assert.equal(createRoom({ name: 'x', kind: 'secret' }).kind, 'public', 'an unknown kind falls back to public');
});

test('invite codes avoid letters that are easy to misread, and normalizeCode repairs them', () => {
  for (let i = 0; i < 200; i++) assert.doesNotMatch(makeInviteCode(), /[OI01]/);
  assert.equal(normalizeCode(' k7mq-2xj4 '), 'K7MQ2XJ4');
  assert.equal(normalizeCode('o1io'), '0110');
});

test('inviteLink and parseJoinCode round-trip', () => {
  const room = createRoom({ name: 'Private', kind: 'private' }, fixed);
  const link = inviteLink(room, 'https://studio.globalboost.ai/');
  assert.equal(link, `https://studio.globalboost.ai/#/rooms?join=${room.inviteCode}`);
  assert.equal(parseJoinCode(new URL(link).hash), room.inviteCode);
  assert.equal(parseJoinCode('#/rooms'), '');
  assert.equal(parseJoinCode('#/chat?join=ABCDEFGH'), '', 'only the rooms address carries a join code');
  assert.equal(inviteLink(createRoom({ name: 'Open' })), '', 'public rooms have no invite link');
});

test('joinByCode joins the matching private room and leaves the rest alone', () => {
  const mine = createRoom({ name: 'Mine', kind: 'private' }, fixed);
  const theirs = { ...createRoom({ name: 'Theirs', kind: 'private' }, { random: () => 0.9, now: fixed.now }), joined: false, members: ['Sam'] };
  const { rooms, room } = joinByCode([mine, theirs], theirs.inviteCode.toLowerCase());
  assert.equal(room.name, 'Theirs');
  assert.equal(room.joined, true);
  assert.deepEqual(room.members, ['Sam', 'You']);
  assert.equal(rooms[0], mine);
  assert.equal(joinByCode([mine], 'NOPE').room, null);
  assert.equal(joinByCode([mine], 'ZZZZZZZZ').room, null);
});

test('join, leave and addPost', () => {
  const [help] = starterRooms(fixed.now);
  assert.equal(help.joined, false);
  const joined = join(help);
  assert.deepEqual(joined.members, ['You']);
  assert.equal(join(joined), joined, 'joining twice changes nothing');
  const left = leave(joined);
  assert.equal(left.joined, false);
  assert.deepEqual(left.members, []);
  const posted = addPost(joined, '  Hello room  ', fixed.now);
  assert.equal(posted.posts.length, 1);
  assert.equal(posted.posts[0].text, 'Hello room');
  assert.equal(posted.posts[0].by, 'You');
  assert.equal(addPost(joined, '   '), joined, 'blank posts are ignored');
});

test('cleanRoom and sanitizeImportedRooms drop junk and keep the starter rooms present', () => {
  assert.equal(cleanRoom(null), null);
  assert.equal(cleanRoom({ name: 'no id' }), null);
  const cleaned = cleanRoom({ id: 'r1', name: '  Ok ', kind: 'private', inviteCode: 'abcdefgh', members: ['You', 7], posts: [{ text: 'hi' }, 'junk'], joined: 1 });
  assert.equal(cleaned.inviteCode, 'ABCDEFGH');
  assert.deepEqual(cleaned.members, ['You']);
  assert.equal(cleaned.posts.length, 1);
  assert.equal(cleaned.joined, true);
  const imported = sanitizeImportedRooms([cleaned, 'junk', { id: 'starter-help', name: 'Help desk', kind: 'public', joined: true }], fixed.now);
  assert.equal(imported.filter((r) => r.id === 'starter-help').length, 1, 'a starter room already in the backup is not duplicated');
  assert.equal(imported.find((r) => r.id === 'starter-help').joined, true, 'and keeps its membership');
  assert.equal(imported.length, 1 + starterRooms().length);
  assert.equal(withStarterRooms([]).length, starterRooms().length);
});
