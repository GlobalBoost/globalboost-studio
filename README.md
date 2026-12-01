# GlobalBoost Studio

A private AI studio for models you run yourself. Chat, compare models in a blind test, write with two suggestions at a time, let a reply set off real actions, and map what a model believes about the world.

It runs in your browser and talks only to the model servers you choose. There are no accounts, no analytics and no outside scripts. If your model runs on your own machine, nothing you type leaves it.

![The Compare tool showing three anonymous replies labeled A, B and C](docs/images/compare.png)

## What is inside

| Tool | What it does |
| --- | --- |
| **Chat** | A conversation with one model, with replies shown as they are written. Optionally shows how confident the model was in each word. |
| **Compare** | A blind test. Every contender answers the same message, you see the replies as A, B, C without names and pick the best. A scoreboard keeps count and shows how much the numbers can be trusted. |
| **Write** | A page plus two versions of the next paragraph. Pick one with the arrow keys, ask for new ones, or step back. |
| **Maps** | Asks a model the same yes or no question about every country and colors a world map with the answers. Export as SVG, PNG or CSV. |
| **Triggers** | Describe an event in plain words ("you agree to turn on the lights") and attach an action. The model marks the moment, the studio runs the action. |
| **Connections** | Where your models live, plus backup, restore and erase for everything stored on your device. |

A demo model is built in, so every tool can be tried the moment you open the studio. It is not an AI: it produces sample text and random answers, and it says so wherever it appears.

## Start in one minute

Pick whichever suits you. All three run the same app.

### 1. Open the single file

Download [`dist/globalboost-studio.html`](dist/globalboost-studio.html) and double-click it. That one file is the whole app. You can also upload it to any web host as it is.

### 2. Run the local server

You need [Node.js](https://nodejs.org) 20 or newer. Nothing has to be installed beyond that.

```sh
node server.mjs
```

Then open the address it prints, normally `http://localhost:8787`. The local server also includes a relay that helps with model servers that refuse requests from a browser (see [If a connection fails](#if-a-connection-fails)).

### 3. Serve the folder with anything

The app is plain HTML, CSS and JavaScript with no build step. Any static file server works, for example:

```sh
python3 -m http.server 8080
```

## Connect your model

Open **Connections**, pick your kind of server, press **Add a connection**, then **Test the connection**.

The studio speaks the OpenAI-compatible HTTP API, which most model runners offer. These are the usual addresses:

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

## Privacy, in plain terms

- **What is sent.** Your messages go to the connection you selected, and nowhere else. The demo model sends nothing at all.
- **What is stored.** Chats, drafts, surveys, triggers and connection settings are kept in your browser's storage on your device. API keys are stored there too, and are left out of backup files unless you tick the box to include them.
- **What is loaded.** Nothing from the network. No fonts, no scripts, no trackers. The app works offline once it is open.
- **What you control.** Connections has buttons to save a backup, restore one, and erase everything.

One thing to keep in mind if you publish the studio on a website: everything stored in the browser is shared by all pages on the same address. Give the studio an address of its own. See [SECURITY.md](SECURITY.md).

## If a connection fails

**"Could not reach ..."** usually means one of three things.

1. The model server is not running, or the address or port is wrong. Open the address in a browser tab to check.
2. The server is refusing requests that come from a web page. Browsers enforce this rule, called CORS. The fix that always works: run the studio with `node server.mjs` and tick **Send requests through the local studio server** on that connection. Some servers can also be told to accept the studio directly. Ollama, for example, reads allowed sites from the `OLLAMA_ORIGINS` setting described in the [Ollama FAQ](https://docs.ollama.com/faq).
3. The studio is open on an `https://` address and the model is on a plain `http://` address on another machine. Browsers block that combination. Run the studio locally instead.

**"The address may be missing /v1"** means the server answered but did not recognize the request. Check the end of the address and the model name.

**Word-by-word confidence shows nothing.** Your server does not report token probabilities. Replies still work as normal.

## A closer look

### Chat

![Chat with a streamed reply](docs/images/chat.png)

Replies appear as they are written, with formatting, and can be stopped, retried, copied or saved as Markdown. Models that show their reasoning get it tucked into a fold above the answer.

Turn on "Ask for word-by-word confidence" under Options to see how sure the model was of each word. Darker shading means less sure. Select a word to see the alternatives it considered. This needs a server that reports token probabilities.

![A reply shaded by how confident the model was in each word](docs/images/confidence.png)

### Compare

Blind testing removes the pull of a familiar name. Replies are shuffled every round, the conversation continues from the reply you picked, and scores stay hidden until you ask for them. The scoreboard shows a likely range next to each pick rate (a 95% Wilson interval), so three lucky rounds are not mistaken for a result.

To test prompts instead of models, give two contenders the same model and different instructions.

### Write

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

### Maps

![A world map colored by a model's yes and no answers](docs/images/maps.png)

Write a question with `[country]` in it, such as `Does [country] have a coastline?`. The model is asked once per place and the map fills in as answers arrive. A factual question shows you where a model is wrong. A question of opinion shows you how it leans.

A map shows what one model answered to one exact wording. It is not a statement of fact, and small changes in wording can flip answers. Outlines come from Natural Earth and take no position on disputed territory. Very small states are missing at this map scale.

### Triggers

![The Triggers tool with one trigger set up](docs/images/triggers.png)

A trigger pairs an event with an action: show a notice, change the room color, play a chime, speak a sentence, call a web address, or run a script you wrote.

The safety model is simple. The studio adds a short note to the system prompt listing your events, each with a marker. When the model writes a marker, the studio removes it from the visible text and runs the matching action. The model chooses the moment and nothing else. It cannot supply code, addresses or new actions.

Scripts are off until you switch them on, and they run in an isolated frame that cannot read your chats, settings or keys. Scripts and web calls that arrive in an imported backup start switched off.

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
server.mjs            local server and relay, Node built-ins only
src/
  main.js             frame of the app, navigation
  styles.css          all styling; change the custom properties at the top to rebrand
  core/               logic with no browser dependencies, fully tested
    api.js            OpenAI-compatible client, streaming, error messages
    sse.js            parser for streamed responses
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
  data/world-map.js   generated map outlines
scripts/              bundle, map build, pretend model server
test/                 automated tests
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to propose changes.

## Limits worth knowing

- Text only. No images, audio or file uploads yet.
- One device. There is no sync between browsers, by design. Use backup and restore to move.
- Browser storage is limited to a few megabytes. Old chats and surveys can be deleted or backed up and erased.
- The map has 175 places at 1:110m scale. Microstates and small islands are not drawn.
- Answer classification in Maps expects English yes or no answers.

## Credits

The ideas behind several tools come from open source projects by Philipp Emanuel Weidmann, whose work is well worth exploring. GlobalBoost Studio is a new implementation and contains no code from those projects. Details are in [ACKNOWLEDGMENTS.md](ACKNOWLEDGMENTS.md).

## License

[MIT](LICENSE). Use it, change it, ship it.
