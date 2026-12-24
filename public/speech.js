// Browser text-to-speech with a French voice.
const synth = window.speechSynthesis;

// Apple's novelty-sounding voices, offered in every language: list them last.
const ROBOTIC = /^(eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|jacques)\b/i;

export function frenchVoices() {
  if (!synth) return [];
  const rank = (v) => (ROBOTIC.test(v.name) ? 2 : /premium|enhanced|amélioré/i.test(v.name + v.voiceURI) ? 0 : 1);
  return synth.getVoices()
    .filter((v) => /^fr\b/i.test(v.lang.replace('_', '-')))
    .map((v) => ({
      uri: v.voiceURI, name: v.name, rank: rank(v),
      region: /FR$/i.test(v.lang) ? 'FR' : /CA$/i.test(v.lang) ? 'CA' : '',
    }))
    .sort((a, b) => (b.region === 'FR') - (a.region === 'FR') || a.rank - b.rank || a.name.localeCompare(b.name));
}

export function onVoicesChanged(fn) {
  synth?.addEventListener?.('voiceschanged', fn);
  // Safari sometimes fills the list late without firing the event.
  setTimeout(fn, 500);
  setTimeout(fn, 2000);
}

let finish = null; // settles the current utterance's promise

export function cancel() {
  finish?.(false);
  if (synth?.speaking || synth?.pending) synth.cancel();
}

/** Speaks text. Resolves true when it finished, false if stopped or failed. */
export async function say(text, { uri, rate }) {
  if (!synth) return false;
  if (synth.speaking || synth.pending) {
    cancel();
    // Safari drops an utterance queued in the same tick as a cancel.
    await new Promise((r) => setTimeout(r, 80));
  }
  return new Promise((resolve) => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR';
    const voice = synth.getVoices().find((v) => v.voiceURI === uri);
    if (voice) { u.voice = voice; u.lang = voice.lang; }
    u.rate = rate;

    let started = false;
    let quiet = 0;
    const done = (ok) => {
      if (finish !== done) return;
      finish = null;
      clearInterval(watchdog);
      resolve(ok);
    };
    finish?.(false);
    finish = done; // also keeps `u` alive; Safari can lose events for a collected utterance
    u.onstart = () => { started = true; };
    u.onend = () => done(true);
    u.onerror = () => done(false);
    // Safari occasionally never fires onend, so also watch for silence.
    const watchdog = setInterval(() => {
      if (synth.speaking) { started = true; quiet = 0; } else if (++quiet >= (started ? 3 : 12)) done(started && !!u);
    }, 250);
    synth.speak(u);
  });
}
