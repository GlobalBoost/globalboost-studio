# GlobalBoost Studio

A private AI studio for models you run yourself. Chat, ask questions about your documents, let a model search the web and work with files, compare models in a blind test, write with two suggestions at a time, let a reply set off real actions, and map what a model believes about the world.

It runs in your browser and talks only to the model servers you choose. There are no accounts, no analytics and no outside scripts. If your model runs on your own machine, nothing you type leaves it unless you switch on web search.

GlobalBoost Studio is made by [GlobalBoost](https://globalboost.ai), the team behind the GlobalBoost blockchain, Boostr and Blockchain Week - UNGA Edition. Use it at [studio.globalboost.ai](https://studio.globalboost.ai) or run it yourself as described below.

![The Compare tool showing three anonymous replies labeled A, B and C](docs/images/compare.png)

## What is inside

| Tool | What it does |
| --- | --- |
| **Chat** | A conversation with one model, with replies shown as they are written. Each chat keeps its own instructions, temperature, top-p and context length. Attach a PDF or text file and ask about it. Let the model search the web or read and write files in one folder. |
| **Compare** | A blind test. Every contender answers the same message side by side, you see the replies as A, B, C without names and pick the best. A scoreboard keeps count and shows how much the numbers can be trusted. |
| **Write** | A page plus two versions of the next paragraph. Pick one with the arrow keys, ask for new ones, or step back. |
| **Maps** | Asks a model the same yes or no question about every country and colors a world map with the answers. Export as SVG, PNG or CSV. |
| **Triggers** | Describe an event in plain words ("you agree to turn on the lights") and attach an action. The model marks the moment, the studio runs the action. The settings for tools live here too. |
| **Connections** | Finds the model servers running on your computer, lists the models you have, and can download more for Ollama. Also backup, restore and erase for everything stored on your device. |
| **Rooms** | Boostr rooms, in preview. Public rooms anyone can join to help each other, and private rooms with an invite code and link. Rooms live on this device until the Boostr relay ships; your model never leaves your machine. |

A demo model is built in, so every tool can be tried the moment you open the studio. It is not an AI: it produces sample text and random answers, and it says so wherever it appears.

New in version 0.2: tools and web search, document chat, automatic model discovery and downloads, per-chat controls, shared settings in Compare, chat files, and a shortcut list. The details are in the [changelog](CHANGELOG.md), and the formats and design are in [docs/DESIGN.md](docs/DESIGN.md).

## First visit

![The welcome on a first visit: Run powerful AI models on your own computer, with Try the demo and Connect your model](docs/images/welcome.png)

The first time the studio opens on a device it shows a short welcome: what it is, that it is
private with no accounts and no data leaving your machine, and two buttons. **Try the demo**
closes the welcome and leaves you in Chat with the built-in demo model. **Connect your model**
takes you to Connections. The welcome also holds a collapsible "What you can do" list of the
tools. Dismissing it in any way is remembered on the device, so it shows once; "Show the
welcome again" in the keyboard shortcuts list (press `?`) brings it back.

The same "What you can do" list sits on an empty chat, open until the first chat exists on
the device and collapsed after that.

## Where messages go, at a glance

Next to the model picker in Chat, and on every connection card, a small badge says where
messages go: **Local & Private** for a model on this device or your own network, **Demo,
nothing sent** for the built-in demo, or **Remote** for a hosted service, with the host named
when you hover. The full sentence sits under the Chat toolbar and on the connection card. While
the demo model is active, Chat, Write and Maps show a note saying so, with a button to
Connections, because the demo makes up sample text and a real model is the point.

## Start in one minute

Pick whichever suits you. All three run the same app. Tools (web search, files, commands) need the second one.

### 1. Open the single file

Download [`dist/globalboost-studio.html`](dist/globalboost-studio.html) and double-click it. That one file is the whole app. You can also upload it to any web host as it is.

### 2. Run the local server

You need [Node.js](https://nodejs.org) 20 or newer. Nothing has to be installed beyond that. Open a terminal in the folder that contains `server.mjs` and run:

```sh
node server.mjs
```

Then open the address it prints, normally `http://localhost:8787`. Keep the terminal window open while you use the studio.

If you see "Cannot find module ... server.mjs", the terminal is in the wrong folder. After unpacking a download, the files are often one folder deeper than expected, for example `Downloads\globalboost-studio\globalboost-studio`.

The local server adds two things a browser page cannot do alone: a relay for model servers that refuse requests from a browser (see [If something does not work](#if-something-does-not-work)), and the tools described under [Tools and web search](#tools-and-web-search).

### 3. Serve the folder with anything

The app is plain HTML, CSS and JavaScript with no build step. Any static file server works, for example:

```sh
python3 -m http.server 8080
```

## Connect your model

Open **Connections**. The studio looks for model servers at the usual addresses on your computer. When it finds one, it shows a line such as "Ollama is running at http://localhost:11434/v1 with 3 models." Press **Add it** and you are done.

![Connections showing installed models and suggested downloads](docs/images/models.png)

To add a server yourself, pick its kind from the menu, press **Add a connection by hand**, then **Test the connection**. The studio speaks the OpenAI-compatible HTTP API, which most model runners offer. These are the usual addresses:

| Server | Address |
| --- | --- |
| [Ollama](https://ollama.com) | `http://localhost:11434/v1` |
| [llama.cpp](https://github.com/ggml-org/llama.cpp) server | `http://localhost:8080/v1` |
| [LM Studio](https://lmstudio.ai) | `http://localhost:1234/v1` |
| [vLLM](https://github.com/vllm-project/vllm) | `http://localhost:8000/v1` |
| [KoboldCpp](https://github.com/LostRuins/koboldcpp) | `http://localhost:5001/v1` |
| Any hosted OpenAI-compatible service | the address and API key from that service |

Ports can differ on your setup. If yours does, edit the address.

Each connection shows a plain note about where your messages go: either "on this device or your own network" or "leaves your device and goes to" the named host.

### Models

Each connection lists its installed models. For Ollama, **Get more models** offers a short list of good first choices, smallest first. **Download** fetches one with a progress bar. **Copy the command** copies `ollama pull <name>` for your terminal. Either way, the model menus across the studio update by themselves when the download finishes. You can also type any model name from the [Ollama library](https://ollama.com/library).

The suggestions are a starting point and will age. They live in [`src/data/recommended-models.js`](src/data/recommended-models.js).

### Ollama's own API

Ollama connections have a switch named **Use Ollama's own API for chat**. It is turned on for you when Ollama is added with "Add it". Leave it on: the context length setting and word-by-word confidence only work with Ollama this way, because its OpenAI-compatible address offers neither.

## Privacy, in plain terms

- **What is sent.** Your messages go to the connection you selected, and nowhere else. The demo model sends nothing at all.
- **Web search is the one exception, and it is off until you turn it on.** When a chat has "Search the web" switched on, the search words the model chooses are sent to DuckDuckGo, or to the SearxNG address you set. Nothing else goes with them: no account, no cookies, no history. Turn on "Ask me before each search" to see and approve the words first.
- **Documents stay with you.** A file you attach is read in your browser. Its text goes only to the model connection used by that chat.
- **What is stored.** Chats, document text, drafts, surveys, triggers and connection settings are kept in your browser's storage on your device. API keys are stored there too, and are left out of backup files unless you tick the box to include them.
- **What is loaded.** Nothing from the network. No fonts, no scripts, no trackers. The app works offline once it is open.
- **What you control.** Connections has buttons to save a backup, restore one, and erase everything.
- **Rooms are on this device too.** A room, its members and its board are stored like everything else. The only link out of the Rooms screen is to boostr.live, and it opens in a new tab when you click it. Nothing in a room is sent anywhere until the Boostr relay ships, and even then a room will only carry what you choose to post: your model stays on your machine.

One thing to keep in mind if you publish the studio on a website: everything stored in the browser is shared by all pages on the same address. Give the studio an address of its own. See [SECURITY.md](SECURITY.md).

## Chat

![Chat with the settings row and a streamed reply](docs/images/chat.png)

Replies appear as they are written, with formatting, and can be stopped, retried or copied. Models that show their reasoning get it tucked into a fold above the answer. A line above the message box says what is happening, and each finished reply shows its size and speed.

**Settings belong to the chat.** Temperature, top-p and context length are always in view. "Instructions, tools and more" holds the instructions for the model (the system prompt), the tool switches, triggers and confidence. A new chat starts from your defaults, which you set with "Use these settings for new chats".

**Context length** is how much text the model can keep in view at once. With Ollama's own API the studio sets it for each request. Other servers fix it when the model is loaded, and the studio uses your number to decide how much history and document text to send.

**Saving.** "Save as Markdown" writes a readable copy. "Save chat file" writes everything: messages, the model name, all settings, tool steps and attached document text. "Load a chat file" brings one back as a new chat. A loaded chat always arrives with tools switched off.

**Confidence.** Turn on "Ask for word-by-word confidence" to see how sure the model was of each word. Darker shading means less sure. Select a word to see the alternatives it considered. This needs a server that reports token probabilities.

![A reply shaded by how confident the model was in each word](docs/images/confidence.png)

## Ask about a document

![A chat answering from an attached file, with the passages it read](docs/images/documents.png)

Press **Add a document** or drop a file anywhere on the Chat screen. PDF and plain text files work (text, Markdown, CSV, JSON, code), up to 30 MB each. Then ask your question.

If the document fits in the model's context length, the studio sends all of it. If not, it picks the passages that best match your question. Every answer has a fold that shows exactly what the model was given, with page numbers, so you can check it.

Three things to know:

- A larger context length lets more of a long document fit. Set it in the row above the chat.
- Scanned PDFs are pictures of pages and contain no text to read. The studio tells you when it finds one.
- Passage matching works on the words in your question. If an answer seems to be missing, ask again using words the document uses.

## Tools and web search

Tools let a model do something in the middle of a chat and carry on with the result. They need the local server (`node server.mjs`) and a model that supports tool calling, such as llama3.1, llama3.2 or qwen2.5 in Ollama.

![A chat that searched the web and shows the step it took](docs/images/tools.png)

Switch them on for a chat under "Instructions, tools and more":

| Switch | What the model can do | Asks you first? |
| --- | --- | --- |
| **Search the web** | Look something up and read the result list | Only if you turn on "Ask me before each search" |
| **Read and write files in the workspace folder** | List and read text files in one folder, and save new ones | Before every write, unless you turn that off. Reading does not ask. |
| **Run commands in the workspace folder** | Run a command line and read what it printed | Every time, always |

Each reply shows the steps the model took, and searches list the pages that were found.

![An approval card asking before a file is written](docs/images/approval.png)

**The workspace folder** is the only place the file tools can see. By default it is a folder named `workspace` next to `server.mjs`. Choose another with `--workspace`. Put only what you want a model to read in there.

**Commands are off** unless you start the server with `--allow-shell`. A command runs with your user account's full rights and can do anything you could do in a terminal, so approve one only when you understand it.

**Search engine.** DuckDuckGo works without any setup, but it does not promise service to programs and may turn searches away at times. For dependable searching, run [SearxNG](https://docs.searxng.org) and enter its address under Triggers, in the Tools section. The SearxNG instance must allow the `json` format in its settings.

### Server options

```sh
node server.mjs --workspace ~/Documents/ai-workspace                    # macOS and Linux
node server.mjs --workspace "C:\Users\me\Documents\ai-workspace"       # Windows
```

| Option | What it does |
| --- | --- |
| `--port <number>` | Port to listen on. Default 8787. |
| `--host <address>` | Address to listen on. Default 127.0.0.1, which means this machine only. |
| `--workspace <folder>` | The folder that file tools and commands are confined to. Default `./workspace`. |
| `--allow-shell` | Let a model ask to run commands. Each one still needs your OK. |
| `--no-search` | Do not offer web search. |
| `--no-files` | Do not offer file reading and writing. |
| `--no-proxy` | Do not relay requests to model servers. |
| `--search-agent <text>` | The User-Agent sent with searches. |

## Compare

Blind testing removes the pull of a familiar name. Every contender answers at once, side by side. Replies are shuffled every round, the conversation continues from the reply you picked, and scores stay hidden until you ask for them. Pick with a click or with the A, B, C keys.

Shared settings (instructions, temperature, top-p and context length) apply to every contender, so the only difference is the model. The scoreboard shows a likely range next to each pick rate (a 95% Wilson interval), so three lucky rounds are not mistaken for a result.

To test prompts instead of models, give two contenders the same model and different extra instructions.

## Write

![The Write tool with two suggested paragraphs](docs/images/write.png)

Press <kbd>Ctrl</kbd>+<kbd>Enter</kbd> (or <kbd>⌘</kbd>+<kbd>Enter</kbd>) for two versions of the next paragraph. Then:

| Key | Action |
| --- | --- |
| <kbd>←</kbd> or <kbd>1</kbd> | use the left one |
| <kbd>→</kbd> or <kbd>2</kbd> | use the right one |
| <kbd>↓</kbd> | new suggestions |
| <kbd>↑</kbd> | undo the last pick |
| <kbd>Esc</kbd> | back to editing |

Suggestions stop at the end of the paragraph, so each one stands on its own. Raw text continuation is used where the server offers it, which keeps your voice best. Chat-only servers are handled automatically.

## Maps

![A world map colored by a model's yes and no answers](docs/images/maps.png)

Write a question with `[country]` in it, such as `Does [country] have a coastline?`. The model is asked once per place and the map fills in as answers arrive. A factual question shows you where a model is wrong. A question of opinion shows you how it leans.

A map shows what one model answered to one exact wording. It is not a statement of fact, and small changes in wording can flip answers. Outlines come from Natural Earth and take no position on disputed territory. Very small states are missing at this map scale.

## Triggers

![The Triggers tool with one trigger set up](docs/images/triggers.png)

A trigger pairs an event with an action: show a notice, change the room color, play a chime, speak a sentence, call a web address, or run a script you wrote.

The safety model is simple. The studio adds a short note to the system prompt listing your events, each with a marker. When the model writes a marker, the studio removes it from the visible text and runs the matching action. The model chooses the moment and nothing else. It cannot supply code, addresses or new actions.

Scripts are off until you switch them on, and they run in an isolated frame that cannot read your chats, settings or keys. Scripts and web calls that arrive in an imported backup start switched off.

Triggers and tools work in opposite directions and can be used together. A trigger lets a reply set something off. A tool lets the model fetch something and keep going.

## Rooms (Boostr, preview)

![The Rooms tool: a private room and a joined starter room under Your rooms, and public rooms to join](docs/images/rooms.png)

Rooms are where people work together. **Public rooms** are open to anyone who wants to help
or be helped; three starter rooms are listed from the first visit (Help desk, Prompt swap and
Model comparisons). **Private rooms** are for the people you invite: each has an eight-character
invite code and a link of the form `#/rooms?join=CODE`, which opens the studio straight into
the room. Create a room with a name, a topic and who can join; open a room to see its members
and a board you can post to; leave it, or delete a room you created.

This is the preview. Everything in a room is stored in this browser on this device, so an
invite code only opens a room that already exists here. Live sharing between people, where a
code from someone else lets you into their room and posts travel between members, needs the
Boostr relay, a signaling layer that comes next. Video and voice rooms are open today at
[boostr.live](https://boostr.live).

The privacy rule does not change for rooms: model inference happens on each member's own
machine unless they choose otherwise. A room only shares what you post to it.

## Keyboard shortcuts

Press <kbd>?</kbd> or the **Shortcuts** button for the full list.

| Key | Action |
| --- | --- |
| <kbd>Alt</kbd>+<kbd>1</kbd> to <kbd>7</kbd> | switch to Chat, Compare, Write, Maps, Triggers, Rooms or Connections |
| <kbd>Enter</kbd> | send the message |
| <kbd>Shift</kbd>+<kbd>Enter</kbd> | start a new line |
| <kbd>Esc</kbd> | stop the reply |
| <kbd>A</kbd>, <kbd>B</kbd>, <kbd>C</kbd> | pick that reply in Compare |

## If something does not work

**"Could not reach ..."** usually means one of three things.

1. The model server is not running, or the address or port is wrong. Open the address in a browser tab to check.
2. The server is refusing requests that come from a web page. Browsers enforce this rule, called CORS. The fix that always works: run the studio with `node server.mjs` and tick **Send requests through the local studio server** on that connection. Some servers can also be told to accept the studio directly. Ollama, for example, reads allowed sites from the `OLLAMA_ORIGINS` setting described in the [Ollama FAQ](https://docs.ollama.com/faq).
3. The studio is open on an `https://` address and the model is on a plain `http://` address on another machine. Browsers block that combination. Run the studio locally instead.

**"The address may be missing /v1"** means the server answered but did not recognize the request. Check the end of the address and the model name.

**The tool switches cannot be ticked.** Tools need the local server. Open the studio from the address `node server.mjs` prints, not from the single file.

**"This model does not support tools"** appears when the server rejects tool requests for that model. Pick a model that lists tool support.

**The model answers without searching.** Small models do not always decide to use a tool. Ask directly ("search the web for ..."), or add a line to the chat's instructions such as "Use web search for anything recent."

**"DuckDuckGo did not return results."** It sometimes turns automated searches away. Try again later, or set up SearxNG as described above.

**The context length setting changes nothing.** With Ollama, check that "Use Ollama's own API for chat" is ticked on the connection. Other servers set the context length when the model is loaded.

**Word-by-word confidence shows nothing.** Your server does not report token probabilities. With Ollama, tick "Use Ollama's own API for chat". Replies still work as normal either way.

**A download stops partway.** Check your internet connection and free disk space, then press Download again. Ollama resumes where it left off.

## For developers

No framework and no runtime dependencies. The few development dependencies build the single-file version and the map data.

```sh
npm install       # development tools only
npm test          # the test suite, on Node's built-in runner
npm run bundle    # rebuild dist/globalboost-studio.html
npm run build:map # regenerate the world map outlines
npm run demo      # a pretend model server on port 8799, for testing the network path
```

```
index.html            app shell
server.mjs            local server: static files, relay and tool endpoints, Node built-ins only
server/
  search.mjs          web search through DuckDuckGo or SearxNG
  workspace.mjs       file tools and commands, confined to one folder
src/
  main.js             frame of the app, navigation, shortcuts
  styles.css          all styling; change the custom properties at the top to rebrand
  core/               logic with no browser dependencies, fully tested
    api.js            model client: OpenAI-compatible and Ollama dialects, streaming, errors
    ollama.js         translation to and from Ollama's own API, download progress
    sse.js, ndjson.js parsers for the two kinds of streamed response
    tools.js          tool definitions, schemas and approval rules
    agent.js          the loop that lets a model use tools
    documents.js      passages, ranking and the document prompt
    pdf.js            PDF text reader
    chatfile.js       per-chat settings and the chat file format
    markers.js        finds and removes trigger markers in a stream
    triggers.js       trigger definitions and the system prompt note
    arena.js          blind rounds, votes, scoreboard statistics
    paragraphs.js     paragraph boundaries and joining for Write
    beliefs.js        survey runner and answer classification
    logprobs.js       token confidence helpers
    markdown.js       small, injection-safe Markdown reader
    store.js          storage, backup and restore
    demo-model.js     the built-in stand-in model
  ui/                 one file per screen, plain DOM
  data/               generated map outlines, suggested models
scripts/              bundle, map build, pretend model server
test/                 automated tests
docs/DESIGN.md        tool schemas, server endpoints, file formats and design notes
```

The pretend model server (`npm run demo`) speaks both the OpenAI-compatible dialect and Ollama's, including tool calls and model downloads, so every feature can be exercised without a real model.

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose changes.

## Limits worth knowing

- Text only. Documents are read as text, so pictures inside them, scanned pages and Word files are not supported yet.
- Tools depend on the model. Small models sometimes ignore tools or send requests that cannot be understood. The studio reports what went wrong and lets the model try again, up to six rounds.
- Document matching is by keyword. It does not yet find passages that say the same thing in different words.
- One device. There is no sync between browsers, by design. Use backup and restore, or chat files, to move.
- Browser storage is limited to a few megabytes. Old chats, large documents and surveys can be deleted or backed up and erased.
- The map has 175 places at 1:110m scale. Microstates and small islands are not drawn.
- Answer classification in Maps expects English yes or no answers.

## Credits

The ideas behind several tools come from open source projects by Philipp Emanuel Weidmann, whose work is well worth exploring. GlobalBoost Studio is a new implementation and contains no code from those projects. Details are in [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md).

## License

[MIT](LICENSE). Use it, change it, ship it.
