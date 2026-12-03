// A short list of models to suggest to someone starting out with Ollama.
//
// This is a judgment call, and the library changes quickly. Last reviewed December 2026.
// To change the list, edit this file: `name` is what follows "ollama pull", `size` is the
// approximate download, and `note` is one plain sentence about what it is good for.
// The full library is at https://ollama.com/library

export const RECOMMENDED_MODELS = [
  { name: 'llama3.2', size: 'about 2 GB', memory: '8 GB of memory', note: 'Small and quick. Runs on most laptops and can use tools.' },
  { name: 'llama3.1:8b', size: 'about 5 GB', memory: '8 to 16 GB', note: 'A dependable all-rounder and the most widely used model for tool calling.' },
  { name: 'qwen2.5:7b', size: 'about 5 GB', memory: '8 to 16 GB', note: 'Follows instructions closely and makes clean tool calls.' },
  { name: 'gemma4:e4b', size: 'about 7 GB', memory: '16 GB', note: 'A newer model that reads images as well as text and can use tools.' },
  { name: 'gpt-oss:20b', size: 'about 14 GB', memory: '16 GB or more', note: 'Stronger reasoning, for machines with more memory.' },
];
