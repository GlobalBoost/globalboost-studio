// The loop that lets a model use tools: ask the model, carry out any tools it asks for,
// hand back the results, and ask again, until it answers in plain text.
//
// This file knows nothing about the network or the screen. The caller supplies functions
// for talking to the model, running a tool and asking the person, which keeps it testable.

import { describeCall, needsApproval, parseToolArguments, resultForModel, summarizeResult, validateCall } from './tools.js';
import { isAbort } from './util.js';

export const DEFAULT_MAX_ROUNDS = 6;

/**
 * @param {object} options
 * @param {object[]} options.messages conversation so far, OpenAI-shaped
 * @param {string[]} options.toolNames tools the model may use this turn
 * @param {(messages: object[], toolNames: string[], round: number) => Promise<{text: string, toolCalls?: {id?: string, name: string, arguments: string}[]}>} options.callModel
 * @param {(name: string, args: object) => Promise<object>} options.executeTool does the work, returns the tool's result
 * @param {(step: object) => Promise<boolean>} [options.approve] asks the person; resolve true to allow
 * @param {object} [options.prefs] approval preferences, see needsApproval
 * @param {(step: object) => void} [options.onStep] called whenever a step starts or changes
 * @param {number} [options.maxRounds] how many times tools may be used before the model must answer
 * @returns {Promise<{reply: object, steps: object[], hitLimit: boolean}>}
 */
export async function runAgent({ messages, toolNames, callModel, executeTool, approve, prefs, onStep, maxRounds = DEFAULT_MAX_ROUNDS }) {
  const working = messages.slice();
  const steps = [];
  let hitLimit = false;

  for (let round = 0; ; round++) {
    // On the last allowed round the tools are withheld, so the model has to answer.
    const offered = round < maxRounds ? toolNames : [];
    const reply = await callModel(working, offered, round);
    const calls = (reply.toolCalls ?? []).filter((call) => call?.name);
    if (!calls.length) return { reply, steps, hitLimit };
    if (!offered.length) {
      hitLimit = true;
      return { reply, steps, hitLimit };
    }

    const named = calls.map((call, i) => ({ ...call, id: call.id || `call_${round}_${i}` }));
    working.push({
      role: 'assistant',
      content: reply.text ?? '',
      tool_calls: named.map((call) => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments ?? '{}' } })),
    });

    for (const call of named) {
      const step = { id: call.id, name: call.name, args: {}, title: '', status: 'running', summary: '', detail: null };
      steps.push(step);
      let content;

      const parsed = parseToolArguments(call.arguments);
      const problem = !toolNames.includes(call.name) ? `There is no tool named "${call.name}".` : parsed.ok ? validateCall(call.name, parsed.args) : parsed.error;

      if (problem) {
        step.title = `Tried to use ${call.name}`;
        step.status = 'failed';
        step.summary = problem;
        content = `Error: ${problem}`;
      } else {
        step.args = parsed.args;
        step.title = describeCall(call.name, parsed.args);
        let allowed = true;
        if (needsApproval(call.name, prefs)) {
          step.status = 'waiting';
          onStep?.(step);
          allowed = approve ? await approve(step) : false;
        }
        if (!allowed) {
          step.status = 'declined';
          step.summary = 'not allowed';
          content = 'The person did not allow this action. Do not try it again unless they ask.';
        } else {
          step.status = 'running';
          onStep?.(step);
          try {
            const result = await executeTool(call.name, parsed.args);
            step.status = 'done';
            step.summary = summarizeResult(call.name, result);
            step.detail = result;
            content = resultForModel(call.name, result);
          } catch (error) {
            if (isAbort(error)) throw error;
            step.status = 'failed';
            step.summary = error.message;
            content = `Error: ${error.message}`;
          }
        }
      }
      onStep?.(step);
      working.push({ role: 'tool', tool_call_id: call.id, name: call.name, content });
    }
  }
}
