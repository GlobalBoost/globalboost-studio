// Boostr rooms: places where people work together. Public rooms are open to anyone,
// private rooms are for the people who hold the invite code.
//
// This is the preview. Rooms, membership and posts live in this browser's storage on this
// device, like everything else in the studio. Live sharing between people needs the
// Boostr relay (a signaling layer) that is still to come; nothing here contacts a server.
// Model inference is never part of a room: every member keeps running their own model on
// their own machine unless they choose otherwise.

export const ROOM_KINDS = ['public', 'private'];

/** Letters and digits that are hard to misread when a code is passed on by hand. */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const CODE_LENGTH = 8;

/** A short invite code, for example "K7MQ2XJ4". */
export function makeInviteCode(random = Math.random) {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i++) code += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
  return code;
}

/** A unique id for a room on this device. */
export function makeRoomId(random = Math.random, now = Date.now) {
  return `room-${now().toString(36)}-${Math.floor(random() * 1e8).toString(36)}`;
}

/**
 * Build a new room. The person creating it is its first member.
 * @param {{name: string, kind?: 'public'|'private', topic?: string}} input
 * @param {{random?: () => number, now?: () => number}} [deps]
 */
export function createRoom(input, { random = Math.random, now = Date.now } = {}) {
  const name = String(input?.name ?? '').trim().slice(0, 80);
  if (!name) throw new Error('A room needs a name.');
  const kind = ROOM_KINDS.includes(input?.kind) ? input.kind : 'public';
  return {
    id: makeRoomId(random, now),
    name,
    kind,
    topic: String(input?.topic ?? '').trim().slice(0, 240),
    inviteCode: kind === 'private' ? makeInviteCode(random) : '',
    createdAt: new Date(now()).toISOString(),
    createdHere: true,
    joined: true,
    members: ['You'],
    posts: [],
  };
}

/** Rooms that come with the studio, so the public list is not empty on day one. */
export function starterRooms(now = Date.now) {
  const at = new Date(now()).toISOString();
  const room = (id, name, topic) => ({ id, name, kind: 'public', topic, inviteCode: '', createdAt: at, createdHere: false, joined: false, members: [], posts: [], starter: true });
  return [
    room('starter-help', 'Help desk', 'Getting a local model running. Ollama, LM Studio, llama.cpp, memory and speed questions.'),
    room('starter-prompts', 'Prompt swap', 'Instructions and prompts that work well with small local models.'),
    room('starter-compare', 'Model comparisons', 'What people found in blind tests. Which model for which job.'),
  ];
}

/** Normalize a room read from storage or a backup. Returns null if it is not usable. */
export function cleanRoom(value) {
  if (!value || typeof value !== 'object' || typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  const kind = ROOM_KINDS.includes(value.kind) ? value.kind : 'public';
  return {
    id: value.id.slice(0, 80),
    name: value.name.trim().slice(0, 80) || 'Untitled room',
    kind,
    topic: typeof value.topic === 'string' ? value.topic.slice(0, 240) : '',
    inviteCode: kind === 'private' && typeof value.inviteCode === 'string' ? value.inviteCode.toUpperCase().slice(0, CODE_LENGTH) : '',
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : new Date(0).toISOString(),
    createdHere: Boolean(value.createdHere),
    joined: Boolean(value.joined),
    members: Array.isArray(value.members) ? value.members.filter((m) => typeof m === 'string').slice(0, 200) : [],
    posts: Array.isArray(value.posts) ? value.posts.filter((p) => p && typeof p.text === 'string').map((p) => ({ at: typeof p.at === 'string' ? p.at : new Date(0).toISOString(), by: typeof p.by === 'string' ? p.by : 'You', text: p.text.slice(0, 4000) })).slice(-500) : [],
    starter: Boolean(value.starter),
  };
}

/** Rooms from a backup, cleaned, with the starter rooms added if they are missing. */
export function sanitizeImportedRooms(value, now = Date.now) {
  const rooms = (Array.isArray(value) ? value : []).map(cleanRoom).filter(Boolean);
  return withStarterRooms(rooms, now);
}

/** Add any starter room that is not in the list yet. Rooms already there are left alone. */
export function withStarterRooms(rooms, now = Date.now) {
  const have = new Set(rooms.map((r) => r.id));
  return [...rooms, ...starterRooms(now).filter((r) => !have.has(r.id))];
}

/** Tidy a code someone typed or pasted: upper case, no spaces, dashes or confusable letters. */
export function normalizeCode(text) {
  return String(text ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/O/g, '0')
    .replace(/I/g, '1')
    .slice(0, CODE_LENGTH);
}

/** The link that lets someone join a private room: the studio's own address plus the code. */
export function inviteLink(room, base = '') {
  if (room.kind !== 'private' || !room.inviteCode) return '';
  return `${base}#/rooms?join=${room.inviteCode}`;
}

/** Read a join code out of the address, for example "#/rooms?join=K7MQ2XJ4". Returns '' if none. */
export function parseJoinCode(hash) {
  const match = /^#\/?rooms\?(?:.*&)?join=([^&]+)/i.exec(String(hash ?? ''));
  return match ? normalizeCode(decodeURIComponent(match[1])) : '';
}

/** Join a room by its invite code. Returns the updated list and the room, or null if no room matches. */
export function joinByCode(rooms, code) {
  const wanted = normalizeCode(code);
  if (wanted.length !== CODE_LENGTH) return { rooms, room: null };
  const index = rooms.findIndex((r) => r.kind === 'private' && r.inviteCode === wanted);
  if (index === -1) return { rooms, room: null };
  const room = join(rooms[index]);
  return { rooms: rooms.map((r, i) => (i === index ? room : r)), room };
}

/** Mark a room as joined, with "You" as a member. */
export function join(room) {
  if (room.joined) return room;
  return { ...room, joined: true, members: room.members.includes('You') ? room.members : [...room.members, 'You'] };
}

/** Leave a room. A room created here stays in the list so it can be rejoined or deleted. */
export function leave(room) {
  return { ...room, joined: false, members: room.members.filter((m) => m !== 'You') };
}

/** Add a post to a room's board. */
export function addPost(room, text, now = Date.now) {
  const clean = String(text ?? '').trim().slice(0, 4000);
  if (!clean) return room;
  return { ...room, posts: [...room.posts, { at: new Date(now()).toISOString(), by: 'You', text: clean }].slice(-500) };
}
