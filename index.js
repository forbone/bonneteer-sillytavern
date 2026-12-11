// bonneteer stage for SillyTavern: acts out each chat message on 3D characters in a room beside the
// chat.
//
// The messages are read by bonneteer (lib/): a rule-based grammar compiled to WebAssembly,
// running in this page. Nothing is sent anywhere and no model is called. Who's in the room comes
// from the chat: you (your persona), the character or the group's members, and any other names you
// list for a card that narrates. Everyone's look is a bonneteer character description: a card keeps
// its own in the card (data.extensions.bonneteer.look), so it travels with it; yours is in this
// extension's settings, per persona.

import { createStage, defaultLook } from './lib/bonneteer.mjs';
import { create_save } from '../../../../script.js';
import { getCurrentUserHandle } from '../../../user.js';

const KEY = 'bonneteer';
const MAX_PEOPLE = 6;
const PRONOUNS = ['she', 'he', 'they'];

const DEFAULTS = {
    enabled: true,
    playUser: true,
    open: true,
    split: 0.45,     // the stage's share of the window's width, beside the chat
    describe: false, // the look editor also writes the appearance into the card's description
    tellPlace: false, // a line in the prompt says where the chat happens and what's there
    fixOpen: false,  // the Fix bar is showing under the stage
    personas: {},    // per persona name: { pronoun, set, look }; set: the pronoun was picked, so the prompt says it
    cards: {},       // per character or group: { narrator, people: { name: { pronoun } }, extras, looks: { name: look }, scene }
    flags: [],       // the flags saved, newest first: { file, when, who, comment }
};

// where it happens: the stage's scenes (stage.scenes), as they're called here
// and, for the prompt (tellPlace), what the place is and what's in it, as the stage has them
const SCENES = [
    {
        id: 'room', label: 'Stone room',
        place: 'a stone room with a door at the back',
        things: 'a bench, a stool, a crate, a small box, a barrel, a stone pillar, a treasure chest, a skull on the floor and a table with a mug and a bottle on it',
    },
    {
        id: 'bedroom', label: 'Bedroom',
        place: 'a bedroom with a door and a window',
        things: 'a bed with a treasure chest at its foot, a rug, a bookshelf, a sack, a stool and a small table with a candle, a book, a bottle and a mug on it',
    },
    {
        id: 'outside', label: 'Outside, by a lake',
        place: 'outdoors, in a meadow beside a small lake with reeds and lily pads, with trees all round',
        things: 'a big tree, a fallen log with a mug on it and a bottle beside it, and two rocks',
    },
];

// the lines in the prompt (SillyTavern's extension prompts, after the story string)
const PROMPT_KEY = 'bonneteer_place';
const PROMPT_KEY_PLAYER = 'bonneteer_player';
const PRONOUN_PHRASE = { she: 'she/her', he: 'he/him', they: 'they/them' };

// where it happens (when ticked), and the player's pronoun once one was picked: without it the model
// guesses from the persona's name
function tellModel() {
    const c = ctx();
    const sc = SCENES.find((s) => s.id === sceneOf());
    const on = S.enabled && S.tellPlace && !!cardKey() && sc;
    const text = on
        ? `[Where this happens: ${sc.place}. In it: ${sc.things}. The characters can use what's here (sit on it, lean on it, pick things up).]`
        : '';
    c.setExtensionPrompt(PROMPT_KEY, text, 0 /* IN_PROMPT */, 0);
    const me = persona();
    const name = c.name1 || 'You';
    const player = S.enabled && me.set && PRONOUN_PHRASE[me.pronoun]
        ? `[${name}, the user's character, is referred to as ${PRONOUN_PHRASE[me.pronoun]}.]`
        : '';
    c.setExtensionPrompt(PROMPT_KEY_PLAYER, player, 0 /* IN_PROMPT */, 0);
}

const ctx = () => SillyTavern.getContext();
let S = null;            // the settings (extensionSettings.bonneteer)
let stage = null;        // the stage, once started
let starting = null;     // the promise of starting it
let lastPlayed = '';     // the last message played, so the same one isn't played twice in a row
let acted = -1;          // the last message of this chat on the stage (it's where the room is)
let castNote = '';
let castNow = '';        // the cast (and scene) the stage was last set up with
let sceneNow = 'room';   // the scene the stage is in
let editing = null;      // the look being edited: { title, look, pronoun, save(look), describe }

// ------------------------------------------------------------------ settings

function loadSettings() {
    const es = ctx().extensionSettings;
    const s = es[KEY] || {};
    es[KEY] = { ...structuredClone(DEFAULTS), ...s, personas: s.personas || {}, cards: s.cards || {}, flags: s.flags || [] };
    S = es[KEY];
    // from 0.1: the player's pronoun lived in `player`
    if (s.player && !Object.keys(S.personas).length && ctx().name1) S.personas[ctx().name1] = { pronoun: s.player.pronoun };
    delete S.player;
    delete S.panel;
    // from before `set`: a she or he was picked (the default is they)
    for (const p of Object.values(S.personas)) if (p.set === undefined && p.pronoun !== 'they') p.set = true;
}

const save = () => ctx().saveSettingsDebounced();

function persona() {
    const name = ctx().name1 || 'You';
    if (!S.personas[name]) S.personas[name] = { pronoun: 'they' };
    return S.personas[name];
}

// a persona renamed keeps its pronoun and look, which are kept by name; another persona still called
// the old name keeps them too
function personaRenamed({ oldName, newName } = {}) {
    const old = S.personas[oldName];
    if (!old || !newName || oldName === newName) return;
    const cur = S.personas[newName];
    if (cur && (cur.set || cur.look)) return;   // the new name has its own already
    S.personas[newName] = structuredClone(old);
    const names = Object.values(ctx().powerUserSettings?.personas || {});
    if (!names.includes(oldName)) delete S.personas[oldName];
    save();
}

// the card (or group) this chat is with, and its settings
function cardKey() {
    const c = ctx();
    if (c.groupId) return 'group:' + c.groupId;
    const ch = c.characterId !== undefined ? c.characters[c.characterId] : null;
    return ch ? 'char:' + ch.avatar : '';
}

function cardConf() {
    const k = cardKey();
    if (!k) return { narrator: false, people: {}, extras: '', looks: {} };
    if (!S.cards[k]) S.cards[k] = { narrator: looksLikeNarrator(), people: {}, extras: '', looks: {} };
    S.cards[k].looks ||= {};
    S.cards[k].people ||= {};
    return S.cards[k];
}

function looksLikeNarrator() {
    const c = ctx();
    if (c.groupId || c.characterId === undefined) return false;
    const ch = c.characters[c.characterId];
    return !!ch && /\b(narrator|game ?master|dungeon ?master|storyteller|gm|dm)\b/i.test(ch.name);
}

// what a card keeps about itself
const cardData = (ch) => ch?.data?.extensions?.[KEY] || {};

// "she" or "he" from how the card talks about {{char}}, else "they"
function guessPronoun(ch) {
    const text = [ch.description, ch.personality, ch.first_mes, ch.data?.description].filter(Boolean).join(' ');
    const count = (re) => (text.match(re) || []).length;
    const she = count(/\b(she|her|hers|herself)\b/gi), he = count(/\b(he|him|his|himself)\b/gi);
    if (she > he * 1.5 && she >= 2) return 'she';
    if (he > she * 1.5 && he >= 2) return 'he';
    return 'they';
}

// where this chat happens (a card's or group's setting; the stone room unless it says otherwise)
function sceneOf() {
    const id = cardConf().scene;
    return SCENES.some((s) => s.id === id) ? id : 'room';
}

function setScene(id) {
    if (SCENES.some((s) => s.id === id) && cardKey()) {
        cardConf().scene = id;
        save();
    }
    applyCast(false);   // (with no chat open, the pickers go back to how it is)
}

const sceneOptions = () => SCENES.map((s) => `<option value="${s.id}">${s.label}</option>`).join('');

const pronounOf = (ch) => cardData(ch).pronoun || cardConf().people[ch.name]?.pronoun || guessPronoun(ch);

// the members of this chat that are people on the stage (not the player)
function members() {
    const c = ctx();
    if (c.groupId) {
        const g = c.groups.find((x) => x.id === c.groupId);
        if (!g) return [];
        return g.members
            .filter((av) => !(g.disabled_members || []).includes(av))
            .map((av) => c.characters.find((x) => x.avatar === av))
            .filter(Boolean);
    }
    const ch = c.characterId !== undefined ? c.characters[c.characterId] : null;
    return ch && !cardConf().narrator ? [ch] : [];
}

// "Name [she|he|they]", one per line
function parseExtras(text) {
    const out = [];
    for (const line of String(text || '').split('\n')) {
        const words = line.trim().split(/\s+/).filter(Boolean);
        if (!words.length) continue;
        let pronoun = 'they';
        while (words.length > 1 && PRONOUNS.includes(words[words.length - 1].toLowerCase())) pronoun = words.pop().toLowerCase();
        out.push({ name: words.join(' '), pronoun });
    }
    return out;
}

// who's in the room for this chat, each with a look
function chatPeople() {
    const c = ctx();
    const conf = cardConf();
    const me = persona();
    const people = [{ name: c.name1 || 'You', pronoun: me.pronoun, look: me.look, player: true, kind: 'persona' }];
    for (const ch of members()) {
        people.push({ name: ch.name, pronoun: pronounOf(ch), look: cardData(ch).look, kind: 'card', avatar: ch.avatar });
    }
    for (const p of parseExtras(conf.extras)) people.push({ ...p, look: conf.looks[p.name], kind: 'extra' });
    const seen = new Set();
    const cast = people.filter((p) => {
        const k = p.name.toLowerCase();
        if (!p.name || seen.has(k)) return false;
        seen.add(k);
        return true;
    });
    for (const p of cast) p.look ||= defaultLook(p.name, p.pronoun);
    castNote = cast.length > MAX_PEOPLE ? `Only the first ${MAX_PEOPLE} fit in the room.` : '';
    return cast.slice(0, MAX_PEOPLE);
}

// ------------------------------------------------------------------ the panel, beside the chat

function panelHtml() {
    return `
    <div id="bonneteer_panel" class="bonneteer-panel" hidden>
        <div class="bonneteer-grip" title="Drag to share the width with the chat"></div>
        <div class="bonneteer-head">
            <span class="bonneteer-title">Stage</span>
            <span class="bonneteer-who"></span>
            <select class="bonneteer-scene" title="Where it happens, in this chat">${sceneOptions()}</select>
            <div class="bonneteer-tools">
                <i class="fa-solid fa-user-pen" data-act="me" title="Edit your look"></i>
                <i class="fa-solid fa-screwdriver-wrench" data-act="fix" title="Fix: say what should be happening, and it's acted out now"></i>
                <i class="fa-solid fa-rotate-right" data-act="replay" title="Play the last message again"></i>
                <i class="fa-solid fa-arrows-rotate" data-act="reset" title="Everyone back to their places (kept with the chat; Undo in the Fix bar takes it back)"></i>
                <i class="fa-solid fa-xmark" data-act="close" title="Hide the stage"></i>
            </div>
        </div>
        <div class="bonneteer-view">
            <canvas tabindex="-1"></canvas>
            <div class="bonneteer-note" hidden></div>
        </div>
        <div class="bonneteer-fix" hidden>
            <div class="bonneteer-fix-row">
                <textarea class="text_pole" rows="2" placeholder="What should be happening, e.g. Ada sits on the bench next to you  (Enter acts it out, Shift+Enter a new line)"></textarea>
                <div class="menu_button" data-fix="act" title="Act it out now, over what's playing (Enter)">Act</div>
            </div>
            <div class="bonneteer-fix-row">
                <div class="menu_button" data-fix="stand" title="Everyone stops and stands up where they are">Stand up</div>
                <div class="menu_button" data-fix="reset" title="Everyone back where they started, props too">Back to places</div>
                <div class="menu_button" data-fix="undo" title="Take back the last fix made after this message">Undo</div>
                <span class="bonneteer-fix-status"></span>
            </div>
        </div>
        <div class="bonneteer-editor" hidden></div>
    </div>`;
}

const panel = () => document.getElementById('bonneteer_panel');

function layout() {
    const open = !panel().hidden;
    document.body.classList.toggle('bonneteer-split', open);
    const share = Math.min(0.75, Math.max(0.2, S.split || 0.45));
    document.documentElement.style.setProperty('--bonneteer-w', `${Math.round(share * window.innerWidth)}px`);
}

function makeGrip() {
    const grip = panel().querySelector('.bonneteer-grip');
    let dragging = false;
    grip.addEventListener('pointerdown', (e) => { dragging = true; grip.setPointerCapture(e.pointerId); document.body.classList.add('bonneteer-dragging'); });
    grip.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        S.split = 1 - e.clientX / window.innerWidth;
        layout();
    });
    grip.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        document.body.classList.remove('bonneteer-dragging');
        save();
    });
}

function note(text) {
    const n = panel().querySelector('.bonneteer-note');
    n.hidden = !text;
    n.textContent = text || '';
}

async function ensureStage() {
    if (stage) return stage;
    if (!starting) {
        starting = createStage(panel().querySelector('canvas'), { labels: false })
            .then((s) => { stage = s; applyCast(true); return s; })
            .catch((e) => {
                console.error('bonneteer:', e);
                note("The stage couldn't start in this browser (it needs WebGL 2).");
                return null;
            });
    }
    return starting;
}

async function showPanel(open) {
    S.open = !!open;
    save();
    panel().hidden = !open;
    layout();
    if (!open) {
        if (editing) closeEditor(false);
        if (stage) stage.pause(true);
        return;
    }
    const wasStarted = !!stage;
    const s = await ensureStage();
    if (s) {
        s.pause(false);
        // what was said while it was hidden: the room catches up at once
        const last = ctx().chat.length - 1;
        if (wasStarted && acted < last) { rebuild(last); setActed(last); }
    }
    return s;
}

// ------------------------------------------------------------------ playing messages

// the message as the stage should read it: no HTML, no hidden reasoning, no code
function clean(text) {
    return String(text || '')
        .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, ' ')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .trim();
}

function speakerOf(m) {
    const c = ctx();
    if (m.is_user) return c.name1 || 'You';
    if (!c.groupId && cardConf().narrator) return 'narrator';
    return m.name;
}

const playable = (m) => !!m && !m.is_system && (!m.is_user || S.playUser) && !!clean(m.mes);

// The room is rebuilt from the chat rather than saved: messages played to their end at once,
// unseen. So a reload, or opening the chat again, finds everyone where the last message left
// them, and a message played again (a new reply in its place) starts from how things were before
// it. Only the last REBUILD_MAX are replayed: a long chat starts from there.
const REBUILD_MAX = 120;

function rebuild(upTo) {
    if (!stage) return;
    stopLiveFixes();
    const chat = ctx().chat;
    const last = Math.min(upTo, chat.length - 1);
    let from = last + 1;
    for (let n = 0; from > 0 && n < REBUILD_MAX;) if (playable(chat[--from])) n++;
    const list = [];
    for (let i = from; i <= last; i++) {
        if (playable(chat[i])) list.push({ text: clean(chat[i].mes), speaker: speakerOf(chat[i]) });
        list.push(...fixesOf(chat[i]));   // what was put right by hand after it
    }
    stage.restore(list);
    lastPlayed = '';
}

// how far each chat got, kept in this browser: a reload picks up there
const actedKey = () => `${KEY}:acted:${ctx().getCurrentChatId?.() || ''}`;

function setActed(id) {
    acted = id;
    try { localStorage.setItem(actedKey(), String(id)); } catch { /* full or blocked: just not kept */ }
    refreshFixBar();
}

function savedActed() {
    try {
        const v = localStorage.getItem(actedKey());
        return v === null ? null : Number(v);
    } catch { return null; }
}

function playMessage(id, force) {
    if (!S.enabled || !stage || panel().hidden) return;
    const m = ctx().chat[id];
    if (!playable(m)) return;
    const text = clean(m.mes);
    const key = id + '\u0000' + text;
    if (!force && key === lastPlayed) return;
    // played before (a new reply in its place, an edit, Replay): from how the room was before it
    if (id <= acted) rebuild(id - 1);
    // the fixes of the one played again, still to come: done at once, so this one comes after them
    else if (liveFixes.pending) rebuild(acted);
    lastPlayed = key;
    // a character's prose is told by the narrator as it's acted out; your own is only acted out
    stage.play(text, speakerOf(m), { tell: !m.is_user });
    setActed(id);
    // played again with fixes kept after it: they're played again too, once it's done
    if (fixesOf(m).length) playFixesLive(fixesOf(m));
}

// the room as this chat left it, at once; a message that came after (a new chat's greeting, the
// reply that arrived as the page closed) is played out. Before the chat has loaded there's nothing
// to do: opening it comes back here.
function resume() {
    acted = -1;
    if (!stage || !S.enabled || !ctx().getCurrentChatId?.()) return;
    const chat = ctx().chat;
    const last = chat.length - 1;
    if (last < 0) return;
    let from = savedActed();
    if (from === null || !Number.isFinite(from)) from = last > 0 ? last : -1;   // a new chat plays its greeting
    from = Math.max(Math.min(from, last), last - 1);   // only the last one plays out
    rebuild(from);
    acted = from;
    if (from < last) playMessage(last);
    setActed(last);
}

// a reply swiped to another one, or being written again: back to before it, then play the new one
function swiped(id) {
    // (the one right after the room too: a new reply that failed to come left it before that one)
    if (!stage || id > acted + 1) return;
    const m = ctx().chat[id];
    rebuild(id - 1);
    setActed(id - 1);
    const writing = m && Array.isArray(m.swipes) && m.swipe_id >= m.swipes.length;
    if (m && !writing) playMessage(id);
}

// messages deleted (or the last taken back to write it again): back to the last one left
function deleted(length) {
    if (!stage || acted < length) return;
    rebuild(length - 1);
    setActed(length - 1);
}

// an edited message: played again if it's the last one, else the room is rebuilt with it
function edited(id) {
    if (!stage || id > acted) return;
    if (id === acted) playMessage(id, true);
    else rebuild(acted);
}

function lastMessageId(withUser) {
    const chat = ctx().chat;
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (!m.is_system && (withUser || !m.is_user)) return i;
    }
    return -1;
}

// sets the room up for this chat; opened: the chat was just opened (or the stage just started),
// so the room is as this chat left it; else it's rebuilt as it is now (someone changed), and
// nothing is done if nobody did
function applyCast(opened = true) {
    const people = chatPeople();
    const scene = sceneOf();
    panel().querySelector('.bonneteer-who').textContent = people.map((p) => p.name).join(', ');
    const picker = panel().querySelector('.bonneteer-scene');
    picker.value = scene;
    picker.style.display = cardKey() ? '' : 'none';   // no chat with anyone open: nothing to pick a place for
    renderCastSettings(people);
    tellModel();
    if (!stage) return;
    const key = JSON.stringify({ people, scene });
    if (!opened && key === castNow) return;
    castNow = key;
    if (scene !== sceneNow) sceneNow = stage.scene(scene);
    stage.setup(people);
    if (opened) resume();
    else rebuild(acted);
}

// ------------------------------------------------------------------ fixing what's playing, by hand

// The Fix bar (the wrench in the title bar), as the game's Direct box: when a message plays wrong,
// say what should be happening ("Ada sits on the bench next to you", "you" being your persona) and
// it's acted out at once, over whatever was playing: the line being said is cut off and whoever it
// gives orders to does that instead. Stand up and Back to places are there too. A fix is kept with
// the message it put right (in its extra, so each swipe keeps its own), and comes after it whenever
// the room is rebuilt: a reload, coming back to the chat, a swipe back. Undo takes the last one
// back. Nothing is sent to the model: it's only the stage.

const FIX_HINT = "Say what should be happening; it's acted out now, over what's playing, and kept with the chat.";

// the fixes kept after a message: { direct: text } | { resetPoses: true } | { reset: true }
function fixesOf(m) {
    const list = m?.extra?.bonneteer_fixes;
    if (!Array.isArray(list)) return [];
    return list.filter((f) => f && ((typeof f.direct === 'string' && f.direct.trim()) || f.resetPoses || f.reset));
}

// keeps a message's fixes, in its swipe's record too (SillyTavern's copy of the extra of each swipe)
function setFixes(m, list) {
    const info = m.swipe_info?.[m.swipe_id ?? 0];
    for (const extra of [m.extra ||= {}, info && typeof info === 'object' ? (info.extra ||= {}) : null]) {
        if (!extra) continue;
        if (list.length) extra.bonneteer_fixes = structuredClone(list);
        else delete extra.bonneteer_fixes;
    }
}

// a fix in words, for the status line and a flag report
const fixWords = (f, hide = (t) => t) => (f.direct ? `"${hide(f.direct.trim())}"` : f.resetPoses ? 'everyone stood up' : 'everyone back to their places');

const fixBar = () => panel().querySelector('.bonneteer-fix');

function fixStatus(text) {
    const el = fixBar().querySelector('.bonneteer-fix-status');
    el.textContent = el.title = text || FIX_HINT;
}

// the bar's buttons as things are: Undo only with a fix to take back
function refreshFixBar() {
    const bar = panel()?.querySelector('.bonneteer-fix');
    if (!bar) return;
    const n = fixesOf(ctx().chat[acted]).length;
    const undo = bar.querySelector('[data-fix="undo"]');
    undo.classList.toggle('disabled', !n);
    undo.title = n ? `Take back the last fix made after this message (${n} kept)` : 'No fix made after this message';
}

function showFixBar(open) {
    S.fixOpen = !!open;
    save();
    fixBar().hidden = !open;
    panel().querySelector('[data-act="fix"]').classList.toggle('bonneteer-on', !!open);
    if (open) {
        fixStatus('');
        refreshFixBar();
        fixBar().querySelector('textarea').focus();
    }
}

// the fixes after a message played again (Replay, an edit), in turn, once it's done
const liveFixes = { token: 0, pending: false };

function stopLiveFixes() {
    liveFixes.token++;
    liveFixes.pending = false;
}

function playFixesLive(fixes) {
    const token = ++liveFixes.token;
    liveFixes.pending = true;
    let since = performance.now();
    const step = (i) => {
        if (token !== liveFixes.token || !stage) return;
        if (i >= fixes.length) { liveFixes.pending = false; return; }
        // each waits for what's playing to finish (a minute at most)
        if (stage.busy && performance.now() - since < 60000) { setTimeout(() => step(i), 300); return; }
        actFix(fixes[i]);
        since = performance.now();
        setTimeout(() => step(i + 1), 300);
    };
    setTimeout(() => step(0), 300);
}

// a fix on the stage, now; null if a direction read as nothing (so nothing changed), else what it did
function actFix(fix) {
    if (fix.reset) { stage.reset(); return "Everyone's back in their places."; }
    if (fix.resetPoses) { stage.resetPoses(); return 'Everyone stands up where they are.'; }
    const r = stage.direct(fix.direct);
    if (!r.commands) return null;
    const cmds = `${r.commands} command${r.commands === 1 ? '' : 's'}`;
    return r.unknown ? `Acting it out (${cmds}); ${r.unknown} part${r.unknown === 1 ? '' : 's'} not understood.` : `Acting it out (${cmds}).`;
}

// a fix from the bar (or /stage): acted out, and kept after the message the room is at
async function fix(f) {
    const s = await showPanel(true);
    if (!s) return false;
    if (editing) closeEditor(false);
    // fixes of a message played again, still to come: the room as they leave it first
    if (liveFixes.pending) rebuild(acted);
    const did = actFix(f);
    if (!did) {
        fixStatus("Couldn't read that as an action; nothing changed. Try naming who does what, e.g. Ada sits on the bench.");
        return false;
    }
    const m = ctx().chat[acted];
    if (!m) {
        fixStatus(did + ' (Not kept: nothing in this chat yet.)');
        return true;
    }
    setFixes(m, [...fixesOf(m), f]);
    fixStatus(did);
    refreshFixBar();
    try { await ctx().saveChat?.(); } catch (e) { console.error('bonneteer: fix not saved', e); fixStatus(did + " (Couldn't save it with the chat.)"); }
    return true;
}

async function undoFix() {
    const m = ctx().chat[acted];
    const list = fixesOf(m);
    if (!list.length) { fixStatus('No fix made after this message.'); return; }
    const gone = list.pop();
    setFixes(m, list);
    rebuild(acted);
    fixStatus(`Taken back: ${fixWords(gone)}.`);
    refreshFixBar();
    try { await ctx().saveChat?.(); } catch (e) { console.error('bonneteer: undo not saved', e); }
}

function bindFixBar() {
    const bar = fixBar();
    const box = bar.querySelector('textarea');
    const act = async () => {
        const text = box.value.trim();
        if (!text) { box.focus(); return; }
        if (await fix({ direct: text })) box.value = '';
    };
    box.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); act(); }
    });
    bar.addEventListener('click', (e) => {
        const b = e.target.closest('[data-fix]');
        if (!b || b.classList.contains('disabled')) return;
        if (b.dataset.fix === 'act') act();
        else if (b.dataset.fix === 'stand') fix({ resetPoses: true });
        else if (b.dataset.fix === 'reset') fix({ reset: true });
        else if (b.dataset.fix === 'undo') undoFix();
    });
    bar.hidden = !S.fixOpen;
    panel().querySelector('[data-act="fix"]').classList.toggle('bonneteer-on', !!S.fixOpen);
    fixStatus('');
}

// ------------------------------------------------------------------ the look editor

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

// opens the editor on the stage: { title, look, frame, save(look) }
async function openEditor(job) {
    const s = await showPanel(true);
    if (!s) return;
    const gen = s.chargen;
    if (!gen) { toastr.warning('This build of the stage has no character generator.'); return; }
    if (editing) closeEditor(false);
    editing = { ...job, look: gen.read(job.look || defaultLook(job.title, job.pronoun)) };
    panel().classList.add('bonneteer-editing');
    renderEditor();
    s.preview(editing.look);
}

function closeEditor(keep) {
    if (!editing) return;
    const job = editing;
    editing = null;
    panel().classList.remove('bonneteer-editing');
    const box = panel().querySelector('.bonneteer-editor');
    box.hidden = true;
    box.innerHTML = '';
    if (stage) stage.preview(null);
    if (keep) {
        job.save(job.look);
        if (job.describe && S.describe) {
            Promise.resolve(job.describe.write(appearanceText(job)))
                .then(() => toastr.success('Written into the description.', job.title))
                .catch((e) => { console.error(e); toastr.error('Couldn\'t write the description.'); });
        }
    }
    applyCast(false);
}

// the look in words, for a description: "Ada is a tall, slender elf woman with ..."
const appearanceText = (job) => stage.chargen.describe(job.look, job.describe.who, job.pronoun);

// a description with this appearance in it: its "## Appearance" section rewritten (from that
// heading, at any level, to the next heading), or the section added at the end. Nothing else in
// the description is touched.
const APPEARANCE_HEADING = /^#{1,6}\s*appearance\s*#*$/i;
const HEADING = /^#{1,6}\s/;

function withAppearance(desc, text) {
    const old = String(desc || '').replace(/\r\n/g, '\n');
    const lines = old.split('\n');
    const start = lines.findIndex((l) => APPEARANCE_HEADING.test(l.trim()));
    if (start < 0) return (old.trim() ? old.trimEnd() + '\n\n' : '') + '## Appearance\n' + text;
    let end = start + 1;
    while (end < lines.length && !HEADING.test(lines[end].trim())) end++;
    const after = lines.slice(end);
    return [...lines.slice(0, start + 1), text, ...(after.length ? ['', ...after] : [])].join('\n');
}

// writes it into a card's description: through the character editor when the card is open there
// (or being created), so what's in the editor and what's saved agree; straight to the card if not
async function describeCard(chid, text) {
    const c = ctx();
    const box = document.getElementById('description_textarea');
    if (c.menuType === 'create' || (chid !== undefined && Number(chid) === Number(c.characterId) && box)) {
        $(box).val(withAppearance(box.value, text)).trigger('input');
        return;
    }
    if (!c.characters[chid]) return;
    await c.unshallowCharacter?.(chid);   // a card not open yet may be loaded without its description
    const ch = c.characters[chid];
    if (ch.shallow) throw new Error("the card hasn't loaded");
    const next = withAppearance(ch.description ?? ch.data?.description, text);
    const res = await fetch('/api/characters/merge-attributes', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ avatar: ch.avatar, description: next, data: { description: next } }),
    });
    if (!res.ok) throw new Error(res.statusText);
    ch.description = next;
    if (ch.data) ch.data.description = next;
    if (ch.json_data) {
        const json = JSON.parse(ch.json_data);
        json.description = next;
        if (json.data) json.data.description = next;
        ch.json_data = JSON.stringify(json);
    }
}

// and into the persona's description (the one showing in Persona Management)
function describePersona(text) {
    const box = document.getElementById('persona_description');
    if (!box) throw new Error('no persona description');
    $(box).val(withAppearance(box.value, text)).trigger('input');
}

let previewTimer = 0;
function changed(look, rerender) {
    editing.look = look;
    clearTimeout(previewTimer);
    previewTimer = setTimeout(() => stage && editing && stage.preview(editing.look), 120);
    if (rerender) renderEditor();
    else {
        panel().querySelector('.bonneteer-summary').textContent = stage.chargen.summary(editing.look);
        const words = panel().querySelector('.bonneteer-describe-text');
        if (words) words.textContent = appearanceText(editing);
    }
}

function renderEditor() {
    const gen = stage.chargen;
    const box = panel().querySelector('.bonneteer-editor');
    const v = gen.parse(editing.look);
    const open = new Set([...box.querySelectorAll('details[open]')].map((d) => d.dataset.group));
    if (!box.innerHTML) open.add('Character');
    const showAdvanced = box.dataset.advanced === '1';
    const groups = [];
    for (const f of gen.schema.fields) {
        if (f.advanced && !showAdvanced) continue;
        const hem = /^hem(\d)\./.exec(f.key);
        if (hem && Number(hem[1]) > Number(v.hems || 0)) continue;   // only the skirts there are
        let g = groups.find((x) => x.name === f.group);
        if (!g) groups.push((g = { name: f.group, fields: [] }));
        g.fields.push(f);
    }
    const field = (f) => {
        const val = v[f.key];
        const id = `bonneteer_f_${f.key.replace(/\W/g, '_')}`;
        let input;
        if (f.type === 'float') {
            const step = (f.max - f.min) / 200;
            input = `<input type="range" id="${id}" data-key="${f.key}" min="${f.min}" max="${f.max}" step="${step}" value="${esc(val)}">`;
        } else if (f.type === 'int') {
            input = `<input type="number" class="text_pole" id="${id}" data-key="${f.key}" min="${f.min}" max="${f.max}" value="${esc(val)}">`;
        } else if (f.type === 'bool') {
            input = `<input type="checkbox" id="${id}" data-key="${f.key}" ${val === '1' ? 'checked' : ''}>`;
        } else if (f.type === 'enum') {
            input = `<select class="text_pole" id="${id}" data-key="${f.key}">${f.options.map((o) => `<option value="${o.value}" ${o.value === val ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
        } else {
            const swatches = (gen.schema.palettes[f.palette] || []).map((c) => `<span class="bonneteer-swatch" data-key="${f.key}" data-color="${c}" style="background:${c}" title="${c}"></span>`).join('');
            input = `<input type="color" id="${id}" data-key="${f.key}" value="${esc(val || '#888888')}"><span class="bonneteer-swatches">${swatches}</span>`;
        }
        return `<div class="bonneteer-field bonneteer-${f.type}"><label for="${id}">${esc(f.label)}</label>${input}</div>`;
    };
    box.innerHTML = `
        <div class="bonneteer-edit-head">
            <b>${esc(editing.title)}</b>
            <span class="bonneteer-summary">${esc(gen.summary(editing.look))}</span>
        </div>
        <div class="bonneteer-edit-actions">
            <div class="menu_button" data-act="random-fem" title="A new random look with a feminine frame">Random ♀</div>
            <div class="menu_button" data-act="random-masc" title="A new random look with a masculine frame">Random ♂</div>
            <div class="menu_button" data-act="random" title="A new random look">Random</div>
            <label class="checkbox_label"><input type="checkbox" data-act="advanced" ${showAdvanced ? 'checked' : ''}> Thicknesses</label>
            <span class="flex1"></span>
            <div class="menu_button" data-act="cancel">Cancel</div>
            <div class="menu_button menu_button_icon" data-act="save"><i class="fa-solid fa-check"></i> Save</div>
        </div>
        ${editing.describe ? `
        <div class="bonneteer-describe">
            <label class="checkbox_label" title="On Save, put this under a &quot;## Appearance&quot; heading in ${esc(editing.describe.where)}: that section is rewritten if it's there, or added at the end. Nothing else in it changes.">
                <input type="checkbox" data-act="describe" ${S.describe ? 'checked' : ''}> Also write it into ${esc(editing.describe.where)}</label>
            <div class="bonneteer-describe-text" ${S.describe ? '' : 'hidden'}>${esc(appearanceText(editing))}</div>
        </div>` : ''}
        <div class="bonneteer-groups">
            ${groups.map((g) => `<details data-group="${esc(g.name)}" ${open.has(g.name) ? 'open' : ''}><summary>${esc(g.name)}</summary>${g.fields.map(field).join('')}</details>`).join('')}
        </div>`;
    box.hidden = false;
}

function bindEditor() {
    const box = panel().querySelector('.bonneteer-editor');
    const set = (key, value) => {
        const gen = stage.chargen;
        if (key === 'race' || key === 'outfit') {
            const look = gen.restyle(editing.look, key === 'race' ? value : null, key === 'outfit' ? value : null);
            changed(look, true);
            return;
        }
        const v = gen.parse(editing.look);
        v[key] = value;
        changed(gen.read(gen.format(v)), key === 'hems');
    };
    box.addEventListener('input', (e) => {
        const t = e.target;
        if (!t.dataset.key || t.type === 'checkbox' || t.tagName === 'SELECT' || t.type === 'number') return;
        set(t.dataset.key, t.value);
    });
    box.addEventListener('change', (e) => {
        const t = e.target;
        if (t.dataset.act === 'advanced') { box.dataset.advanced = t.checked ? '1' : ''; renderEditor(); return; }
        if (t.dataset.act === 'describe') {
            S.describe = t.checked;
            save();
            box.querySelector('.bonneteer-describe-text').hidden = !t.checked;
            return;
        }
        if (!t.dataset.key) return;
        if (t.type === 'checkbox') set(t.dataset.key, t.checked ? '1' : '0');
        else if (t.tagName === 'SELECT' || t.type === 'number') set(t.dataset.key, t.value);
    });
    box.addEventListener('click', (e) => {
        const t = e.target.closest('[data-act], .bonneteer-swatch');
        if (!t || !editing) return;
        if (t.classList.contains('bonneteer-swatch')) {
            set(t.dataset.key, t.dataset.color);
            const input = box.querySelector(`input[type=color][data-key="${t.dataset.key}"]`);
            if (input) input.value = t.dataset.color;
            return;
        }
        const act = t.dataset.act;
        if (act === 'save') closeEditor(true);
        else if (act === 'cancel') closeEditor(false);
        else if (act === 'random') changed(stage.chargen.random(null), true);
        else if (act === 'random-fem') changed(stage.chargen.random('fem'), true);
        else if (act === 'random-masc') changed(stage.chargen.random('masc'), true);
    });
}

// the look editor for each kind of person
function editPersona() {
    const name = ctx().name1 || 'You';
    const me = persona();
    openEditor({
        title: `You (${name})`, look: me.look, pronoun: me.pronoun,
        save: (look) => { persona().look = look; save(); },
        describe: { who: ctx().name1 || null, where: 'your persona\'s description', write: describePersona },
    });
}

async function writeCard(chid, patch) {
    const c = ctx();
    const ch = c.characters[chid];
    if (!ch) return;
    await c.writeExtensionField(chid, KEY, { ...cardData(ch), ...patch });
}

function editCard() {
    const c = ctx();
    if (c.menuType === 'create') {
        create_save.extensions ||= {};
        const cur = create_save.extensions[KEY] || {};
        const name = String(document.getElementById('character_name_pole')?.value || '').trim();
        openEditor({
            title: name || 'New character', look: cur.look, pronoun: cur.pronoun,
            save: (look) => { create_save.extensions[KEY] = { ...cur, look }; },
            describe: { who: name || null, where: 'the description', write: (text) => describeCard(undefined, text) },
        });
        return;
    }
    const chid = c.characterId;
    const ch = chid !== undefined ? c.characters[chid] : null;
    if (!ch) { toastr.info('Open a character first.'); return; }
    editMember(chid, pronounOf(ch));
}

function editMember(chid, pronoun) {
    const ch = ctx().characters[chid];
    openEditor({
        title: ch.name, look: cardData(ch).look, pronoun,
        save: (look) => writeCard(chid, { look }),
        describe: { who: ch.name, where: `${ch.name}'s description`, write: (text) => describeCard(chid, text) },
    });
}

function editExtra(name, pronoun) {
    openEditor({ title: name, look: cardConf().looks[name], pronoun, save: (look) => { cardConf().looks[name] = look; save(); } });
}


// ------------------------------------------------------------------ flagging a message that played wrong

// Every message has a Flag button. It opens a box for a comment ("Seraphina should sit on the bench,
// not walk to the door") and saves a report: the conversation up to a little past the message, with
// it marked, who was in the room and the comment. Speech in quotes is replaced with "-" first, so
// what people said stays private; the actions and descriptions stay, as they're what the stage
// acts out. The report is saved in SillyTavern's own files (data/<user>/user/files/), and sent
// nowhere unless the person chooses to: "Save and report" also opens a new bonneteer issue with
// the report filled in, for them to read and send.

const ISSUES = 'https://github.com/forbone/bonneteer/issues/new';
const FLAGS_KEPT = 100;      // the list in the settings
const URL_MAX = 7000;        // GitHub won't take a much longer link
const VERSION = { plugin: '', stage: '' };

// "..." (and “...”, «...») become "-". A quote left open runs to the end of its paragraph: a
// conversation is better hidden too much than too little.
function hideSpeech(text) {
    return String(text || '')
        .replace(/"[^"]*"/g, '"-"')
        .replace(/\u201c[^\u201d]*\u201d/g, '\u201c-\u201d')
        .replace(/\u00ab[^\u00bb]*\u00bb/g, '\u00ab-\u00bb')
        .replace(/"-"|"[^"\n]*/g, (q) => (q === '"-"' ? q : '"-'))
        .replace(/\u201c-\u201d|\u201c[^\u201d\n]*/g, (q) => (q === '\u201c-\u201d' ? q : '\u201c-'));
}

// a short fingerprint of a message's text: the flag mark is for this version of it, not a swipe
function textKey(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
    return (h >>> 0).toString(36);
}

const isFlagged = (m) => !!m?.extra?.bonneteer_flag && m.extra.bonneteer_flag.key === textKey(String(m.mes || ''));

const stamp = (d, sep) => {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}${sep}${p(d.getHours())}${sep === ' ' ? ':' : '-'}${p(d.getMinutes())}${sep === ' ' ? ':' : '-'}${p(d.getSeconds())}`;
};

// The report. before: how many messages before the flagged one at most (the issue link has room for
// fewer than the file).
function flagReport(id, comment, when, before = REBUILD_MAX) {
    const c = ctx();
    const chat = c.chat;
    const m = chat[id];
    const people = chatPeople();
    const lines = [];
    lines.push(`bonneteer flag, ${stamp(when, ' ')}`);
    lines.push(`SillyTavern plug-in ${VERSION.plugin || '?'}, stage ${VERSION.stage || '?'}`);
    lines.push(`Flagged: ${m.is_user ? 'your message' : 'a reply'} (message ${id + 1} of ${chat.length})`);
    lines.push(`Comment: ${comment || '(none)'}`);
    lines.push('Speech in quotes is replaced with "-", so the conversation stays private.');
    lines.push('');
    lines.push(`Where: ${SCENES.find((s) => s.id === sceneOf()).label}`);
    lines.push('Who is in the room: ' + people.map((p) => `${p.name} (${p.pronoun}${p.player ? ', the player' : ''})`).join('; '));
    if (!c.groupId && cardConf().narrator) lines.push(`${c.name2} is a narrator, nobody in the room.`);
    if (!S.playUser) lines.push("The player's own messages aren't acted out.");
    const now = stage?.status?.() || [];
    if (now.length) lines.push('On the stage now: ' + now.map((s) => `${s.name}: ${s.doing}`).join(' | '));
    lines.push('');
    const from = Math.max(0, id - before);
    const to = Math.min(chat.length - 1, id + 2);
    lines.push(from > 0 ? `The conversation from message ${from + 1}:` : 'The conversation:');
    lines.push('');
    for (let i = from; i <= to; i++) {
        const x = chat[i];
        if (!x || x.is_system) continue;
        const text = hideSpeech(clean(x.mes));
        if (i === id) lines.push(`>>>>>>>>>> FLAGGED. Comment: ${comment || '(none)'}`);
        lines.push(`[${x.is_user ? `${x.name} (the player)` : x.name}]`);
        lines.push(text || '(empty)');
        const fixes = fixesOf(x);
        if (fixes.length) lines.push(`(Put right by hand on the stage after it: ${fixes.map((f) => fixWords(f, hideSpeech)).join(', then ')})`);
        if (i === id) lines.push('<<<<<<<<<< END FLAGGED');
        lines.push('');
    }
    if (to < chat.length - 1) lines.push(`(${chat.length - 1 - to} more after this)`);
    return lines.join('\n');
}

// the new-issue link, with as much of the conversation as fits
function issueUrl(id, comment, when, file) {
    const title = 'Flag: ' + (comment ? comment.replace(/\s+/g, ' ').slice(0, 70) : 'a message played wrong');
    const note = `\n\n(The whole report is saved as ${file}. Drag it in here if more of the conversation helps.)`;
    const url = (body) => `${ISSUES}?title=${encodeURIComponent(title)}&body=${encodeURIComponent('```\n' + body + '\n```' + note)}`;
    let body = '';
    for (const before of [12, 8, 5, 3, 1, 0]) {
        body = flagReport(id, comment, when, before);
        if (url(body).length <= URL_MAX) return url(body);
    }
    // one very long message: cut short
    while (body.length > 200 && url(body).length > URL_MAX) body = body.slice(0, Math.floor(body.length * 0.85));
    return url(body + '\n(cut short)');
}

function base64(text) {
    const bytes = new TextEncoder().encode(text);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
}

const flagsFolder = () => `data/${getCurrentUserHandle()}/user/files/`;

async function saveFlag(id, comment, when, name) {
    const c = ctx();
    const r = await fetch('/api/files/upload', {
        method: 'POST',
        headers: c.getRequestHeaders(),
        body: JSON.stringify({ name, data: base64(flagReport(id, comment, when)) }),
    });
    if (!r.ok) throw new Error(await r.text());
    const m = c.chat[id];
    m.extra ||= {};
    m.extra.bonneteer_flag = { key: textKey(String(m.mes || '')), file: name };
    await c.saveChat?.();
    S.flags.unshift({ file: name, when: stamp(when, ' '), who: m.name, comment });
    S.flags.length = Math.min(S.flags.length, FLAGS_KEPT);
    save();
    renderFlagList();
    refreshFlagButtons();
}

async function flagMessage(id) {
    const c = ctx();
    const m = c.chat[id];
    if (!m || m.is_system) return;
    const when = new Date();
    const name = `bonneteer-flag-${stamp(when, '_')}.txt`;
    const box = document.createElement('div');
    box.className = 'bonneteer-flag-box';
    box.innerHTML = `
        <h3><i class="fa-solid fa-flag"></i> Flag ${m.is_user ? 'your message' : 'this reply'}: it played wrong on the stage</h3>
        <p>What should have happened? (optional)</p>
        <textarea class="text_pole" rows="3" placeholder="e.g. ${esc(m.is_user ? 'I sat down, but I stayed standing' : `${m.name} should sit on the bench, not walk to the door`)}"></textarea>
        <div class="bonneteer-flag-what">
            <b>What saving does</b>
            <ul>
                <li>A report is saved on this computer, in SillyTavern's folder:<br><code>${esc(flagsFolder() + name)}</code></li>
                <li>It holds this message and the ones before it, who was in the room, any fixes you made on the stage and your comment.</li>
                <li><b>Speech in quotes is replaced with "-"</b>, so what anyone said stays private. The actions
                and descriptions stay (they're what the stage acts out), and so do the names.</li>
                <li>Nothing is sent anywhere. <b>Save and report</b> also opens a new issue on bonneteer's GitHub
                with the report filled in, for you to read, change and send yourself.</li>
            </ul>
            <details><summary>See exactly what's saved</summary><pre class="bonneteer-flag-preview"></pre></details>
        </div>`;
    const input = box.querySelector('textarea');
    const preview = box.querySelector('pre');
    const comment = () => input.value.trim();
    const show = () => { preview.textContent = flagReport(id, comment(), when); };
    input.addEventListener('input', show);
    show();
    const REPORT = 2;
    const popup = new c.Popup(box, c.POPUP_TYPE.TEXT, '', {
        okButton: 'Save',
        cancelButton: 'Cancel',
        wide: true,
        allowVerticalScrolling: true,
        customButtons: [{
            text: 'Save and report on GitHub',
            icon: 'fa-cloud-arrow-up',
            result: REPORT,
            // opened here, on the click: a page opened after the save would be blocked as a pop-up
            action: () => window.open(issueUrl(id, comment(), when, name), '_blank', 'noopener'),
        }],
        onOpen: () => input.focus(),
    });
    const result = await popup.show();
    if (result !== c.POPUP_RESULT.AFFIRMATIVE && result !== REPORT) return;
    try {
        await saveFlag(id, comment(), when, name);
        toastr.success(`Saved in ${flagsFolder()}${name}`, 'Flagged', { timeOut: 8000 });
    } catch (e) {
        console.error('bonneteer: flag not saved', e);
        toastr.error(String(e.message || e), "The flag couldn't be saved");
    }
}

// a Flag button on every message (and "Flagged" on those that are)
function refreshFlagButtons() {
    const chat = ctx().chat;
    for (const el of document.querySelectorAll('#chat .mes[mesid]')) {
        const m = chat[Number(el.getAttribute('mesid'))];
        const buttons = el.querySelector('.mes_buttons');
        if (!buttons) continue;
        let b = buttons.querySelector('.bonneteer-flag');
        if (!b) {
            b = document.createElement('div');
            b.className = 'bonneteer-flag';
            b.innerHTML = '<i class="fa-solid fa-flag"></i><span></span>';
            buttons.insertBefore(b, buttons.querySelector('.mes_edit'));
        }
        const on = isFlagged(m);
        b.hidden = !m || m.is_system;
        b.classList.toggle('flagged', on);
        b.querySelector('span').textContent = on ? 'Flagged' : 'Flag';
        b.title = on ? `Flagged (${m.extra.bonneteer_flag.file}). Click to flag it again.` : 'Flag: this message played wrong on the stage';
    }
}

function watchChat() {
    let queued = 0;
    const later = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; refreshFlagButtons(); }); };
    new MutationObserver(later).observe(document.getElementById('chat'), { childList: true });
    document.getElementById('chat').addEventListener('click', (e) => {
        const b = e.target.closest('.bonneteer-flag');
        if (!b) return;
        e.stopPropagation();
        flagMessage(Number(b.closest('.mes').getAttribute('mesid')));
    });
    const { eventSource, eventTypes } = ctx();
    for (const ev of ['CHAT_CHANGED', 'MESSAGE_SWIPED', 'MESSAGE_EDITED', 'MESSAGE_UPDATED', 'MORE_MESSAGES_LOADED', 'CHARACTER_MESSAGE_RENDERED', 'USER_MESSAGE_RENDERED']) {
        if (eventTypes[ev]) eventSource.on(eventTypes[ev], later);
    }
    document.body.classList.toggle('bonneteer-flags', !!S.enabled);
    refreshFlagButtons();
}

function renderFlagList() {
    const box = document.getElementById('bonneteer_flags');
    if (!box) return;
    document.getElementById('bonneteer_flags_folder').textContent = flagsFolder();
    box.innerHTML = '';
    if (!S.flags.length) { box.textContent = 'None yet.'; return; }
    for (const f of S.flags.slice(0, 20)) {
        const row = document.createElement('div');
        row.className = 'bonneteer-flag-row';
        const a = document.createElement('a');
        a.href = `/user/files/${encodeURIComponent(f.file)}`;
        a.target = '_blank';
        a.rel = 'noopener';
        a.textContent = f.when;
        const what = document.createElement('span');
        what.textContent = `${f.who}${f.comment ? ': ' + f.comment : ''}`;
        row.append(a, what);
        box.append(row);
    }
}

// ------------------------------------------------------------------ settings panel

function settingsHtml() {
    const opts = (list) => list.map((v) => `<option value="${v}">${v}</option>`).join('');
    return `
    <div class="bonneteer-settings">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>bonneteer stage</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label"><input type="checkbox" id="bonneteer_enabled"> Act out messages on the stage</label>
                <label class="checkbox_label"><input type="checkbox" id="bonneteer_play_user"> Act out my messages too</label>
                <label class="checkbox_label" title="A line in the prompt names the place and what's in it, so replies use what the stage has"><input type="checkbox" id="bonneteer_tell_place"> Tell the model where the chat happens and what's there</label>
                <div class="bonneteer-row">
                    <span id="bonneteer_me_name">You:</span>
                    <select id="bonneteer_player_pronoun" class="text_pole" title="Your pronoun: for your body on the stage, and a line in the prompt tells the model"><option value="">not set (they)</option>${opts(PRONOUNS)}</select>
                    <div id="bonneteer_edit_me" class="menu_button menu_button_icon"><i class="fa-solid fa-user-pen"></i> Your look</div>
                </div>
                <hr>
                <b>This chat</b>
                <div class="bonneteer-row" id="bonneteer_scene_row">
                    <span>Where:</span>
                    <select id="bonneteer_scene" class="text_pole">${sceneOptions()}</select>
                </div>
                <label class="checkbox_label" id="bonneteer_narrator_row"><input type="checkbox" id="bonneteer_narrator"> The card is a narrator (its name is nobody in the room)</label>
                <div id="bonneteer_cast"></div>
                <label for="bonneteer_extras">Other people in the story, one per line: <code>Name she|he|they</code></label>
                <textarea id="bonneteer_extras" class="text_pole" rows="3" placeholder="Brann he&#10;Ada she"></textarea>
                <div class="bonneteer-row">
                    <div id="bonneteer_apply" class="menu_button">Set up the room again</div>
                    <span id="bonneteer_cast_note"></span>
                </div>
                <hr>
                <b>Flagged messages</b>
                <small style="margin-top:0">A message that plays wrong has a <i class="fa-solid fa-flag"></i> Flag button.
                The reports are saved in <code id="bonneteer_flags_folder"></code> (speech in quotes replaced with "-"),
                and are sent nowhere unless you choose to report one on GitHub. To send an older one, open an
                <a href="${ISSUES}" target="_blank" rel="noopener">issue on bonneteer</a> and drag its file in.</small>
                <div id="bonneteer_flags"></div>
                <hr>
                <small>A character's look is kept in its card (the <i class="fa-solid fa-person"></i> button in the
                character editor), so it travels with the card. A proof of concept: in testing about a third of
                messages play fully right, and long narration with several people goes wrong most often.
                Everything runs in this page; nothing is sent anywhere.</small>
            </div>
        </div>
    </div>`;
}

function renderCastSettings(people) {
    const box = document.getElementById('bonneteer_cast');
    if (!box) return;
    const c = ctx();
    const conf = cardConf();
    document.getElementById('bonneteer_me_name').textContent = `You (${c.name1 || 'You'}):`;
    document.getElementById('bonneteer_player_pronoun').value = persona().set ? persona().pronoun : '';
    document.getElementById('bonneteer_narrator_row').style.display = c.groupId ? 'none' : '';
    document.getElementById('bonneteer_narrator').checked = !!conf.narrator;
    document.getElementById('bonneteer_scene').value = sceneOf();
    document.getElementById('bonneteer_scene_row').style.display = cardKey() ? '' : 'none';
    const extras = document.getElementById('bonneteer_extras');
    if (document.activeElement !== extras) extras.value = conf.extras || '';   // not while it's being typed in
    document.getElementById('bonneteer_cast_note').textContent = castNote;
    box.innerHTML = '';
    for (const p of people) {
        if (p.player) continue;
        const row = document.createElement('div');
        row.className = 'bonneteer-row';
        const name = document.createElement('span');
        name.textContent = p.name + ':';
        row.append(name);
        if (p.kind === 'card') {
            const pron = document.createElement('select');
            pron.className = 'text_pole';
            pron.innerHTML = PRONOUNS.map((v) => `<option value="${v}">${v}</option>`).join('');
            pron.value = p.pronoun;
            pron.addEventListener('change', async () => {
                const chid = c.characters.findIndex((x) => x.avatar === p.avatar);
                if (chid >= 0) await writeCard(chid, { pronoun: pron.value });
                applyCast(false);
            });
            row.append(pron);
        }
        const edit = document.createElement('div');
        edit.className = 'menu_button menu_button_icon';
        edit.innerHTML = '<i class="fa-solid fa-person"></i> Look';
        edit.addEventListener('click', () => {
            if (p.kind === 'extra') return editExtra(p.name, p.pronoun);
            const chid = c.characters.findIndex((x) => x.avatar === p.avatar);
            if (chid >= 0) editMember(chid, p.pronoun);
        });
        row.append(edit);
        box.append(row);
    }
}

function bindSettings() {
    const $id = (id) => document.getElementById(id);
    $id('bonneteer_enabled').checked = S.enabled;
    $id('bonneteer_play_user').checked = S.playUser;
    $id('bonneteer_enabled').addEventListener('change', (e) => {
        S.enabled = e.target.checked;
        save();
        document.body.classList.toggle('bonneteer-flags', S.enabled);
        if (!S.enabled) { if (stage) stage.clear(); showPanel(false); }
        tellModel();
    });
    $id('bonneteer_play_user').addEventListener('change', (e) => { S.playUser = e.target.checked; save(); });
    $id('bonneteer_tell_place').checked = S.tellPlace;
    $id('bonneteer_tell_place').addEventListener('change', (e) => { S.tellPlace = e.target.checked; save(); tellModel(); });
    $id('bonneteer_player_pronoun').addEventListener('change', (e) => { Object.assign(persona(), { pronoun: e.target.value || 'they', set: !!e.target.value }); save(); applyCast(false); });
    $id('bonneteer_edit_me').addEventListener('click', editPersona);
    $id('bonneteer_scene').addEventListener('change', (e) => setScene(e.target.value));
    $id('bonneteer_narrator').addEventListener('change', (e) => { cardConf().narrator = e.target.checked; save(); castNow = ''; applyCast(false); });
    $id('bonneteer_extras').addEventListener('change', (e) => { cardConf().extras = e.target.value; save(); });
    $id('bonneteer_apply').addEventListener('click', () => {
        cardConf().extras = $id('bonneteer_extras').value;
        save();
        castNow = '';
        applyCast(false);
    });
}

// ------------------------------------------------------------------ start

function addMenuButton() {
    const item = document.createElement('div');
    item.id = 'bonneteer_menu';
    item.className = 'list-group-item flex-container flexGap5';
    item.innerHTML = '<div class="fa-solid fa-person-walking extensionsMenuExtensionButton"></div><span>Stage</span>';
    item.title = 'Show or hide the bonneteer stage';
    item.addEventListener('click', () => showPanel(panel().hidden));
    document.getElementById('extensionsMenu')?.append(item);
}

// a button in the character editor (new and existing characters) that opens the look editor
function addCardButton() {
    const holder = document.getElementById('advanced_div')?.parentElement;
    if (!holder || document.getElementById('bonneteer_card_look')) return;
    const b = document.createElement('div');
    b.id = 'bonneteer_card_look';
    b.className = 'menu_button fa-solid fa-person';
    b.title = 'Their look on the bonneteer stage';
    b.addEventListener('click', editCard);
    holder.insertBefore(b, document.getElementById('advanced_div'));
}

function addSlashCommand() {
    const c = ctx();
    const run = (args, value) => {
        const what = String(value || '').trim() || 'toggle';
        if (what === 'show') showPanel(true);
        else if (what === 'hide') showPanel(false);
        else if (what === 'reset') fix({ reset: true });
        else if (what === 'stand') fix({ resetPoses: true });
        else if (what === 'undo') undoFix();
        else if (/^fix\b/.test(what)) {
            const text = what.slice(3).trim();
            if (text) fix({ direct: text });
            else showPanel(true).then((st) => st && showFixBar(true));
        }
        else if (what === 'replay') { const id = lastMessageId(S.playUser); if (id >= 0) playMessage(id, true); }
        else if (what === 'status') return (stage?.status() || []).map((s) => `${s.name}: ${s.doing}`).join('\n');
        else if (what === 'look') editCard();
        else if (what === 'me') editPersona();
        else if (what === 'flag') { const id = lastMessageId(true); if (id >= 0) flagMessage(id); }
        else if (/^scene\b/.test(what)) {
            const id = what.split(/\s+/)[1]?.toLowerCase();
            if (!id) return sceneOf();
            if (!SCENES.some((s) => s.id === id)) return `Scenes: ${SCENES.map((s) => s.id).join(', ')}`;
            setScene(id);
        }
        else showPanel(panel().hidden);
        return '';
    };
    try {
        c.registerSlashCommand('stage', run, [], '<span class="monospace">(show|hide|fix [what should happen]|stand|reset|undo|replay|status|look|me|flag|scene room|bedroom|outside)</span> – the bonneteer stage', true, true);
    } catch (e) {
        console.warn('bonneteer: no /stage command', e);
    }
}

jQuery(async () => {
    loadSettings();
    // which builds these are, for the flag reports (and a bug report)
    const here = (f) => fetch(new URL(f, import.meta.url)).then((r) => r.text()).catch(() => '');
    here('./manifest.json').then((t) => { try { VERSION.plugin = JSON.parse(t).version; } catch { /* left as ? */ } });
    here('./lib/VERSION').then((t) => { VERSION.stage = t.trim(); if (VERSION.stage) console.info('bonneteer stage:', VERSION.stage); });
    document.body.insertAdjacentHTML('beforeend', panelHtml());
    document.getElementById('extensions_settings2').insertAdjacentHTML('beforeend', settingsHtml());
    bindSettings();
    bindEditor();
    bindFixBar();
    makeGrip();
    addMenuButton();
    addCardButton();
    addSlashCommand();
    renderFlagList();
    watchChat();

    panel().querySelector('.bonneteer-tools').addEventListener('click', (e) => {
        const act = e.target.dataset.act;
        if (act === 'close') showPanel(false);
        else if (act === 'reset') fix({ reset: true });
        else if (act === 'fix') showFixBar(fixBar().hidden);
        else if (act === 'me') editPersona();
        else if (act === 'replay') { const id = lastMessageId(S.playUser); if (id >= 0) playMessage(id, true); }
    });
    panel().querySelector('.bonneteer-scene').addEventListener('change', (e) => setScene(e.target.value));
    window.addEventListener('resize', layout);

    const { eventSource, eventTypes } = ctx();
    eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (id) => playMessage(Number(id)));
    eventSource.on(eventTypes.USER_MESSAGE_RENDERED, (id) => playMessage(Number(id)));
    eventSource.on(eventTypes.MESSAGE_SWIPED, (id) => swiped(Number(id)));
    eventSource.on(eventTypes.MESSAGE_DELETED, (length) => deleted(Number(length)));
    eventSource.on(eventTypes.MESSAGE_EDITED, (id) => edited(Number(id)));
    eventSource.on(eventTypes.CHAT_CHANGED, () => { if (editing) closeEditor(false); applyCast(true); });
    eventSource.on(eventTypes.GROUP_UPDATED, () => applyCast(false));
    if (eventTypes.PERSONA_RENAMED) eventSource.on(eventTypes.PERSONA_RENAMED, personaRenamed);
    for (const ev of ['PERSONA_CHANGED', 'PERSONA_RENAMED', 'PERSONA_UPDATED', 'SETTINGS_UPDATED', 'CHARACTER_EDITED']) {
        if (eventTypes[ev]) eventSource.on(eventTypes[ev], () => setTimeout(() => { if (!editing) applyCast(false); }, 0));
    }

    if (S.enabled && S.open) await showPanel(true);
    else applyCast(false);
});
