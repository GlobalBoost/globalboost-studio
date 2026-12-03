// Tools are actions a model can ask the studio to carry out: search the web, look at files
// in one folder, or run a command. The model only asks. The studio decides, the local
// server does the work, and anything that changes something waits for the person's OK.
//
// The definitions use the JSON function format that OpenAI-compatible servers and Ollama
// both accept.

const fn = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const PATH = { type: 'string', description: 'File path inside the workspace folder, for example notes/todo.txt' };

/**
 * Every tool the studio knows.
 *   group:    which switch turns it on (search, files, shell)
 *   approval: 'auto' runs without asking, 'setting' follows the person's preference,
 *             'always' asks every single time and cannot be changed
 */
export const TOOL_DEFS = {
  web_search: {
    group: 'search',
    approval: 'setting',
    schema: fn(
      'web_search',
      'Search the web. Returns a numbered list of results, each with a title, an address and a short excerpt. Use it for recent events, or for facts you are not sure about.',
      { query: { type: 'string', description: 'The search terms' } },
      ['query'],
    ),
  },
  list_files: {
    group: 'files',
    approval: 'auto',
    schema: fn('list_files', 'List the files in the workspace folder, or in one of its sub-folders.', { path: { type: 'string', description: 'Sub-folder to list. Leave out for the top level.' } }, []),
  },
  read_file: {
    group: 'files',
    approval: 'auto',
    schema: fn('read_file', 'Read a text file from the workspace folder.', { path: PATH }, ['path']),
  },
  write_file: {
    group: 'files',
    approval: 'setting',
    schema: fn('write_file', 'Create a text file in the workspace folder, or replace one that exists.', { path: PATH, content: { type: 'string', description: 'The full new content of the file' } }, ['path', 'content']),
  },
  run_command: {
    group: 'shell',
    approval: 'always',
    schema: fn('run_command', 'Run a shell command in the workspace folder and get back what it printed. The person approves or refuses each command.', { command: { type: 'string', description: 'The command line to run' } }, ['command']),
  },
};

export const TOOL_GROUPS = ['search', 'files', 'shell'];

/**
 * Names of the tools that are both switched on for this chat and offered by the server.
 * @param {{search?: boolean, files?: boolean, shell?: boolean}} wanted switches for the chat
 * @param {{search?: boolean, files?: boolean, shell?: boolean}|null} offered what the local server can do
 */
export function activeTools(wanted, offered) {
  if (!wanted || !offered) return [];
  return Object.entries(TOOL_DEFS)
    .filter(([, def]) => wanted[def.group] && offered[def.group])
    .map(([name]) => name);
}

export const toolSchemas = (names) => names.map((name) => TOOL_DEFS[name].schema);

/** Must the person approve this call before it runs? */
export function needsApproval(name, prefs = {}) {
  const def = TOOL_DEFS[name];
  if (!def || def.approval === 'always') return true;
  if (def.approval === 'auto') return false;
  if (name === 'web_search') return Boolean(prefs.askBeforeSearch);
  if (name === 'write_file') return prefs.askBeforeWrite !== false;
  return true;
}

/**
 * Models send arguments as JSON text, and small models make small mistakes. Accept an
 * object, plain JSON, or JSON wrapped in a code fence.
 * @returns {{ok: true, args: object} | {ok: false, error: string}}
 */
export function parseToolArguments(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return { ok: true, args: raw };
  const text = String(raw ?? '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  if (!text) return { ok: true, args: {} };
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return { ok: true, args: parsed };
  } catch {
    // Fall through to the error below.
  }
  return { ok: false, error: 'The arguments were not a valid JSON object.' };
}

/** Check a call against its definition. Returns a message for the model, or null if fine. */
export function validateCall(name, args) {
  const def = TOOL_DEFS[name];
  if (!def) return `There is no tool named "${name}".`;
  const { properties, required } = def.schema.function.parameters;
  for (const key of required) {
    if (typeof args[key] !== 'string' || (key !== 'content' && !args[key].trim())) return `The "${key}" argument is required and must be text.`;
  }
  for (const [key, value] of Object.entries(args)) {
    if (key in properties && value != null && typeof value !== 'string') return `The "${key}" argument must be text.`;
  }
  return null;
}

/** One line, in plain words, saying what a call will do. Shown to the person. */
export function describeCall(name, args = {}) {
  switch (name) {
    case 'web_search':
      return `Search the web for "${args.query ?? ''}"`;
    case 'list_files':
      return args.path ? `List the files in ${args.path}` : 'List the files in the workspace folder';
    case 'read_file':
      return `Read the file ${args.path ?? ''}`;
    case 'write_file':
      return `Write the file ${args.path ?? ''} (${String(args.content ?? '').length} characters)`;
    case 'run_command':
      return `Run the command: ${args.command ?? ''}`;
    default:
      return `Use the tool ${name}`;
  }
}

const MAX_RESULT_CHARS = 6000;

const clip = (text, limit = MAX_RESULT_CHARS) => (text.length > limit ? text.slice(0, limit) + `\n[cut: ${text.length - limit} more characters]` : text);

/** Turn a tool's result into the text handed back to the model. */
export function resultForModel(name, result) {
  switch (name) {
    case 'web_search': {
      if (!result.results?.length) return 'The search returned no results.';
      return clip(result.results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join('\n'));
    }
    case 'list_files':
      return result.files?.length ? clip(result.files.map((f) => (f.kind === 'folder' ? `${f.path}/` : `${f.path} (${f.bytes} bytes)`)).join('\n')) : 'The folder is empty.';
    case 'read_file':
      return clip(result.content ?? '');
    case 'write_file':
      return `Saved ${result.path} (${result.bytes} bytes).`;
    case 'run_command': {
      const parts = [`Exit code: ${result.timedOut ? 'none, the command was stopped after the time limit' : result.exitCode}`];
      if (result.stdout) parts.push(`Output:\n${result.stdout}`);
      if (result.stderr) parts.push(`Errors:\n${result.stderr}`);
      return clip(parts.join('\n'));
    }
    default:
      return clip(JSON.stringify(result));
  }
}

/** A few words for the person about how a call went. */
export function summarizeResult(name, result) {
  switch (name) {
    case 'web_search':
      return `${result.results?.length ?? 0} ${result.results?.length === 1 ? 'result' : 'results'}`;
    case 'list_files':
      return `${result.files?.length ?? 0} ${result.files?.length === 1 ? 'entry' : 'entries'}`;
    case 'read_file':
      return `${(result.content ?? '').length} characters`;
    case 'write_file':
      return `saved, ${result.bytes} bytes`;
    case 'run_command':
      return result.timedOut ? 'stopped after the time limit' : `exit code ${result.exitCode}`;
    default:
      return 'done';
  }
}
