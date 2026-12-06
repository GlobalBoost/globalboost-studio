# Changelog

## 0.2.1

The studio now looks like the rest of GlobalBoost. Nothing about how it works has changed,
and nothing new is loaded from the network.

- The colors match GlobalBoost.ai: ink and fog neutrals with one amber accent for the
  primary action, the open tool, and a model that is writing. In light mode the strong
  control color is ink; in dark mode it is amber, so contrast holds either way
- The wordmark, the big letters in Compare, the scoreboard and the headings use the same
  heavy, tight sans as the website, from the fonts already on your device. The writing
  page keeps its serif
- Links are ink with an amber underline, as on the website
- Two small links at the bottom of the tool rail go to GlobalBoost.ai and to the source on
  GitHub. They open in a new tab and send no referrer
- The icon is now the ink square with the amber bar
- All ten screenshots in the README regenerated in the new look

## 0.2.0

Tools, documents and a much easier start. Chats and settings from 0.1 carry over.

**Tools and web search**

- A model can search the web, list, read and write text files in one workspace folder, and
  run commands, when you switch those on for a chat. Needs the local server and a model
  that supports tool calling
- Web search through DuckDuckGo with no setup, or through your own SearxNG address
- Writing a file asks first by default. Every command asks, always. Commands are available
  only when the server is started with `--allow-shell`
- Replies show each step the model took, with the pages a search found
- New server options: `--workspace`, `--allow-shell`, `--no-search`, `--no-files`,
  `--search-agent`

**Documents**

- Attach or drop a PDF or text file in Chat and ask about it. Nothing is uploaded
- Short documents are sent whole. Long ones are searched for the passages that match the
  question
- Each answer shows exactly which text the model was given, with page numbers
- A PDF text reader written for this project, with no dependencies

**Models and connections**

- Connections finds model servers running on your computer and adds one with a click
- Installed models are listed with their sizes
- Ollama: suggested models with one-click download and progress, or a copied
  `ollama pull` command. Model menus update by themselves when a download finishes
- Optional use of Ollama's own API, which makes context length and word-by-word confidence
  work with Ollama
- The model menu is now a real list of every installed model. In 0.1 it could look as if
  only one model was available

**Chat**

- Instructions, temperature, top-p and context length are kept per chat, with the three
  dials always in view
- A status line says what the model is doing, and each reply shows tokens and speed
- Save a chat as a file with every message, the model name and all settings, and load it
  again
- Esc stops a reply

**Compare**

- Shared instructions, temperature, top-p and context length for every contender
- Pick with the A, B, C keys
- Pick-rate bars on the scoreboard, and an option to compare with names shown

**Everywhere**

- A list of keyboard shortcuts on the `?` key and in the side rail, and Alt+1 to 6 to
  switch tools
- The theme choice is applied before the page draws, so there is no flash on load

## 0.1.0

First release.

- Chat with streaming replies, reasoning folds, Markdown, and optional word-by-word confidence
- Compare: blind rounds with shuffled anonymous replies and a scoreboard with Wilson intervals
- Write: two suggestions for the next paragraph, keyboard picking, undo, automatic fallback
  from raw continuation to chat instructions
- Maps: yes or no surveys across 175 places with SVG, PNG and CSV export
- Triggers: notices, room color, chime, speech, web calls and sandboxed scripts
- Connections for any OpenAI-compatible server, with backup, restore and erase
- Built-in demo model so every tool works before a real model is connected
- Local server with a guarded relay for servers that refuse browser requests
- Single-file version in `dist/`
