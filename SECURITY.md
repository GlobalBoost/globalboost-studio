# Security

## How the studio protects you

- **Model output is treated as text.** Replies are placed on the page as text and through a
  small Markdown reader that never produces HTML. Links are limited to `http`, `https` and
  `mailto`.
- **Models cannot run code.** A trigger fires an action that you set up. The model can only
  choose when, by writing a marker. It cannot supply scripts, addresses or new actions.
- **Your own scripts are fenced off.** Trigger scripts are off by default. When switched on,
  they run in a sandboxed frame with a separate origin, so they cannot read your chats,
  settings or API keys. They can make network requests, which is their purpose.
- **Backups cannot arm themselves.** Restoring a backup never switches scripts on, and any
  script or web-call trigger in it arrives switched off for you to review.
- **The relay answers only the studio page.** The relay in `server.mjs` requires a secret
  created at startup, accepts requests only from the same machine, and checks the page
  address to block other websites and DNS rebinding.
- **Only the app is served.** `server.mjs` serves `index.html`, `src/` and `dist/`, and
  nothing else from the folder.
- **Exports are defused.** CSV cells that a spreadsheet would read as formulas are prefixed
  so they cannot run.

## Things to know before you deploy it

- **API keys live in browser storage.** Anyone with access to your browser profile can read
  them. Prefer keys with spending limits, and use the "Erase everything" button on shared
  machines.
- **Give a hosted copy its own address.** Browser storage is shared by every page on the
  same origin. If you publish the studio at `example.org/studio`, every other page on
  `example.org` can read what it stores. Use a dedicated subdomain.
- **The local server is for one machine.** It listens on `127.0.0.1` by default. If you
  start it with `--host 0.0.0.0`, other devices on your network can load the app, though
  the relay still only answers the machine it runs on.
- **Web-call triggers send requests from your browser.** Point them only at devices and
  services you control.

## Reporting a problem

Please report security problems privately, using the "Report a vulnerability" button under
this repository's Security tab. Include what you did, what happened and what you expected.
Please do not open a public issue for a security problem.
