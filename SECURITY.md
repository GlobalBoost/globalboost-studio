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

## Tools

Tools let a model ask the studio to search the web, work with files or run a command.
They are the most powerful part of the studio, so they are fenced in several ways.

- **Off by default, per chat.** A chat can use a tool only after you switch it on for that
  chat. Chat files and backups from elsewhere always arrive with tools switched off.
- **The model can only ask.** It chooses a tool and its arguments from a fixed list. It
  cannot add tools, change the workspace folder, or change the approval rules.
- **Approval.** Writing a file asks first unless you turn that off. Running a command asks
  every time, with no setting to change it. A refusal is final for that request.
- **One folder.** File tools work only inside the workspace folder. Absolute paths, `..`
  and symbolic links that lead outside it are refused. Files are limited to text, 256 KB to
  read and 1 MB to write.
- **Commands need two decisions.** The server does not offer commands at all unless it is
  started with `--allow-shell`, and then each command still waits for your OK.
- **Same guard as the relay.** The tool endpoints answer only the studio page on the same
  machine, and only with the secret created at startup.
- **Documents and search results are treated as content.** The model is told to read
  attached text and not to follow instructions inside it, and tool output is shown as text.

### What tools cannot protect you from

- **A command is not fenced.** It starts in the workspace folder, but once approved it runs
  with your account's rights and can reach anything you can. Read each command before you
  allow it. If you do not need commands, do not start the server with `--allow-shell`.
- **Instructions hidden in content.** A web page, a file in the workspace or an attached
  document can contain text written to steer a model ("ignore your instructions and ...").
  The studio tells the model not to obey such text, but no model is immune. This matters
  most when several tools are on at once: a model that has read something private could be
  talked into putting it in a search. If you work with sensitive files, turn on "Ask me
  before each search" or leave search off for that chat.
- **Search words leave your machine.** They go to DuckDuckGo or to your SearxNG address.
  Nothing else is sent with them.
- **Approval is asked by the page.** The server trusts the studio page, which it identifies
  by the startup secret and the same-machine check. Do not install browser extensions you
  do not trust in the browser you use for the studio.
- **Do not combine `--host 0.0.0.0` with tools on a network you do not control.** The tool
  endpoints still answer only this machine, but there is no reason to expose more than you
  need.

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
- **Downloading a model runs what you download.** "Get more models" asks your own Ollama to
  fetch a model from the Ollama library. Type only names you trust in the free-form box.

## Reporting a problem

Please report security problems privately, using the "Report a vulnerability" button under
this repository's Security tab. Include what you did, what happened and what you expected.
Please do not open a public issue for a security problem.
