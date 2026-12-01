// Runs the action attached to a trigger. Every action here was set up by the person using
// the studio. A model can only decide when one fires, never what it does.

import { toast } from './shared.js';

const SANDBOX_LIFETIME_MS = 30000;
const SANDBOX_READY = 'gbstudio-sandbox-ready';

/**
 * @param {object} app
 * @param {object} trigger
 * @param {{test?: boolean}} [context]
 */
export function runAction(app, trigger, { test = false } = {}) {
  const action = trigger.action ?? {};
  app.activity.unshift({ time: Date.now(), name: trigger.name, slug: trigger.slug, type: action.type, test });
  app.activity.length = Math.min(app.activity.length, 50);

  try {
    switch (action.type) {
      case 'notify':
        toast(action.message?.trim() || `${trigger.name} fired`, 'trigger');
        break;
      case 'tint':
        setRoomTint(action.color || '#f2a531');
        break;
      case 'sound':
        chime();
        break;
      case 'speak':
        speak(action.message?.trim() || trigger.name);
        break;
      case 'webhook':
        callAddress(action, trigger);
        break;
      case 'script':
        if (!app.store.get('triggerPrefs').allowScripts) {
          toast('This trigger runs a script, and scripts are switched off. Turn them on under Triggers.', 'error');
          break;
        }
        runSandboxed(action.code ?? '', { trigger: trigger.slug, name: trigger.name, time: new Date().toISOString() });
        break;
      default:
        toast(`${trigger.name} fired`, 'trigger');
    }
  } catch (error) {
    toast(`The action for "${trigger.name}" failed: ${error.message}`, 'error');
  }
}

/** Wash the workspace in a color. Pass null to clear it. */
export function setRoomTint(color) {
  const root = document.documentElement;
  if (color && /^#[0-9a-f]{6}$/i.test(color)) root.style.setProperty('--room-tint', color);
  else root.style.removeProperty('--room-tint');
}

let audioContext;
function chime() {
  const Ctor = window.AudioContext ?? window.webkitAudioContext;
  if (!Ctor) return;
  audioContext ??= new Ctor();
  const now = audioContext.currentTime;
  for (const [offset, frequency] of [[0, 659.25], [0.14, 987.77]]) {
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, now + offset);
    gain.gain.exponentialRampToValueAtTime(0.18, now + offset + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + 0.6);
    oscillator.connect(gain).connect(audioContext.destination);
    oscillator.start(now + offset);
    oscillator.stop(now + offset + 0.65);
  }
}

function speak(message) {
  if (!('speechSynthesis' in window)) throw new Error('this browser cannot speak text');
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(message));
}

function callAddress(action, trigger) {
  let url;
  try {
    url = new URL(action.url);
  } catch {
    throw new Error('the address is not valid');
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error('the address must start with http:// or https://');
  const post = action.method === 'POST';
  // no-cors lets the request reach simple devices that do not answer browser preflight checks.
  fetch(url, {
    method: post ? 'POST' : 'GET',
    mode: 'no-cors',
    body: post ? JSON.stringify({ trigger: trigger.slug, name: trigger.name, time: new Date().toISOString() }) : undefined,
  }).catch(() => toast(`Could not reach ${url.host} for "${trigger.name}".`, 'error'));
}

/**
 * Run a person's own script inside an isolated frame. The frame has a separate origin, so the
 * script cannot read chats, settings or API keys. It can still make network requests, which
 * is the point: that is how it reaches a lamp, a webhook or a home server.
 */
function runSandboxed(code, event) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.display = 'none';
  // The frame says when it is listening, and only then is the script handed over. Waiting for
  // the frame's load event instead is unreliable: browsers can fire it for the blank page
  // that exists before the real content arrives.
  frame.srcdoc =
    '<!doctype html><script>let ran = false; addEventListener("message", async (m) => {' +
    'if (ran || m.source !== parent) return; ran = true;' +
    'try { await new Function("event", "return (async () => {" + m.data.code + "\\n})()")(m.data.event); }' +
    'catch (e) { console.error("Trigger script failed:", e); }' +
    '}); parent.postMessage("' + SANDBOX_READY + '", "*");<\/script>';

  const onReady = (message) => {
    if (message.source !== frame.contentWindow || message.data !== SANDBOX_READY) return;
    window.removeEventListener('message', onReady);
    frame.contentWindow.postMessage({ code, event }, '*');
  };
  window.addEventListener('message', onReady);
  document.body.appendChild(frame);
  setTimeout(() => {
    window.removeEventListener('message', onReady);
    frame.remove();
  }, SANDBOX_LIFETIME_MS);
}
