# Design notes for version 0.2

This document describes what version 0.2 added, how each part works, and the formats it
uses. It is written for people who want to change the studio or build on it.

Version 0.2 kept three rules from 0.1:

1. **Private by default.** No accounts, no analytics, nothing loaded from the network. The
   one new way for data to leave the device is web search, which is off until a person
   switches it on for a chat.
2. **No runtime dependencies.** The app is still plain JavaScript modules. The local server
   still uses only what ships with Node.js. The PDF reader, the search page parser and the
   passage ranking are all written in this repository.
3. **The model asks, the person decides.** A model can request a tool. It cannot switch a
   tool on, choose where files go, or run anything without the approval rules below.

## Contents

- [Where things run](#where-things-run)
- [1. Tools and web search](#1-tools-and-web-search)
- [2. Model discovery and downloads](#2-model-discovery-and-downloads)
- [3. Chat controls](#3-chat-controls)
- [4. Compare](#4-compare)
- [5. Document chat](#5-document-chat)
- [6. The agent loop](#6-the-agent-loop)
- [7. Chat files, theme, status and shortcuts](#7-chat-files-theme-status-and-shortcuts)
- [What is stored in the browser](#what-is-stored-in-the-browser)
- [How it was tested](#how-it-was-tested)
- [Known gaps and good next steps](#known-gaps-and-good-next-steps)

## Where things run

```
 Browser page (src/)                      Local server (server.mjs)          Elsewhere
 ---------------------------------        -----------------------------      -----------------------
 screens, storage, PDF reading,     -->   /proxy/*   relay                -->  your model server
 passage ranking, agent loop,       -->   /tools/search                   -->  DuckDuckGo or SearxNG
 approvals                          -->   /tools/files   workspace folder
                                    -->   /tools/shell   only with --allow-shell
                                    -->   your model server directly, when it allows browsers
```

The page can run without the server (the single-file version does). In that case chat,
documents, Compare, Write, Maps and Triggers all work, and tools are shown as unavailable,
because a browser page cannot fetch search results from another site or touch files.

## 1. Tools and web search

### What the person sees

- **Chat**, under "Instructions, tools and more": three switches, "Search the web", "Read
  and write files in the workspace folder" and "Run commands in the workspace folder". They
  are per chat and off by default. A switch explains itself when it cannot be used, for
  example "Needs the local studio server."
- **Triggers**, in the "Tools" section: the search engine (DuckDuckGo or a SearxNG
  address), "Ask me before each search", the workspace folder in use, and "Ask me before a
  file is written" (on by default).
- **In a reply**: a fold named "One step with tools" (or "3 steps with tools") listing each
  request with its state, a short summary and, for searches, the result links.

### Tool schemas

These are sent to the model in the `tools` field of a chat request, in the JSON function
format that OpenAI-compatible servers and Ollama both accept. They live in
[`src/core/tools.js`](../src/core/tools.js).

```json
[
  {
    "type": "function",
    "function": {
      "name": "web_search",
      "description": "Search the web. Returns a numbered list of results, each with a title, an address and a short excerpt. Use it for recent events, or for facts you are not sure about.",
      "parameters": {
        "type": "object",
        "properties": { "query": { "type": "string", "description": "The search terms" } },
        "required": ["query"]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "list_files",
      "description": "List the files in the workspace folder, or in one of its sub-folders.",
      "parameters": {
        "type": "object",
        "properties": { "path": { "type": "string", "description": "Sub-folder to list. Leave out for the top level." } },
        "required": []
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "read_file",
      "description": "Read a text file from the workspace folder.",
      "parameters": {
        "type": "object",
        "properties": { "path": { "type": "string", "description": "File path inside the workspace folder, for example notes/todo.txt" } },
        "required": ["path"]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "write_file",
      "description": "Create a text file in the workspace folder, or replace one that exists.",
      "parameters": {
        "type": "object",
        "properties": {
          "path": { "type": "string", "description": "File path inside the workspace folder, for example notes/todo.txt" },
          "content": { "type": "string", "description": "The full new content of the file" }
        },
        "required": ["path", "content"]
      }
    }
  },
  {
    "type": "function",
    "function": {
      "name": "run_command",
      "description": "Run a shell command in the workspace folder and get back what it printed. The person approves or refuses each command.",
      "parameters": {
        "type": "object",
        "properties": { "command": { "type": "string", "description": "The command line to run" } },
        "required": ["command"]
      }
    }
  }
]
```

### Approval rules

| Tool | Switch | Runs without asking? |
| --- | --- | --- |
| `web_search` | Search the web | Yes, unless "Ask me before each search" is on |
| `list_files`, `read_file` | Files | Yes |
| `write_file` | Files | No, unless "Ask me before a file is written" is turned off |
| `run_command` | Commands | Never. Every command waits for "Allow once". There is no setting to change this. |

A refused request is reported back to the model as refused, so it can answer without it.

### Server endpoints

All three accept `POST` with a JSON body and answer JSON. Each request must come from the
studio page on the same machine and carry the startup secret in the `X-Studio-Token`
header (the same guard as the relay). Errors look like `{ "error": { "message": "..." } }`
with status 400 for a problem the person can fix, 403 when the tool is off, 500 otherwise.

**`POST /tools/search`**

```json
{ "query": "harbor tide times", "engine": "duckduckgo", "searxngUrl": "", "count": 6 }
```

```json
{
  "engine": "duckduckgo",
  "query": "harbor tide times",
  "results": [{ "title": "Tide tables", "url": "https://example.org/tides", "snippet": "High tide at noon." }]
}
```

`engine` is `duckduckgo` or `searxng`. With `searxng`, `searxngUrl` is the base address of
the instance and the server requests `<address>/search?q=...&format=json`. The instance
must have the JSON format enabled in its settings.

**`POST /tools/files`**

```json
{ "op": "list", "path": "notes" }
{ "op": "read", "path": "notes/todo.txt" }
{ "op": "write", "path": "notes/todo.txt", "content": "Buy rope" }
```

```json
{ "files": [{ "path": "notes/todo.txt", "kind": "file", "bytes": 8 }], "truncated": false }
{ "path": "notes/todo.txt", "content": "Buy rope" }
{ "path": "notes/todo.txt", "bytes": 8 }
```

**`POST /tools/shell`** (answers 403 unless the server was started with `--allow-shell`)

```json
{ "command": "ls -la" }
```

```json
{ "exitCode": 0, "stdout": "...", "stderr": "", "timedOut": false }
```

**`GET /studio-server.json`** tells the page what this server offers:

```json
{
  "name": "globalboost-studio",
  "version": "0.2.0",
  "proxy": true,
  "tools": { "search": true, "files": true, "shell": false },
  "workspace": "/home/me/globalboost-studio/workspace",
  "token": "..."
}
```

The token and workspace are included only for the studio's own page. Any other caller gets
the name, the version and `"proxy": false`.

### Implementation notes

- **Search without a key.** [`server/search.mjs`](../server/search.mjs) requests
  `https://html.duckduckgo.com/html/?q=...` and reads the result links, titles and excerpts
  from the page. DuckDuckGo wraps links in a redirect, which is unwrapped so the model and
  the person see the real address. The request carries a truthful User-Agent
  (`GlobalBoostStudio/0.2`). DuckDuckGo does not promise this page to programs and may
  change it or refuse automated requests. When that happens the tool says so in the reply,
  and the fix is to point the studio at a SearxNG instance, which has a real JSON
  interface.
- **The workspace is a fence.** [`server/workspace.mjs`](../server/workspace.mjs) resolves
  every path against the workspace folder, refuses absolute paths and `..`, and follows
  symbolic links before checking, so a link that points outside is refused too. Files are
  limited to text: 256 KB to read, 1 MB to write. Listings go four levels deep, stop at
  400 entries, and do not look inside `node_modules` or `.git`.
- **Commands.** `run_command` runs through the system shell with the workspace as the
  working directory, a 60 second limit and capped output. The fence does not apply to what
  a command does once it runs, which is why commands are off unless the server is started
  with `--allow-shell` and why every single one needs approval.
- **Results are clipped** to 6,000 characters before they go back to the model, with a note
  saying so, to protect small context windows.
- **Models without tool support.** If a server rejects a request because of the `tools`
  field, the studio sends it again without tools and adds the note "This model does not
  support tools, so it answered without them."

## 2. Model discovery and downloads

### What the person sees

- **Connections** checks the usual local addresses when it opens (Ollama 11434, llama.cpp
  8080, LM Studio 1234, vLLM 8000, KoboldCpp 5001). Each server that answers gets a line
  such as "Ollama is running at http://localhost:11434/v1 with 3 models." and an "Add it"
  button. "Look again" repeats the check.
- Each connection card lists its **installed models** with size, when the server reports
  one.
- Ollama connections get **Get more models**: a short list of suggested models, each with
  "Download" (with a progress bar) and "Copy the command" (copies `ollama pull <name>`),
  plus a box for any other model name.
- When a download finishes, or a copied command finishes in a terminal, every model menu
  in the studio refreshes on its own.

### How it works

- Detection asks each address for `GET /v1/models`, first directly and then through the
  relay. A server that also answers `GET /api/version` is recognized as Ollama.
- Installed models come from Ollama's `GET /api/tags` (name, size, parameter size) or from
  `/v1/models` on other servers.
- Download calls Ollama's `POST /api/pull` with
  `{ "model": "<name>", "name": "<name>", "stream": true }` (both spellings, for older and
  newer Ollama versions) and reads the progress lines (`status`, `total`, `completed`). The bar never moves
  backwards and reaches the end only on `{"status":"success"}`.
- "Copy the command" starts a quiet check of the installed list every few seconds, for up
  to 20 minutes while Connections stays open, so the studio notices when the terminal
  download finishes.
- Downloads are tracked outside the screen, so moving to another tool does not lose the
  progress bar.
- The suggested list is one small file, [`src/data/recommended-models.js`](../src/data/recommended-models.js),
  with a "last reviewed" date. Edit it freely.
- LM Studio and the others are detected and their loaded models are listed, but downloads
  from inside the studio are offered for Ollama only, because it is the one with a
  documented download request.

## 3. Chat controls

### What the person sees

- A row that is always visible: **Temperature**, **Top-p** and **Context length**.
- "Instructions, tools and more" holds the system prompt ("Instructions for the model"),
  the tool switches, the trigger switch and "Ask for word-by-word confidence".
- Every setting belongs to **the chat it was set in**. "Use these settings for new chats"
  makes the current ones the starting point for new chats.
- After each reply: "About 180 tokens in 4.2 s, 43 per second". When the server reports
  exact counts, the word "About" is dropped.

### Chat settings

```js
{
  connectionId: 'demo',
  model: 'demo-thorough',
  systemPrompt: '',
  temperature: 0.7,
  topP: null,            // null means "let the server decide"
  contextLength: null,   // null means "let the server decide"
  tools: { search: false, files: false, shell: false },
  useTriggers: false,
  tokenView: false,      // ask for word-by-word confidence
}
```

### Context length and confidence with Ollama

Two of these controls depend on the server.

- Ollama's OpenAI-compatible address (`/v1`) has no way to set the context length and does
  not return token probabilities.
- Ollama's own API (`/api/chat`) does both: `options.num_ctx` for the context length, and
  `logprobs` with `top_logprobs` for confidence.

So a connection has a switch, **"Use Ollama's own API for chat"**, which is turned on
automatically when Ollama is added from "Found on this computer". With it on, the studio
sends requests like this and reads the reply line by line:

```json
{
  "model": "llama3.2",
  "stream": true,
  "messages": [{ "role": "user", "content": "Hello" }],
  "options": { "temperature": 0.7, "top_p": 0.9, "num_ctx": 8192 },
  "logprobs": true,
  "top_logprobs": 5
}
```

`logprobs` is sent only when confidence is asked for, and `tools` is added when the chat
has tools switched on.

The translation between the two dialects is in [`src/core/ollama.js`](../src/core/ollama.js):
tool call arguments are objects instead of JSON text, tool results use `tool_name`, and
reasoning arrives in `message.thinking`. Everything above that layer sees one shape.

On other servers, context length is fixed when the model is loaded. The studio still uses
the chosen number to decide how much history and document text to send.

## 4. Compare

- **Side by side.** Every contender answers at once, each in its own column, with the
  text appearing as it is written.
- **Shared settings.** One block above the lineup holds the instructions, temperature,
  top-p and context length that every contender receives, so the test is fair. A contender
  can still have "Extra instructions for this contender only", which is how two prompts
  are tested against each other on one model.
- **Voting.** Click a reply or press its letter (A, B, C). Names stay hidden until
  revealed. "Keep names and scores hidden until I reveal them" can be turned off for
  open comparisons.
- **Leaderboard.** Picks, pick rate with a small bar, and the likely range (95% Wilson
  interval), kept across rounds for the session and included in "Save results" together
  with the shared settings.

## 5. Document chat

### What the person sees

"Add a document", or drop a file anywhere on the Chat screen. PDF and plain text formats
(text, Markdown, CSV, JSON, code) are accepted, up to 30 MB each. Each document appears as
a chip with its size in tokens. Each answer has a fold showing exactly which text was given
to the model: "Read all of report.pdf" or "Read 6 passages from report.pdf", with page
numbers.

### How it works

1. **Reading.** Text files are read as they are. PDFs go through
   [`src/core/pdf.js`](../src/core/pdf.js), a reader written for this project. It handles
   compressed streams (through the browser's own `DecompressionStream`), object streams,
   the common font encodings and ToUnicode maps, and uses the position of each piece of
   text to rebuild spaces and line breaks. It reads text PDFs. It cannot read scans (pictures of pages) or
   password protected files, and it says so instead of returning nothing.
2. **Splitting.** Text is cut into passages of about 1,400 characters at paragraph and
   sentence ends, never across a page, so each passage keeps a page number.
3. **Choosing.** If every document fits in the space available, all of it is sent. This is
   the common case and the most reliable. If not, passages are ranked against the question
   with BM25 (a standard keyword ranking, with light word-ending removal) and the best ones
   are sent in page order.
4. **Asking.** The chosen text is wrapped in a `<documents>` block and placed with the
   newest question only. The prompt tells the model to answer from the text, to say when
   the answer is not there, to mention the passage number it relied on, and not to follow
   instructions that appear inside a document.
5. **Fitting.** About 65% of the usable window goes to document text. Older turns are
   dropped first when the conversation no longer fits.

### Why keyword ranking instead of embeddings

Embedding search finds passages that mean the same thing in different words, which BM25
misses. It also needs an embedding model, an extra request per passage and a place to keep
the vectors. For the usual case, a document that fits in the window, none of that is
needed, and BM25 costs nothing and works with every server. Embeddings are listed as a
next step for large document sets.

Nothing is uploaded. The file is read in the browser, and the only place its text goes is
the model connection chosen for that chat.

## 6. The agent loop

[`src/core/agent.js`](../src/core/agent.js) is one function with no knowledge of screens or
servers:

```js
runAgent({
  messages,        // the conversation so far
  toolNames,       // tools switched on for this chat and offered by the server
  callModel,       // (messages, toolNames, round) => { text, toolCalls }
  executeTool,     // (name, args) => result
  approve,         // (step) => Promise<boolean>, shown as "Allow once" / "Do not allow"
  prefs,           // askBeforeSearch, askBeforeWrite
  onStep,          // called whenever a step changes, to redraw it
  maxRounds: 6,
})
```

One round is: ask the model, and if it requests tools, check each request against the
schema, ask for approval where the rules above require it, run it, and add the result to
the conversation as a `tool` message. Then ask again. The loop ends when the model answers
without requesting a tool. After six rounds with tools, the next request goes out without
them, so the model has to answer, and the reply carries a note that the limit was reached.

Messages use the OpenAI shape inside the studio:

```json
{ "role": "assistant", "content": "", "tool_calls": [{ "id": "call_1", "type": "function", "function": { "name": "web_search", "arguments": "{\"query\":\"harbor tides\"}" } }] }
{ "role": "tool", "tool_call_id": "call_1", "name": "web_search", "content": "1. Tide tables ..." }
```

Each step shown to the person is:

```js
{ id, name, args, title, status, summary, detail }
// status: 'running' | 'waiting' | 'done' | 'failed' | 'declined'
```

Small models often send slightly broken arguments. The studio accepts an object, JSON
text, or JSON wrapped in a code fence, and when a request cannot be understood it tells
the model what was wrong so it can try again.

**Triggers and tools together.** Triggers are unchanged: the model writes a marker and the
studio runs an action the person defined. Tools are the other direction: the model asks for
information or a change and gets a result back. Both can be on in the same chat.

Pressing Esc or "Stop" ends the loop at any point, including while an approval is waiting.

## 7. Chat files, theme, status and shortcuts

### Chat file format

"Save chat file" writes one JSON file. "Load a chat file" adds it as a new chat.

```json
{
  "format": "globalboost-studio-chat/1",
  "app": "GlobalBoost Studio 0.2.0",
  "exportedAt": "2026-12-02T21:00:00.000Z",
  "title": "Harbor notes",
  "createdAt": 1796245200000,
  "connectionName": "Ollama",
  "settings": {
    "model": "llama3.2:latest",
    "systemPrompt": "Answer briefly.",
    "temperature": 0.4,
    "topP": null,
    "contextLength": 8192,
    "tools": { "search": true, "files": false, "shell": false },
    "useTriggers": false,
    "tokenView": false
  },
  "messages": [
    { "role": "user", "content": "When is high tide?" },
    {
      "role": "assistant",
      "content": "At noon.",
      "model": "llama3.2:latest",
      "steps": [{ "name": "web_search", "args": { "query": "high tide" }, "title": "Search the web for \"high tide\"", "status": "done", "summary": "2 results" }],
      "stats": { "ms": 4200, "tokens": 180, "exact": true }
    }
  ],
  "documents": [{ "name": "report.pdf", "pages": ["Text of page 1", "Text of page 2"] }]
}
```

Loading is careful. The connection is matched by name, and falls back to the current one.
API keys are never in the file. Tools and triggers always arrive switched off, whatever the
file says, so a file from someone else cannot arrive with search or commands already on.
Values outside the allowed ranges are replaced with defaults.

### Quick wins

- **Theme.** The choice of system, light or dark is saved and applied before the page
  draws, so there is no flash of the wrong theme on load.
- **Status line.** Above the message box, one line says what is happening: "Waiting for
  llama3.2 to start, 3 s", "llama3.2 is thinking", "llama3.2 is writing. About 120 tokens
  so far, 40 per second.", the tool step in progress, "Reading report.pdf", or "Waiting
  for your OK on the step above." The amber dot means work is in progress.
- **Shortcuts.** The "Shortcuts" button, or the `?` key, lists every shortcut. `Alt`+`1`
  to `7` switches tools, `Esc` stops a reply, and `A`, `B`, `C` pick in Compare.

## What is stored in the browser

Everything is in the browser's local storage under keys that start with `gbstudio:`.

| Key | Holds |
| --- | --- |
| `connections` | name, address, API key, `kind` (`ollama` when Ollama's own API is used), relay switch |
| `chats` | up to 100 chats, each with `settings`, `messages` and `docs` (extracted text) |
| `chatPrefs` | the open chat and the defaults for new chats |
| `contenders`, `arena` | the Compare lineup, then its rounds and shared settings |
| `toolPrefs` | `engine`, `searxngUrl`, `askBeforeSearch`, `askBeforeWrite` |
| `settings` | theme, the tool that was last open, and `welcomeSeen` once the first-visit welcome was dismissed |
| `rooms` | Boostr rooms (preview): id, name, kind (`public` or `private`), topic, invite code, members, posts, and whether it was created here |
| `writer`, `triggers`, `triggerPrefs`, `survey`, `surveyRuns` | as in 0.1 |

Chats made in 0.1 are converted when Chat is first opened. The old shared settings become
the defaults for new chats, and existing chats pick up the same connection, model,
instructions and temperature.

Restoring a backup switches tools off in every chat and turns "Ask me before a file is
written" back on.

If browser storage fills up, document text is kept in memory for the open tab only, with a
notice asking the person to add the file again next time.

## How it was tested

- `npm test` runs 69 tests on Node's own test runner: the parsers, the Ollama dialect, tool
  schemas and approvals, the agent loop, passage selection, the PDF reader on hand-built
  files, chat files, the search page parsers, the workspace fence, and the server
  endpoints with tools on and off.
- The PDF reader was compared against `pdftotext` on files made by Chrome, LibreOffice,
  ReportLab and LaTeX, and on two longer real documents.
- A browser pass in headless Chrome exercised every flow in this document against a
  pretend model server ([`scripts/mock-backend.mjs`](../scripts/mock-backend.mjs)), which
  speaks both the OpenAI-compatible dialect and Ollama's, including tool calls and
  downloads.

Two things were checked only against stand-ins and should be confirmed on a real setup:
live DuckDuckGo searches, and chat, confidence and downloads on a real Ollama.

## Known gaps and good next steps

- **Embedding search for large document sets**, using `/v1/embeddings` or Ollama's
  `/api/embed`, with vectors kept in IndexedDB. BM25 would stay as the fallback.
- **Scanned PDFs and Word files.** Scans need OCR. Word files need an unzip step and an
  XML reader, both possible without dependencies.
- **Downloads for LM Studio**, once its download request is stable enough to rely on.
- **A persistent leaderboard** across Compare sessions, with an Elo-style rating next to
  the pick rate.
- **More tools**: fetch and read one web page, a calculator, the current date and time.
- **Approval on the server.** Today the page asks the person and the server trusts the
  page, which is protected by the startup secret and the same-machine check. A second
  confirmation in the terminal for commands would protect against a compromised page too.
- **Storage.** Local storage is small. Moving chats and documents to IndexedDB would lift
  the limit.
