// bonneteer.mjs - bonneteer for any web page: the 3D stage, and the parser on its own.
//
// Needs, next to it: viewer.mjs + viewer.wasm (the stage) and/or emote.mjs + emote.wasm (the
// parser), as built by web/build.sh. Both are self-contained (the vocabulary and the characters are
// inside), run in the page, and make no network calls of their own.
//
// The stage: a room with furniture and up to six people, acting out each message on a <canvas>.
// stage.scene("bedroom") or stage.scene("outside") (a meadow with a tree, by a lake) moves it
// somewhere else; "room" is the stone room it starts in.
//
//   import { createStage } from "./bonneteer.mjs";
//   const stage = await createStage(document.querySelector("canvas"));
//   stage.setup([
//     { name: "Ada", pronoun: "she", player: true },        // the one "you" means in narration
//     { name: "Brann", pronoun: "he", aliases: ["the smith"] },
//     { name: "Corin", pronoun: "they", body: "mira" },      // a saved body: "you", "william" or "mira"
//     { name: "Dagny", pronoun: "she", look: "seed=7;race=elf;outfit=mage" },   // or a generated one
//   ]);
//   stage.play('*Brann waves at you.* "Morning!"', "Brann");   // queued: one message after another
//   stage.play("*Ada sits on the bench.*", "narrator");         // anyone not set up is a narrator
//
// Everyone babbles their words in a voice of their own (and the narrator tells descriptions in a
// low one), through Web Audio; browsers only let it start once the page has been clicked or typed
// in. stage.volume = 0 silences it. stage.restore(messages) catches the room up with a
// conversation at once, unseen: after a reload, or to go back before a message and play another.
//
// When a message plays wrong, whoever is watching can put it right by hand:
//
//   stage.direct("Brann sits on the bench next to you.")   // -> { commands: 2, unknown: 0 }
//   stage.resetPoses()                                      // everyone stands up where they are
//
// Generated characters: a look is a description, "key=value" pairs ("seed=7;race=elf;height=1.7;
// hair=#f0cc78;outfit=mage;..."); "seed=N" alone is a whole person, and stage.chargen lists every
// field for an editor (schema), fills a look out in full (read), changes race or outfit keeping
// what was changed by hand (restyle), puts it in plain English (describe) and shows one look alone
// while it's edited (stage.preview).
// Without a look or a body, a person gets one made from their name (defaultLook).
//
// The parser alone, for a page with its own way of moving characters:
//
//   import { createParser } from "./bonneteer.mjs";
//   const parser = await createParser();
//   parser.parse([{ speaker: "Brann", text: "*waves at Ada*" }], people)
//     -> [{ speaker, text, script: { commands: [...] } }]   (docs/COMMANDS.md has the fields)
//
// Only one stage can run in a page (it's a single WebAssembly program with one canvas).

const HERE = new URL(".", import.meta.url);
export const BODIES = ["you", "william", "mira"];
/** The places the stage can be (viewer_scene): the stone room, a bedroom, and outside by a lake. */
export const SCENES = ["room", "bedroom", "outside"];

/** A look made from a name: the same name always gets the same person, of the pronoun's frame. */
export function defaultLook(name, pronoun) {
  let h = 2166136261;
  for (const ch of String(name).toLowerCase()) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  const frame = pronoun === "she" ? ";frame=fem" : pronoun === "he" ? ";frame=masc" : "";
  return `seed=${h % 1000000}${frame}`;
}

const oneLine = (s) => String(s || "").replace(/[\r\n]+/g, ";");

// "Ada Lovelace" -> "Ada_Lovelace": names and aliases travel as one word each in the setup line
const word = (s) => String(s).trim().replace(/[;=|]/g, " ").replace(/\s+/g, "_");

/** The setup line viewer_setup() and the parser take: "Ada player she; Brann he aliases=the_smith". */
export function castLine(people) {
  return people
    .filter((p) => p && String(p.name || "").trim())
    .map((p) => {
      const parts = [word(p.name)];
      if (p.player) parts.push("player");
      parts.push(["he", "she", "they"].includes(p.pronoun) ? p.pronoun : "they");
      const aliases = (p.aliases || []).map(word).filter(Boolean);
      if (aliases.length) parts.push("aliases=" + aliases.join("|"));
      if (BODIES.includes(p.body)) parts.push("body=" + p.body);
      return parts.join(" ");
    })
    .join("; ");
}

// The stage's keyboard handling (GLFW) listens on the whole window and would swallow keys such as
// Backspace and Tab typed anywhere on the page. Keys typed into the page's own text boxes are none
// of its business, so its key listeners don't hear them.
let keysGuarded = false;
function guardKeys() {
  if (keysGuarded) return;
  keysGuarded = true;
  const editable = (el) => el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
  const add = window.addEventListener.bind(window);
  window.addEventListener = (type, fn, opts) => {
    if (typeof fn === "function" && /^key/.test(type)) return add(type, (e) => (editable(e.target) ? undefined : fn(e)), opts);
    return add(type, fn, opts);
  };
}

let stageMade = false;

// viewer_play_as flags (viewer.c)
const TELL = 1, INSTANT = 2;

// The voices: the stage hands over each line's samples (Module.bonneteerVoice) and they play
// through Web Audio, one sound per bubble at a time. Browsers keep audio off until the page has
// been clicked or typed in, so it starts at the first of those.
function makeAudio(volume) {
  let ac = null, out = null;
  const playing = new Map();   // slot -> source
  let vol = Math.min(1, Math.max(0, Number(volume) || 0));
  const start = () => {
    if (!ac) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ac = new AC();
      out = ac.createGain();
      out.gain.value = vol;
      out.connect(ac.destination);
    }
    if (ac.state === "suspended") ac.resume().catch(() => {});
    return ac;
  };
  const unlock = () => start();
  for (const ev of ["pointerdown", "keydown", "touchend"]) window.addEventListener(ev, unlock, { capture: true, passive: true });
  const stop = (slot) => {
    const s = playing.get(slot);
    if (!s) return;
    playing.delete(slot);
    try { s.stop(); } catch { /* already ended */ }
  };
  return {
    get volume() { return vol; },
    setVolume(v) {
      vol = Math.min(1, Math.max(0, Number(v) || 0));
      if (out) out.gain.value = vol;
      if (vol === 0) for (const k of [...playing.keys()]) stop(k);
    },
    /** slot -1: every one; samples null: just stop */
    play(slot, samples, rate, volume) {
      if (slot < 0) { for (const k of [...playing.keys()]) stop(k); return; }
      stop(slot);
      if (!samples || !samples.length || vol === 0) return;
      const a = ac && ac.state === "running" ? ac : null;   // not before the page has been used
      if (!a) return;
      const buf = a.createBuffer(1, samples.length, rate);
      buf.copyToChannel(samples, 0);
      const src = a.createBufferSource();
      src.buffer = buf;
      const g = a.createGain();
      g.gain.value = volume;
      src.connect(g).connect(out);
      src.onended = () => { if (playing.get(slot) === src) playing.delete(slot); };
      playing.set(slot, src);
      src.start();
    },
  };
}

/**
 * Starts the stage on a canvas. Throws if the browser has no WebGL 2 or the files can't be loaded.
 * options.base: the folder viewer.mjs is in (default: this module's).
 * options.autoResize: follow the canvas's size on the page (default true).
 * options.catchUp: when messages are waiting, cut the speech of the one playing short (default
 * true; false plays every message out in full). options.catchUpLimit: seconds a message may still
 * take once another is waiting (default 8).
 * options.labels: names over the heads (default true). options.voices: voiced words (default
 * true; false: silent, at a reading pace). options.volume: 0..1 (default 1).
 */
export async function createStage(canvas, options = {}) {
  if (stageMade) throw new Error("bonneteer: only one stage per page");
  stageMade = true;
  guardKeys();
  const base = new URL(options.base || HERE, document.baseURI);
  let M;
  const audio = makeAudio(options.volume ?? 1);
  const title = document.title;   // the stage's window setup renames the page; it's not its page
  try {
    const mod = await import(new URL("viewer.mjs", base).href);
    M = await mod.default({ canvas, print: () => {}, printErr: (t) => console.warn("bonneteer:", t), bonneteerVoice: audio.play });
  } catch (e) {
    stageMade = false;
    throw e;
  } finally {
    document.title = title;
  }
  // a middle-button drag pans the camera: not the browser's autoscroll
  canvas.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  canvas.addEventListener("auxclick", (e) => { if (e.button === 1) e.preventDefault(); });
  const c = {
    setup: M.cwrap("viewer_setup", null, ["string"]),
    scene: M.cwrap("viewer_scene", "number", ["string"]),
    play: M.cwrap("viewer_play_as", null, ["string", "string", "number"]),
    option: M.cwrap("viewer_option", null, ["string", "number"]),
    reset: M.cwrap("viewer_reset", null, []),
    resetPoses: M.cwrap("viewer_reset_poses", null, []),
    direct: M.cwrap("viewer_direct", "string", ["string", "number"]),
    busy: M.cwrap("viewer_busy", "number", []),
    resize: M.cwrap("viewer_resize", null, ["number", "number"]),
    pause: M.cwrap("viewer_pause", null, ["number"]),
    hurry: M.cwrap("viewer_hurry", null, []),
    status: M.cwrap("viewer_status", "string", []),
    setupLooks: M.cwrap("viewer_setup_looks", null, ["string", "string"]),
    preview: M.cwrap("viewer_preview", null, ["string"]),
    schema: M.cwrap("viewer_chargen_schema", "string", []),
    read: M.cwrap("viewer_chargen_read", "string", ["string"]),
    restyle: M.cwrap("viewer_chargen_restyle", "string", ["string", "number", "number"]),
    summary: M.cwrap("viewer_chargen_summary", "string", ["string"]),
    describe: M.cwrap("viewer_chargen_describe", "string", ["string", "string", "string"]),
  };

  // Messages play one after another. A message keeps step with its speech, so a talky one takes as
  // long as it would to say; with options.catchUp (the default), once another message is waiting
  // the speech is cut short and the next one starts when the bodies have finished moving, or after
  // catchUpLimit seconds at most, so the stage never falls far behind a chat.
  const catchUp = options.catchUp !== false;
  const limit = (options.catchUpLimit ?? 8) * 1000;
  let queue = [];
  let timer = 0;
  let paused = false;
  let since = 0;       // when the message playing started
  const pump = () => {
    clearTimeout(timer);
    if (!queue.length || paused) return;
    if (c.busy()) {
      if (catchUp) {
        c.hurry();
        if (performance.now() - since < limit && c.busy()) { timer = setTimeout(pump, 250); return; }
      } else { timer = setTimeout(pump, 250); return; }
    }
    const m = queue.shift();
    since = performance.now();
    c.play(m.text, m.speaker || "narrator", m.flags);
    if (queue.length) timer = setTimeout(pump, 900);
  };

  // the messages waiting, played to their end at once, unseen: a direction comes after them
  const catchUpNow = () => {
    clearTimeout(timer);
    const waiting = queue;
    queue = [];
    for (const m of waiting) c.play(m.text, m.speaker, INSTANT);
  };

  const fit = () => {
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (w >= 64 && h >= 64) c.resize(w, h);
  };
  if (options.labels === false) c.option("labels", 0);
  if (options.voices === false) c.option("voices", 0);
  let observer = null;
  if (options.autoResize !== false) {
    observer = new ResizeObserver(fit);
    observer.observe(canvas);
    fit();
  }

  return {
    bodies: BODIES.slice(),
    /** Who's in the room: [{ name, pronoun: "he"|"she"|"they", player?, look? or body?, aliases? }],
     *  at most six. Everyone starts again, standing; what was queued is dropped. */
    setup(people) {
      queue = [];
      clearTimeout(timer);
      const list = people.filter((p) => p && String(p.name || "").trim());
      const looks = list.map((p) => (p.look ? oneLine(p.look) : BODIES.includes(p.body) ? "" : defaultLook(p.name, p.pronoun)));
      c.setupLooks(castLine(list), looks.join("\n"));
    },
    /** The places it can happen in: scene() takes one of these. */
    scenes: SCENES.slice(),
    /** Where it happens: "room" (the stone room it starts in), "bedroom" or "outside" (a meadow
     *  with a tree, by a lake). Everyone set up starts again there, standing; what was queued is
     *  dropped. Returns the scene it's in (an unknown name is the room). */
    scene(name) {
      queue = [];
      clearTimeout(timer);
      return SCENES[c.scene(String(name || ""))] || SCENES[0];
    },
    /** Shows one look alone in the room, the camera on it, for an editor; null goes back. */
    preview(look) { c.preview(look ? oneLine(look) : ""); },
    /** The character generator (null if this build hasn't got it). */
    chargen: (() => {
      const raw = c.schema();
      if (!raw) return null;
      const schema = JSON.parse(raw);
      const optionIndex = (key, value) => {
        const f = schema.fields.find((x) => x.key === key);
        return value == null || !f ? -1 : f.options.findIndex((o) => o.value === value);
      };
      return {
        /** { fields: [{ key, label, group, type: "float"|"bool"|"color"|"enum"|"int", min, max,
         *  options, palette, advanced, clothes }], palettes: { hair: ["#rrggbb", ...], ... } } */
        schema,
        /** A look written out in full, every field ("" if there's nothing in it). */
        read: (look) => c.read(oneLine(look)),
        /** The same person as another race and/or in another outfit (names from the schema; null
         *  keeps it), keeping what was changed by hand. */
        restyle: (look, race, outfit) => c.restyle(oneLine(look), optionIndex("race", race), optionIndex("outfit", outfit)),
        /** "Elf, 1.72 m, Mage: robe, sandals, sash" */
        summary: (look) => c.summary(oneLine(look)),
        /** The look in plain English, for a prompt or a character card: "Ada is a tall, slender elf
         *  woman (she/her) with long, flowing golden hair, ...". pronoun: "she", "he" or "they". */
        describe: (look, who, pronoun) => c.describe(oneLine(look), who || "", pronoun || ""),
        /** A new random look (of a frame: "fem", "masc" or null). */
        random: (frame) => c.read(`seed=${Math.floor(Math.random() * 1e6)}${frame ? ";frame=" + frame : ""}`),
        /** Look text as { key: value } and back. */
        parse: (look) => Object.fromEntries(oneLine(look).split(/[;,\s]+/).filter((kv) => kv.includes("=")).map((kv) => kv.split("=", 2))),
        format: (obj) => Object.entries(obj).map(([k, v]) => `${k}=${v}`).join(";"),
      };
    })(),
    /** Acts out a message, once the ones before it have played. speaker: a name from setup(), or
     *  anything else (say "narrator") for narration. options.tell: the narrator tells the
     *  descriptions in it too, not just a narrator's (a character's own prose, in a chat). */
    play(text, speaker, opts) {
      if (!text || !String(text).trim()) return;
      queue.push({ text: String(text), speaker: speaker || "narrator", flags: opts?.tell ? TELL : 0 });
      if (queue.length === 1) pump();
    },
    /** A stage direction, to put right what a message got wrong: "Mira sits next to you" ("you"
     *  is the player). It's acted out now, over whatever was playing: the line being said is cut
     *  off, what was still to come is dropped, and whoever it gives orders to does that instead.
     *  Messages still waiting are caught up with first, unseen. Nobody tells it. If none of it reads
     *  as an action or a line, nothing changes. -> { commands, unknown }: how many commands it gave
     *  and how many parts of it weren't understood. */
    direct(text) {
      catchUpNow();
      const [commands, unknown] = c.direct(String(text || ""), 0).split(" ").map(Number);
      since = performance.now();
      return { commands: commands || 0, unknown: unknown || 0 };
    },
    /** Everyone stops and stands up where they are, putting back what they held (who "she" is
     *  stays remembered). Messages still waiting are caught up with first, unseen. */
    resetPoses() {
      catchUpNow();
      c.resetPoses();
    },
    /** Catches the room up with a conversation at once, unseen and unsaid: everyone back where
     *  they started, then each of messages ([{ text, speaker }], oldest first) played to its end.
     *  An entry may instead be a direction ({ direct: "Mira sits down" }), { resetPoses: true } or
     *  { reset: true } (everyone back where they started), done where it comes. What was queued is dropped. Then play() the next one as usual. */
    restore(messages) {
      queue = [];
      clearTimeout(timer);
      c.reset();
      for (const m of messages || []) {
        if (!m) continue;
        if (m.reset) c.reset();
        else if (m.resetPoses) c.resetPoses();
        else if (m.direct && String(m.direct).trim()) c.direct(String(m.direct), INSTANT);
        else if (m.text && String(m.text).trim()) c.play(String(m.text), m.speaker || "narrator", INSTANT);
      }
    },
    /** The voices' loudness, 0..1 (0: silent). */
    get volume() { return audio.volume; },
    set volume(v) { audio.setVolume(v); },
    /** Names over the heads, or not. */
    labels(on) { c.option("labels", on ? 1 : 0); },
    /** Drops the messages still waiting (the one playing finishes). */
    clear() { queue = []; clearTimeout(timer); },
    /** Everyone back where they started, standing; the conversation so far is forgotten. */
    reset() { queue = []; clearTimeout(timer); c.reset(); },
    /** Stops drawing (a hidden stage costs nothing) or carries on. */
    pause(on) {
      paused = !!on;
      if (paused) audio.play(-1, null);
      c.pause(paused ? 1 : 0);
      if (!paused) { fit(); pump(); }
    },
    /** True while a message is being acted out or more are waiting. */
    get busy() { return queue.length > 0 || !!c.busy(); },
    /** What everyone is doing: [{ name, doing }], e.g. { name: "Ada", doing: "sitting (bench)" }. */
    status() {
      return c.status().split("\n").filter(Boolean).map((l) => {
        const i = l.indexOf(": ");
        return { name: l.slice(0, i), doing: l.slice(i + 2) };
      });
    },
    /** Sets the drawing size by hand (with autoResize: false). */
    resize(width, height) { c.resize(width, height); },
  };
}

/**
 * The parser alone. options.base: the folder emote.mjs is in. options.props: lines of
 * examples/props.txt, the things in the room it should know by name (default: none but the
 * built-in furniture words).
 */
export async function createParser(options = {}) {
  const base = new URL(options.base || HERE, document.baseURI);
  const mod = await import(new URL("emote.mjs", base).href);
  const M = await mod.default();
  const call = (name, ...args) => {
    const ptrs = args.map((s) => {
      const n = M.lengthBytesUTF8(s) + 1, p = M._malloc(n);
      M.stringToUTF8(s, p, n);
      return p;
    });
    try {
      return JSON.parse(M.UTF8ToString(M["_" + name](...ptrs)));
    } finally {
      ptrs.forEach((p) => M._free(p));
    }
  };
  const info = call("ew_init");
  const props = options.props || "";
  return {
    /** { phrases, pieces, behaviours, messages } about the loaded vocabulary. */
    info,
    /** messages: [{ speaker, text }] in order (the earlier ones are context); people as for the
     *  stage. -> [{ speaker, text, script }] */
    parse(messages, people) {
      const conv = messages.map((m) => `${word(m.speaker || "narrator")}: ${m.text}`).join("\n---\n");
      return call("ew_parse", castLine(people || []), props, conv);
    },
  };
}
