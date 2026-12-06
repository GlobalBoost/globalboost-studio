// Boostr rooms (preview): list, create, join and open public and private rooms.
//
// Everything here is kept in this browser's storage on this device. Live sharing between
// people needs the Boostr relay, a signaling layer that comes next; until then an invite
// code only opens a room that exists on this device. Models are never involved: each member
// keeps running their own model on their own machine unless they choose otherwise.

import { addPost, createRoom, inviteLink, join, joinByCode, leave, normalizeCode, parseJoinCode, CODE_LENGTH } from '../core/rooms.js';
import { fill, h, icon } from './dom.js';
import { copyText, field } from './shared.js';

const BOOSTR_URL = 'https://boostr.live';

export function mountRooms(app, view) {
  const { store } = app;
  let openId = null;
  let showCreate = false;

  const rooms = () => store.get('rooms');
  const save = (next) => store.set('rooms', next);
  const replace = (room) => save(rooms().map((r) => (r.id === room.id ? room : r)));

  // ----- joining by code -----

  const codeInput = h('input', { type: 'text', placeholder: 'Invite code or link', autocomplete: 'off', spellcheck: false, maxlength: 200 });
  const joinNote = h('p', { class: 'field-hint' });

  function tryJoin(raw) {
    const code = normalizeCode(/#/.test(raw) ? parseJoinCode(raw.slice(raw.indexOf('#'))) : raw);
    if (code.length !== CODE_LENGTH) {
      joinNote.textContent = `A code has ${CODE_LENGTH} letters and digits, for example K7MQ2XJ4.`;
      return;
    }
    const result = joinByCode(rooms(), code);
    if (!result.room) {
      joinNote.textContent = 'No room with that code on this device yet. Codes from other people will work once the Boostr relay is live.';
      return;
    }
    save(result.rooms);
    codeInput.value = '';
    joinNote.textContent = '';
    app.toast(`Joined ${result.room.name}.`);
    openId = result.room.id;
    render();
  }

  // ----- creating -----

  function createForm() {
    const name = h('input', { type: 'text', placeholder: 'For example: Weekend builders', maxlength: 80 });
    const topic = h('input', { type: 'text', placeholder: 'What the room is for, in a line', maxlength: 240 });
    const kind = h(
      'select',
      null,
      h('option', { value: 'public' }, 'Public: anyone can join'),
      h('option', { value: 'private' }, 'Private: only people with the invite code'),
    );
    return h(
      'form',
      {
        class: 'room-form',
        onSubmit: (event) => {
          event.preventDefault();
          try {
            const room = createRoom({ name: name.value, topic: topic.value, kind: kind.value });
            save([room, ...rooms()]);
            showCreate = false;
            openId = room.id;
            app.toast(room.kind === 'private' ? `Created ${room.name}. Share its invite code to let people in.` : `Created ${room.name}.`);
            render();
          } catch (error) {
            app.toast(error.message, 'error');
          }
        },
      },
      h('h3', null, 'New room'),
      h('div', { class: 'room-form-grid' }, field('Name', name), field('Topic', topic), field('Who can join', kind)),
      h('div', { class: 'inline' }, h('button', { type: 'submit', class: 'primary' }, 'Create the room'), h('button', { type: 'button', class: 'quiet', onClick: () => ((showCreate = false), render()) }, 'Cancel')),
    );
  }

  // ----- one room -----

  function roomCard(room) {
    const isPrivate = room.kind === 'private';
    return h(
      'li',
      { class: ['room-card', room.joined ? 'joined' : ''] },
      h('div', { class: 'room-kind', title: isPrivate ? 'Private room' : 'Public room' }, icon(isPrivate ? 'lock' : 'maps', 16)),
      h(
        'div',
        { class: 'grow' },
        h('h4', null, room.name, room.starter ? h('span', { class: 'pill' }, 'starter') : null),
        room.topic ? h('p', null, room.topic) : null,
        h('p', { class: 'field-hint' }, memberLine(room)),
      ),
      room.joined
        ? h('button', { type: 'button', onClick: () => ((openId = room.id), render()) }, 'Open')
        : h('button', { type: 'button', class: 'primary', onClick: () => ((replace(join(room)), openId = room.id), render()) }, 'Join'),
    );
  }

  function memberLine(room) {
    const n = room.members.length;
    const who = n === 0 ? 'Nobody here yet' : n === 1 && room.members[0] === 'You' ? 'Just you so far' : `${n} ${n === 1 ? 'member' : 'members'}`;
    return `${who}. ${room.posts.length} ${room.posts.length === 1 ? 'post' : 'posts'}.`;
  }

  function roomView(room) {
    const isPrivate = room.kind === 'private';
    const link = inviteLink(room, `${location.origin}${location.pathname}`);
    const post = h('textarea', { rows: 2, placeholder: 'Write to the room. Posts stay on this device until the relay is live.' });
    const board = h(
      'ol',
      { class: 'room-board' },
      room.posts.length
        ? room.posts.map((p) => h('li', null, h('span', { class: 'field-hint' }, `${p.by}, ${new Date(p.at).toLocaleString()}`), h('p', null, p.text)))
        : h('li', { class: 'field-hint' }, 'No posts yet.'),
    );
    return h(
      'section',
      { class: 'room-open' },
      h(
        'header',
        { class: 'room-head' },
        h('button', { type: 'button', class: 'quiet', onClick: () => ((openId = null), render()) }, '← All rooms'),
        h('h2', null, room.name),
        h('span', { class: ['pill', 'kind'] }, isPrivate ? 'Private' : 'Public'),
        h('span', { class: 'grow' }),
        room.createdHere ? h('button', { type: 'button', class: 'danger', onClick: () => confirmDelete(room) }, 'Delete room') : null,
        h('button', { type: 'button', onClick: () => ((replace(leave(room)), openId = null), render(), app.toast(`Left ${room.name}.`)) }, 'Leave'),
      ),
      room.topic ? h('p', null, room.topic) : null,
      h('p', { class: 'privacy local' }, h('strong', null, 'Local & Private.'), ' Your model keeps running on your own machine. A room only shares what you choose to post.'),
      isPrivate
        ? h(
            'div',
            { class: 'invite' },
            h('div', null, h('span', { class: 'field-label' }, 'Invite code'), h('code', { class: 'invite-code' }, room.inviteCode)),
            h('button', { type: 'button', onClick: async () => ((await copyText(room.inviteCode)) ? app.toast('Invite code copied.') : app.toast('Could not copy. Select the code and copy it by hand.', 'error')) }, 'Copy the code'),
            h('button', { type: 'button', onClick: async () => ((await copyText(link)) ? app.toast('Invite link copied.') : app.toast('Could not copy. Select the link and copy it by hand.', 'error')) }, 'Copy the invite link'),
            h('p', { class: 'field-hint' }, 'People you send this to can join once the Boostr relay is live. Today the link opens the room on this device.'),
          )
        : null,
      h('h3', null, 'Members'),
      h('ul', { class: 'room-members' }, room.members.length ? room.members.map((m) => h('li', null, m)) : h('li', { class: 'field-hint' }, 'Nobody here yet.')),
      h('h3', null, 'Board'),
      board,
      h(
        'form',
        {
          class: 'room-post',
          onSubmit: (event) => {
            event.preventDefault();
            const next = addPost(room, post.value);
            if (next === room) return;
            replace(next);
            render();
          },
        },
        post,
        h('button', { type: 'submit', class: 'primary' }, 'Post'),
      ),
    );
  }

  function confirmDelete(room) {
    if (!window.confirm(`Delete "${room.name}" and its posts from this device?`)) return;
    save(rooms().filter((r) => r.id !== room.id));
    openId = null;
    render();
    app.toast(`Deleted ${room.name}.`);
  }

  // ----- the page -----

  const stage = h('div', { class: 'stage rooms-stage' });

  function render() {
    const all = rooms();
    const open = openId ? all.find((r) => r.id === openId) : null;
    if (openId && !open) openId = null;
    const publicRooms = all.filter((r) => r.kind === 'public');
    const privateRooms = all.filter((r) => r.kind === 'private');
    const joined = all.filter((r) => r.joined);

    fill(
      stage,
      h(
        'header',
        { class: 'toolbar' },
        h('h1', null, 'Rooms'),
        h('span', { class: ['pill', 'boostr'] }, 'Boostr'),
        h('span', { class: 'pill' }, 'Preview'),
        h('span', { class: 'grow' }),
        open ? null : h('button', { type: 'button', class: 'primary', onClick: () => ((showCreate = true), render()) }, 'Create a room'),
      ),
      open
        ? roomView(open)
        : [
            h(
              'p',
              { class: 'rooms-intro' },
              'Boostr rooms are places to work with other people. Public rooms are open to anyone who wants to help or be helped. Private rooms are for the people you invite. Either way your model keeps running on your own machine; a room only shares what you choose to post.',
            ),
            h(
              'div',
              { class: 'demo-notice' },
              h('p', null, h('strong', null, 'Preview.'), ' Rooms are stored on this device for now. Live sharing between people needs the Boostr relay, a signaling layer that comes next. Video and voice rooms are open today at ', h('a', { href: BOOSTR_URL, target: '_blank', rel: 'noopener noreferrer' }, 'boostr.live'), '.'),
            ),
            showCreate ? createForm() : null,
            h(
              'form',
              {
                class: 'join-form',
                onSubmit: (event) => {
                  event.preventDefault();
                  tryJoin(codeInput.value);
                },
              },
              field('Join a private room', h('div', { class: 'inline' }, codeInput, h('button', { type: 'submit' }, 'Join')), 'Paste the invite code or link someone gave you.'),
              joinNote,
            ),
            joined.length ? [h('h3', null, 'Your rooms'), h('ul', { class: 'room-list' }, joined.map(roomCard))] : null,
            h('h3', null, 'Public rooms'),
            h('p', { class: 'field-hint' }, 'Anyone can join a public room to collaborate and help each other.'),
            h('ul', { class: 'room-list' }, publicRooms.filter((r) => !r.joined).length ? publicRooms.filter((r) => !r.joined).map(roomCard) : h('li', { class: 'field-hint' }, 'You have joined every public room on this device.')),
            h('h3', null, 'Private rooms'),
            h('p', { class: 'field-hint' }, 'Invite-only. Each one has a code and a link to share.'),
            h('ul', { class: 'room-list' }, privateRooms.filter((r) => !r.joined).length ? privateRooms.filter((r) => !r.joined).map(roomCard) : h('li', { class: 'field-hint' }, privateRooms.length ? 'Your private rooms are listed under "Your rooms".' : 'No private rooms yet. Create one, or join with a code.')),
          ],
    );
  }

  // An invite link opens the studio at #/rooms?join=CODE. Handle the code, then tidy the
  // address. The same happens if the link is opened while Rooms is already on screen.
  function joinFromAddress() {
    const code = parseJoinCode(location.hash);
    if (!code) return;
    history.replaceState(null, '', '#/rooms');
    tryJoin(code);
  }
  joinFromAddress();
  window.addEventListener('hashchange', joinFromAddress);

  render();
  fill(view, h('div', { class: 'tool rooms' }, stage));
  const unsubscribe = store.subscribe('rooms', render);
  return () => {
    unsubscribe();
    window.removeEventListener('hashchange', joinFromAddress);
  };
}
