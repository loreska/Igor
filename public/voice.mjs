export function createSpeechPace() {
  let anchor;
  let sample;
  let rate = 0;
  let velocity = 0;

  return {
    reset() {
      anchor = sample = undefined;
      rate = velocity = 0;
    },
    confirm(position, time, lineHeight) {
      if (!anchor || time - anchor.time > 1.5) {
        sample = {position, time};
        rate = lineHeight * 0.55;
      } else if (position > sample.position && time - sample.time >= 0.22) {
        const measured = (position - sample.position) / (time - sample.time);
        rate += (Math.min(lineHeight * 2.4, measured) - rate) * 0.32;
        sample = {position, time};
      }
      anchor = {position, time};
    },
    step(offset, time, dt, lineHeight, viewportHeight) {
      if (!anchor) return 0;
      const age = Math.max(0, time - anchor.time);
      // Keep the last confirmed words above the guide so the next lines are visible.
      const readingLead = Math.min(lineHeight * 0.95, viewportHeight * 0.17);
      const maxLead = Math.min(readingLead + lineHeight * 0.6, viewportHeight * 0.26);
      const remaining = Math.max(0, anchor.position + maxLead - offset);
      const projected = anchor.position + Math.min(maxLead, readingLead + rate * (age + 0.35));
      const confidence = Math.max(0, Math.min(1, (1.4 - age) / 0.8));
      const desired = Math.min(lineHeight * 2.4, Math.max(0,
        rate * confidence + (projected - offset) * 2.2));
      velocity += ((age < 1.4 ? desired : 0) - velocity) * (1 - Math.exp(-dt * 5));
      if (remaining === 0 || (age >= 1.4 && velocity < 0.5)) {
        velocity = 0;
        return 0;
      }
      return Math.min(remaining, velocity * dt);
    }
  };
}

const words = text => [...text.matchAll(/[\p{L}\p{N}\p{M}]+/gu)];
const normalize = word => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function matchSpeech(script, heard, cursor) {
  const spoken = words(heard).slice(-8).map(match => normalize(match[0]));
  const start = Math.max(0, cursor - 8);
  const end = Math.min(script.length, cursor + 120);
  for (let size = spoken.length; size >= 2; size--) {
    const suffix = spoken.slice(-size);
    const candidates = [];
    for (let i = start; i + size <= end; i++) {
      const minimum = i <= cursor + 5 ? 2 : i <= cursor + 24 ? 3 : 5;
      if (size >= minimum && suffix.every((word, j) => word === script[i + j])) {
        candidates.push(i + size - 1);
      }
    }
    if (candidates.length === 1 && candidates[0] > cursor) return candidates[0];
    if (candidates.length) return cursor;
  }
  return cursor;
}

export function createVoice(copy, viewport, advance, report, canAdvance, isMirrored = () => document.querySelector("#mirrorY").checked, heard = () => {}) {
  let recognition;
  let retry;
  let cursor = 0;
  let entries = [];
  let script = [];

  function position(index) {
    const {node, start, end} = entries[index];
    const range = document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    return range.getBoundingClientRect();
  }

  function stop() {
    clearTimeout(retry);
    const previous = recognition;
    recognition = undefined;
    previous?.abort();
  }

  function start(lang) {
    stop();
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) return report('unsupported');
    refreshScript();
    if (!entries.length) return report('empty');
    beginRecognition(Speech, lang);
  }

  function refreshScript() {
    entries = [];
    const walker = document.createTreeWalker(copy, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (const match of words(node.data)) {
        entries.push({node, start:match.index, end:match.index + match[0].length});
      }
    }
    script = entries.map(({node, start, end}) => normalize(node.data.slice(start, end)));
    align();
  }

  function beginRecognition(Speech, lang) {
    let networkRetries = 0;
    const engine = recognition = new Speech();
    engine.lang = lang;
    engine.continuous = true;
    engine.interimResults = true;
    engine.onstart = () => { if (recognition === engine) report("listening"); };
    engine.onresult = event => {
      if (recognition !== engine) return;
      networkRetries = 0;
      heard();
      if (!canAdvance()) return;
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const next = matchSpeech(script, event.results[i][0].transcript, cursor);
        if (next <= cursor) continue;
        cursor = next;
        const rect = position(cursor);
        const box = viewport.getBoundingClientRect();
        advance((rect.top + rect.height / 2 - box.top - box.height / 2) * (isMirrored() ? -1 : 1), rect);
      }
    };
    engine.onerror = event => {
      if (recognition !== engine || event.error === "no-speech") return;
      if (event.error === 'network' && networkRetries < 3) {
        networkRetries++;
        report('reconnecting');
        return;
      }
      stop();
      report(event.error === "not-allowed" ? "denied" : "error");
    };
    function listen() {
      if (recognition !== engine) return;
      try { engine.start(); }
      catch { stop(); report("error"); }
    }
    engine.onend = () => { if (recognition === engine) retry = setTimeout(listen, networkRetries ? networkRetries * 1000 : 350); };
    listen();
  }

  function align() {
    if (!entries.length) return;
    const box = viewport.getBoundingClientRect();
    const line = box.top + box.height / 2;
    const mirrored = isMirrored();
    let low = 0, high = entries.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const rect = position(mid);
      if ((rect.top + rect.height / 2 - line) * (mirrored ? -1 : 1) < -rect.height / 2) low = mid + 1;
      else high = mid;
    }
    cursor = low - 1;
  }
  return {start, stop, align, refreshScript};
}
