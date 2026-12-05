/**
 * The word pad: the team's shared words, and the next-word predictions learned
 * from every variation name the team has listed (Brien approved, 5 Dec).
 *
 * Two actions, both behind the normal credential and an approved role:
 *
 *   wordPad      -> { config, model }      a read
 *   wordPadEdit  -> { config, applied, ignored }   a write, under the lock
 *
 * The CONFIG is the tabs of words, the keys beside the numbers, the sizes and
 * the "jump to the next tab" switch. It is shared by the whole team and kept
 * as ONE Script Property (JSON): the Properties editor went read-only for
 * Brien past fifty keys, and a value is capped at 9 KB (LIMITS.md), so the
 * config is measured in UTF-8 bytes against WORDPAD_MAX_BYTES before it is
 * written and an edit that would not fit is refused with a code rather than
 * half-saved.
 *
 * Edits arrive as small INTENT ops ("add kori to Items", "move Rug to 3")
 * and are applied to whatever is stored NOW, not to the copy the phone
 * started from. Two phones adding a word each therefore both land; one
 * removing a word the other already removed is simply ignored. Last-write-
 * wins on the whole list would have thrown one person's words away.
 *
 * A retry after a lost reply must not run an op twice. addWord, removeWord,
 * addTab and removeTab are harmless twice (the second no longer applies), but
 * reset, setList, setJump and the moves always apply, so a late resend of a
 * reset would wipe words added since. Each op therefore carries the phone's
 * own id, and the ids of ops already handled are kept in CacheService for six
 * hours: a resend inside that window is skipped (WORDPAD_SEEN_PREFIX).
 *
 * The MODEL is counted from the SKUs and Order Items tabs (every shop but
 * Painting Matters, whose names are titles of paintings), tokenised the same
 * way as the prototype's builder, and cached for six hours. It is advisory:
 * if it cannot be built the pad still works from its own words, and the
 * failure is a warning, never a refusal.
 */

var WORDPAD_PROP = 'WORDPAD_CONFIG';
/**
 * Under the 9 KB Script Property value cap, with room to spare. In UTF-8
 * BYTES, which is what the cap counts: a word in another script takes two to
 * four bytes a character, so counting characters let a config through that
 * setProperty then refused.
 */
var WORDPAD_MAX_BYTES = 8000;
var WORDPAD_LIMITS = {
  tabs: 10,
  wordsPerTab: 60,
  tabName: 20,
  word: 30,
  units: 12,
  unit: 8,
  sizes: 24,
  size: 20,
  ops: 50
};
var WORDPAD_MODEL_KEY = 'wordpad:model:v1';
var WORDPAD_MODEL_TTL_S = 21600; // Six hours, CacheService's maximum.
var WORDPAD_MODEL_CHUNK = 90000; // Under the 100 KB per-value cap.
/** CacheService key prefix for the ids of ops already handled (resend guard). */
var WORDPAD_SEEN_PREFIX = 'wordpad:op:';
var WORDPAD_SEEN_TTL_S = 21600;
/** Shops whose variation names are not words to predict from. */
var WORDPAD_SKIP_SHOPS = { PM: 1 };

/** The suggested set, as approved in the prototype. A fresh copy every call. */
function wordPadDefault_() {
  return {
    version: 0,
    units: ['x', 'cm', '-', '*', 'mtr', 'pcs', 'L', 'Ltr', '( )'],
    sizes: ['(40x40cm)', '(45x45cm)', '(50x50cm)', '(30x50cm)', '(60x60cm)', '(220x270cm)', '(270x220cm)',
      '(150x220cm)', '(60x90cm)', '(120x180cm)', '(40x40x10cm)'],
    tabs: [
      { n: 'Items', w: ['Seat cushion', 'Cushion', 'Cushion with insert', 'Kantha quilt', 'Quilt', 'Quilt cover',
        'Pouf', 'Bedsheet', 'Table cloth', 'Rug', 'Mat', 'Table', 'Side table', 'Stool', 'Chair', 'Storage box',
        'Basket', 'Tray', 'Bowl', 'Plate', 'Glass', 'Jar', 'Pot', 'Lamp', 'Rack', 'Organizer', 'Coaster',
        'Chopping board', 'Bag'] },
      { n: 'Material', w: ['velvet', 'cotton', 'jute', 'marble', 'wood', 'mango wood', 'sheesham', 'rattan',
        'copper', 'brass', 'glass', 'ceramic', 'cast iron', 'stainless steel', 'enamel', 'plastic', 'HDPE',
        'leather', 'mother of pearl', 'stone'] },
      { n: 'Colour', w: ['white', 'black', 'grey', 'green', 'blue', 'pink', 'orange', 'red', 'yellow', 'cream',
        'beige', 'brown', 'gold', 'silver', 'navy', 'indigo', 'mustard', 'emerald', 'turquoise', 'floral',
        'assorted', 'clear'] },
      { n: 'Style', w: ['small', 'medium', 'large', 'jumbo', 'mini', 'round', 'square', 'rectangle', 'oval',
        'single', 'double', 'embroidered', 'patchwork', 'printed', 'handmade', 'foldable', 'stackable',
        'with pompoms', 'with tassels'] },
      { n: 'Offer', w: ['Set of', 'Bundle of', 'with', 'w/', 'free gift', 'w/ free gift', 'as is', 'display',
        'brand new', 'random design', 'each', 'pair'] }
    ],
    jump: true
  };
}

/** One word or name, tidied: single spaces, trimmed. */
function wordPadClean_(s) {
  return String(s === undefined || s === null ? '' : s).replace(/\s+/g, ' ').trim();
}

function wordPadLower_(s) {
  return wordPadClean_(s).toLowerCase();
}

/**
 * A word, a tab name or a key is plain printable text of a bounded length.
 * Throws TS-WPD-01 to -03 naming what was wrong, so the phone can say it.
 */
function wordPadCheckText_(value, max, what) {
  var s = wordPadClean_(value);
  if (!s) throw fail_('TS-WPD-01', 'An empty ' + what + ' cannot be saved.');
  if (s.length > max) throw fail_('TS-WPD-02', 'The ' + what + ' "' + s.slice(0, 40) + '" is longer than ' + max + ' characters.');
  // No control characters; anything else a person can type is allowed.
  if (/[\u0000-\u001f\u007f]/.test(s)) throw fail_('TS-WPD-03', 'The ' + what + ' contains a control character.');
  return s;
}

/**
 * The stored config, or the suggested set when none has been saved.
 *
 * A stored value that does not parse, or parses to the wrong shape, is
 * reported (TS-WPD-05) and replaced by the suggested set for this read: the
 * pad must work, and the next edit writes a good copy over it.
 */
function wordPadConfig_() {
  var raw = '';
  try {
    raw = PropertiesService.getScriptProperties().getProperty(WORDPAD_PROP) || '';
  } catch (e) {
    warn_('TS-WPD-04', 'Could not read ' + WORDPAD_PROP + ': ' + e);
    return wordPadDefault_();
  }
  if (!raw) return wordPadDefault_();
  try {
    return wordPadValidate_(JSON.parse(raw));
  } catch (e) {
    warn_('TS-WPD-05', WORDPAD_PROP + ' could not be read back (' + String(e && e.message || e).slice(0, 120) +
      '); the suggested words are served until the next edit saves a good copy.');
    return wordPadDefault_();
  }
}

/** The UTF-8 length of a string, as the Properties cap counts it. */
function wordPadBytes_(s) {
  var n = 0;
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) { n += 4; i++; }
    else n += 3;
  }
  return n;
}

/**
 * The stored config for an EDIT, read strictly.
 *
 * The read path (wordPadConfig_) falls back to the suggested set on any
 * trouble so the pad always works. The write path must not: applying ops to
 * that fallback and saving it would replace the team's words with the
 * suggested set. So a read that throws is a retryable refusal (TS-WPD-24: the
 * phone keeps the edit queued), and only a property that is truly absent
 * starts from the suggested set. A value that will not parse is copied whole
 * into the Log tab first (TS-WPD-25), so nothing is lost, and then repaired.
 */
function wordPadConfigForEdit_() {
  var raw;
  try {
    raw = PropertiesService.getScriptProperties().getProperty(WORDPAD_PROP);
  } catch (e) {
    throw fail_('TS-WPD-24', 'Could not read the word pad to change it (' + String(e && e.message || e).slice(0, 120) +
      '). Nothing was changed; the phone sends it again.');
  }
  if (raw === null || raw === undefined || raw === '') return wordPadDefault_();
  try {
    return wordPadValidate_(JSON.parse(raw));
  } catch (e) {
    warn_('TS-WPD-25', WORDPAD_PROP + ' could not be read back for an edit (' + String(e && e.message || e).slice(0, 120) +
      '); its old value is in the Log tab (word_pad_backup) and is replaced by this edit.');
    logEvent_('', 'word_pad_backup', '', String(raw), 'backup', 20000);
    return wordPadDefault_();
  }
}

/**
 * The whole config, checked: shape, counts, lengths, no duplicates, and the
 * JSON under WORDPAD_MAX_BYTES. Returns a clean copy or throws a code.
 */
function wordPadValidate_(c) {
  if (!c || typeof c !== 'object' || !Array.isArray(c.tabs)) throw fail_('TS-WPD-06', 'The word pad has no tabs.');
  var L = WORDPAD_LIMITS;
  if (c.tabs.length === 0) throw fail_('TS-WPD-07', 'The word pad needs at least one tab.');
  if (c.tabs.length > L.tabs) throw fail_('TS-WPD-08', 'The word pad can hold at most ' + L.tabs + ' tabs.');
  var seenTabs = {};
  var tabs = c.tabs.map(function (t) {
    var n = wordPadCheckText_(t && t.n, L.tabName, 'tab name');
    if (seenTabs[n.toLowerCase()]) throw fail_('TS-WPD-09', 'Two tabs are called "' + n + '".');
    seenTabs[n.toLowerCase()] = 1;
    var words = Array.isArray(t.w) ? t.w : [];
    if (words.length > L.wordsPerTab) throw fail_('TS-WPD-10', 'The tab "' + n + '" can hold at most ' + L.wordsPerTab + ' words.');
    // The same word twice in one tab is one key. Across tabs it is allowed:
    // the suggested set has Glass (an item) and glass (a material). New words
    // are checked across every tab when they are added (addWord).
    var seenWords = {};
    return {
      n: n,
      w: words.map(function (w) { return wordPadCheckText_(w, L.word, 'word'); })
        .filter(function (w) { var k = w.toLowerCase(); if (seenWords[k]) return false; seenWords[k] = 1; return true; })
    };
  });
  var list = function (arr, max, each, what) {
    var a = Array.isArray(arr) ? arr : [];
    if (a.length > max) throw fail_('TS-WPD-12', 'At most ' + max + ' ' + what + '.');
    var seen = {};
    return a.map(function (v) { return wordPadCheckText_(v, each, what.replace(/s$/, '')); })
      .filter(function (v) { var k = v.toLowerCase(); if (seen[k]) return false; seen[k] = 1; return true; });
  };
  var out = {
    version: Math.max(0, Math.floor(Number(c.version) || 0)),
    units: list(c.units, L.units, L.unit, 'keys beside the numbers'),
    sizes: list(c.sizes, L.sizes, L.size, 'sizes'),
    tabs: tabs,
    jump: c.jump !== false
  };
  var size = wordPadBytes_(JSON.stringify(out));
  if (size > WORDPAD_MAX_BYTES) {
    throw fail_('TS-WPD-13', 'The word pad would be ' + size + ' bytes, over the ' + WORDPAD_MAX_BYTES +
      ' that one setting can hold. Remove some words first.');
  }
  return out;
}

/** The tab whose name matches, case-insensitively, or -1. */
function wordPadTabIndex_(c, name) {
  var k = wordPadLower_(name);
  for (var i = 0; i < c.tabs.length; i++) if (c.tabs[i].n.toLowerCase() === k) return i;
  return -1;
}

/** Where a word already is anywhere on the pad, or null. */
function wordPadFind_(c, word) {
  var k = wordPadLower_(word);
  for (var i = 0; i < c.tabs.length; i++) {
    for (var j = 0; j < c.tabs[i].w.length; j++) if (c.tabs[i].w[j].toLowerCase() === k) return { tab: i, at: j };
  }
  return null;
}

function wordPadClamp_(to, len) {
  var n = Math.floor(Number(to));
  if (!isFinite(n)) n = len;
  return Math.max(0, Math.min(len, n));
}

/**
 * Apply intent ops to a config. Pure: returns a new config and which ops ran.
 *
 * Each op is checked for shape first (a malformed op refuses the whole batch,
 * TS-WPD-16 to -19, since it means a broken client). An op that is well formed but
 * no longer applies — the word is already there, the tab was renamed away,
 * the tab (or the tab list) is full now — is IGNORED, not an error: that is
 * the other phone's edit winning, which is the point of merging by intent.
 * Refusing the batch instead would throw away its other, valid ops.
 *
 * `skip` marks ops already handled by an earlier send (by index); they are
 * ignored too.
 */
function wordPadApply_(config, ops, skip) {
  if (!Array.isArray(ops)) throw fail_('TS-WPD-14', 'wordPadEdit needs a list of ops.');
  if (ops.length > WORDPAD_LIMITS.ops) throw fail_('TS-WPD-15', 'At most ' + WORDPAD_LIMITS.ops + ' changes at once.');
  var L = WORDPAD_LIMITS;
  var c = JSON.parse(JSON.stringify(config));
  var applied = 0;
  var ignored = [];
  ops.forEach(function (op, index) {
    if (!op || typeof op !== 'object') throw fail_('TS-WPD-16', 'Change ' + (index + 1) + ' is not an object.');
    if (skip && skip[index]) { ignored.push(index); return; }
    var ran = false;
    var t, f, i, word;
    switch (op.op) {
      case 'addWord':
        word = wordPadCheckText_(op.word, L.word, 'word');
        t = wordPadTabIndex_(c, wordPadCheckText_(op.tab, L.tabName, 'tab name'));
        if (t >= 0 && !wordPadFind_(c, word) && c.tabs[t].w.length < L.wordsPerTab) {
          var at = op.to === undefined || op.to === null ? c.tabs[t].w.length : wordPadClamp_(op.to, c.tabs[t].w.length);
          c.tabs[t].w.splice(at, 0, word);
          ran = true;
        }
        break;
      case 'removeWord':
        word = wordPadCheckText_(op.word, L.word, 'word');
        t = wordPadTabIndex_(c, wordPadCheckText_(op.tab, L.tabName, 'tab name'));
        f = wordPadFind_(c, word);
        if (t >= 0 && f && f.tab === t) { c.tabs[t].w.splice(f.at, 1); ran = true; }
        break;
      case 'moveWord':
        word = wordPadCheckText_(op.word, L.word, 'word');
        t = wordPadTabIndex_(c, wordPadCheckText_(op.tab, L.tabName, 'tab name'));
        f = wordPadFind_(c, word);
        if (t >= 0 && f && f.tab === t) {
          var moved = c.tabs[t].w.splice(f.at, 1)[0];
          c.tabs[t].w.splice(wordPadClamp_(op.to, c.tabs[t].w.length), 0, moved);
          ran = true;
        }
        break;
      case 'renameTab':
        var from = wordPadCheckText_(op.from, L.tabName, 'tab name');
        var to = wordPadCheckText_(op.to, L.tabName, 'tab name');
        t = wordPadTabIndex_(c, from);
        i = wordPadTabIndex_(c, to);
        if (t >= 0 && (i < 0 || i === t)) { c.tabs[t].n = to; ran = true; }
        break;
      case 'addTab':
        var name = wordPadCheckText_(op.name, L.tabName, 'tab name');
        if (wordPadTabIndex_(c, name) < 0 && c.tabs.length < L.tabs) {
          var where = op.to === undefined || op.to === null ? c.tabs.length : wordPadClamp_(op.to, c.tabs.length);
          c.tabs.splice(where, 0, { n: name, w: [] });
          ran = true;
        }
        break;
      case 'removeTab':
        t = wordPadTabIndex_(c, wordPadCheckText_(op.name, L.tabName, 'tab name'));
        // The last tab stays: a pad with no tabs has nowhere to add a word.
        if (t >= 0 && c.tabs.length > 1) { c.tabs.splice(t, 1); ran = true; }
        break;
      case 'moveTab':
        t = wordPadTabIndex_(c, wordPadCheckText_(op.name, L.tabName, 'tab name'));
        if (t >= 0) {
          var tab = c.tabs.splice(t, 1)[0];
          c.tabs.splice(wordPadClamp_(op.to, c.tabs.length), 0, tab);
          ran = true;
        }
        break;
      case 'setList':
        if (op.list !== 'units' && op.list !== 'sizes') throw fail_('TS-WPD-17', 'setList is for units or sizes, not ' + JSON.stringify(op.list) + '.');
        if (!Array.isArray(op.values)) throw fail_('TS-WPD-18', 'setList needs a list of values.');
        c[op.list] = op.values.map(function (v) { return wordPadClean_(v); });
        ran = true;
        break;
      case 'setJump':
        c.jump = op.value === true || op.value === 'true';
        ran = true;
        break;
      case 'reset':
        var fresh = wordPadDefault_();
        fresh.version = c.version;
        c = fresh;
        ran = true;
        break;
      default:
        throw fail_('TS-WPD-19', 'Unknown word pad change: ' + JSON.stringify(op.op) + '.');
    }
    if (ran) applied++;
    else ignored.push(index);
  });
  if (applied > 0) c.version = Number(c.version || 0) + 1;
  // Checked after the ops, against the result: limits and the 9 KB cap.
  return { config: wordPadValidate_(c), applied: applied, ignored: ignored };
}

/**
 * The write. Runs under the script lock (WRITE_ACTIONS), reads the latest
 * stored config, applies the ops to it and stores the result.
 */
function wordPadEdit_(baseVersion, rawOps, user) {
  var ops = rawOps;
  if (typeof ops === 'string') {
    try { ops = JSON.parse(ops); } catch (e) { throw fail_('TS-WPD-20', 'wordPadEdit ops are not JSON.'); }
  }
  var seen = wordPadSeen_(ops);
  var current = wordPadConfigForEdit_();
  var result = wordPadApply_(current, ops, seen.skip);
  if (result.applied > 0) {
    try {
      PropertiesService.getScriptProperties().setProperty(WORDPAD_PROP, JSON.stringify(result.config));
    } catch (e) {
      throw fail_('TS-WPD-21', 'Could not save the word pad: ' + e);
    }
  }
  wordPadMarkSeen_(seen);
  if (result.applied > 0) {
    logEvent_((user && user.name) || '', 'word_pad', '',
      result.applied + ' change(s) from v' + (Number(baseVersion) || 0) + ' -> v' + result.config.version +
      (result.ignored.length ? ', ' + result.ignored.length + ' no longer applied' : ''), 'ok');
  }
  return { config: result.config, applied: result.applied, ignored: result.ignored, base_version: Number(baseVersion) || 0 };
}

/**
 * Which ops of this send were handled already, by the phone's op id.
 * Best effort: with no cache an op is applied as before.
 */
function wordPadSeen_(ops) {
  var out = { skip: {}, keys: [] };
  if (!Array.isArray(ops)) return out;
  var keyAt = {};
  ops.forEach(function (op, i) {
    var id = op && typeof op === 'object' ? op.id : null;
    if (typeof id === 'string' && /^[A-Za-z0-9_-]{6,64}$/.test(id)) {
      keyAt[i] = WORDPAD_SEEN_PREFIX + id;
      out.keys.push(keyAt[i]);
    }
  });
  if (!out.keys.length) return out;
  try {
    var got = CacheService.getScriptCache().getAll(out.keys) || {};
    Object.keys(keyAt).forEach(function (i) {
      if (got[keyAt[i]]) out.skip[i] = true;
    });
  } catch (e) {
    // No cache: apply as if new.
  }
  return out;
}

/** Remember this send's op ids, after it has been saved. */
function wordPadMarkSeen_(seen) {
  if (!seen || !seen.keys.length) return;
  try {
    var put = {};
    seen.keys.forEach(function (k) { put[k] = '1'; });
    CacheService.getScriptCache().putAll(put, WORDPAD_SEEN_TTL_S);
  } catch (e) {
    // Costs only the resend guard.
  }
}

/** The read: config always; the model if it can be had. */
function wordPad_() {
  var model = { start: [], next: {}, next2: {} };
  try {
    model = wordPadModel_();
  } catch (e) {
    warn_('TS-WPD-22', 'Word pad predictions could not be built: ' + String(e && e.message || e).slice(0, 200));
  }
  return { config: wordPadConfig_(), model: model };
}

/* ---------------------------------------------------------------------------
   The model: what word follows what, in the team's own variation names.
   The same tokenisation and classes as the prototype's build.py, so the pad
   behaves on the phone as it did in the approved prototype.
   --------------------------------------------------------------------------- */

var WORDPAD_PAINT_ = /^[A-Za-z][A-Za-z ]+ - \d+\s*x\s*\d+\s*cm$/i;
var WORDPAD_IDENT_ = /^\s*[A-Z]{1,4}\d{1,3}[A-Z]?(?=[\s:\-(]|$)[\s:\-]*/;
var WORDPAD_PHRASES_ = ['seat cushion', 'cushion with insert', 'kantha quilt', 'quilt cover', 'side table',
  'table cloth', 'storage box', 'chopping board', 'mango wood', 'cast iron', 'stainless steel', 'mother of pearl',
  'set of', 'bundle of', 'free gift', 'with free gift', 'as is', 'brand new', 'random design', 'smoke grey',
  'free gifts', 'with free gifts'];
var WORDPAD_DIM_ = /^\(?\d+(\.\d+)?\s*(cm)?(\s*[x\*]\s*\d+(\.\d+)?\s*(cm)?){1,2}\s*(cm|mm|m|inch|in)?\)?$/i;
var WORDPAD_NU_ = /^\(?\d+(\.\d+)?\s*(cm|mm|ml|l|ltr|litre|liter|pcs|pc|inch|inches|in|kg|g|oz|tier|pairs?|seater|w|v|x)\)?$/i;
var WORDPAD_NUM_ = /^\d+(\.\d+)?$/;
var WORDPAD_TOK_SRC_ = "\\(?\\d+(?:\\.\\d+)?(?:\\s*cm)?(?:\\s*[x\\*]\\s*\\d+(?:\\.\\d+)?(?:\\s*cm)?){1,2}\\s*(?:cm|mm|inch|in)?\\)?" +
  "|\\d+(?:\\.\\d+)?\\s?(?:cm|mm|ml|ltr|litre|liter|pcs|pc|inches|inch|kg|tier|pairs|pair|seater|l|g|oz|w)\\b" +
  "|[A-Za-z0-9][A-Za-z0-9'\\.]*";

/** Python's str.strip('().'): those characters off both ends. */
function wordPadStrip_(t) {
  return String(t).replace(/^[().]+/, '').replace(/[().]+$/, '');
}

/** A variation name as words and known phrases, sizes kept whole. */
function wordPadTokenize_(name) {
  var re = new RegExp(WORDPAD_TOK_SRC_, 'gi');
  var toks = (String(name).match(re) || []).map(wordPadStrip_).filter(function (t) { return t; });
  var phrases = WORDPAD_PHRASES_.slice().sort(function (a, b) { return b.split(' ').length - a.split(' ').length; });
  var low = toks.map(function (t) { return t.toLowerCase(); });
  var out = [];
  var i = 0;
  while (i < toks.length) {
    var hit = null;
    for (var p = 0; p < phrases.length; p++) {
      var w = phrases[p].split(' ');
      if (low.slice(i, i + w.length).join(' ') === phrases[p] && i + w.length <= toks.length) { hit = w.length; break; }
    }
    if (hit) { out.push(toks.slice(i, i + hit).join(' ')); i += hit; }
    else { out.push(toks[i]); i++; }
  }
  return out;
}

/** <DIM>, <NUM_UNIT>, <NUM>, or null for a word. */
function wordPadClass_(t) {
  var tl = String(t).toLowerCase();
  if (WORDPAD_DIM_.test(tl) && /[x\*]/.test(tl)) return '<DIM>';
  if (WORDPAD_NU_.test(tl.replace(/ /g, ''))) return '<NUM_UNIT>';
  if (WORDPAD_NUM_.test(tl)) return '<NUM>';
  return null;
}

function wordPadNorm_(t) {
  var c = wordPadClass_(t);
  if (c === '<DIM>') return String(t).toLowerCase().replace(/\s+/g, '').replace(/\*/g, 'x').replace(/cmx/g, 'x');
  if (c) return String(t).toLowerCase().replace(/\s+/g, '');
  return String(t).toLowerCase();
}

/** The names to learn from: identifiers off, paintings and junk out, each name once. */
function wordPadNames_(skuRows, itemRows) {
  var raw = [];
  (skuRows || []).forEach(function (r) {
    if (r && !WORDPAD_SKIP_SHOPS[String(r.shop_id)]) raw.push(r.variant);
  });
  (itemRows || []).forEach(function (r) {
    if (r && !WORDPAD_SKIP_SHOPS[String(r.shop_id)]) raw.push(r.variation);
  });
  var names = [];
  var seen = {};
  raw.forEach(function (n) {
    n = String(n === undefined || n === null ? '' : n).trim();
    if (!n || n.toLowerCase() === 'default') return;
    var n2 = n.replace(WORDPAD_IDENT_, '').trim();
    if (WORDPAD_PAINT_.test(n2) || WORDPAD_PAINT_.test(n)) return;
    if (!/[A-Za-z]/.test(n2)) return;
    var k = n2.toLowerCase().replace(/\s+/g, ' ');
    if (seen[k]) return;
    seen[k] = 1;
    names.push(n2);
  });
  return names;
}

/**
 * A counter that keeps first-seen order, like Python's Counter.
 *
 * A Map, not an object: an object lists integer-like keys ("1", "2") before
 * every other key whatever order they arrived in, which reordered ties among
 * numbers and made predictions differ from the approved prototype's.
 */
function wordPadCount_(m, k, by) {
  m.set(k, (m.get(k) || 0) + (by === undefined ? 1 : by));
}

/** Counter.most_common: by count, ties in first-seen order. */
function wordPadMostCommon_(m) {
  var entries = [];
  m.forEach(function (v, k) { entries.push([k, v, entries.length]); });
  return entries.sort(function (a, b) { return (b[1] - a[1]) || (a[2] - b[2]); })
    .map(function (e) { return [e[0], e[1]]; });
}

/** The counter of a key in a map of counters, made on first use. */
function wordPadSub_(m, k) {
  if (!m.has(k)) m.set(k, new Map());
  return m.get(k);
}

/** Recent names sent with the model, for the AI name's examples. */
var WORDPAD_RECENT_MAX = 40;
var WORDPAD_DAY_MS = 86400000;

/** A SKU row's listing time in ms, or 0 when it has none. */
function wordPadRowTime_(r) {
  var t = Date.parse(isoOf_(r && r.created_at));
  return isNaN(t) ? 0 : t;
}

var WORDPAD_IRREGULAR_ = {
  knife: 'knives', leaf: 'leaves', shelf: 'shelves', half: 'halves', loaf: 'loaves', life: 'lives', wife: 'wives',
  wolf: 'wolves', child: 'children', person: 'people', man: 'men', woman: 'women', foot: 'feet', tooth: 'teeth',
  mouse: 'mice', goose: 'geese', glass: 'glasses', box: 'boxes', dish: 'dishes', potato: 'potatoes', tomato: 'tomatoes'
};

/**
 * A name or a word in the house form, for counting only: "with" is "w/",
 * "and" is "&", "pieces" is "pcs", so "Cushion with insert" counts the
 * names written "Cushion w/ insert" (as the Shorten chip and the snapper
 * write them).
 */
function wordPadHouse_(s) {
  return String(s).toLowerCase()
    .replace(/(^|[^a-z0-9])with(?=$|[^a-z0-9])/g, '$1w/')
    .replace(/(^|[^a-z0-9])and(?=$|[^a-z0-9])/g, '$1&')
    .replace(/(^|[^a-z0-9])pieces?(?=$|[^a-z0-9])/g, '$1pcs')
    .replace(/\s+/g, ' ').trim();
}

/**
 * How often each pad word was used in names listed in the last 7 and 30
 * days: { 'seat cushion': [7-day count, 30-day count] }, by the word in
 * lower case, every word of the config present (0 when unused). A name
 * counts once per word; a plural ("plates", "knives") counts for its word,
 * and the house abbreviations match the long forms (wordPadHouse_). Painting
 * Matters is left out as for the model.
 */
function wordPadUsage_(skuRows, config, now) {
  var t = (now || new Date()).getTime();
  var out = {};
  var pats = [];
  var esc = function (x) { return x.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&'); };
  ((config && config.tabs) || []).forEach(function (tab) {
    (tab.w || []).forEach(function (w) {
      var k = wordPadLower_(w);
      if (!k || Object.prototype.hasOwnProperty.call(out, k)) return;
      out[k] = [0, 0];
      var h = wordPadHouse_(k);
      var alts = [esc(h) + '(e?s)?'];
      // An irregular plural of the last word: "knife" counts "knives".
      var m = /^(.*?)([a-z]+)$/.exec(h);
      if (m && WORDPAD_IRREGULAR_[m[2]]) alts.push(esc(m[1] + WORDPAD_IRREGULAR_[m[2]]));
      pats.push([k, new RegExp('(^|[^a-z0-9])(?:' + alts.join('|') + ')(?=$|[^a-z0-9])')]);
    });
  });
  (skuRows || []).forEach(function (r) {
    if (!r || WORDPAD_SKIP_SHOPS[String(r.shop_id)]) return;
    var at = wordPadRowTime_(r);
    if (!at || at > t + WORDPAD_DAY_MS || t - at > 30 * WORDPAD_DAY_MS) return;
    var name = wordPadHouse_(String(r.variant === undefined || r.variant === null ? '' : r.variant)
      .replace(WORDPAD_IDENT_, ''));
    if (!name) return;
    var week = t - at <= 7 * WORDPAD_DAY_MS;
    pats.forEach(function (p) {
      if (p[1].test(name)) {
        out[p[0]][1]++;
        if (week) out[p[0]][0]++;
      }
    });
  });
  return out;
}

/**
 * The newest names the team listed, identifiers off, each once, at most
 * WORDPAD_RECENT_MAX: examples of the team's style for the AI name.
 */
function wordPadRecent_(skuRows) {
  var rows = [];
  (skuRows || []).forEach(function (r, i) {
    if (!r || WORDPAD_SKIP_SHOPS[String(r.shop_id)]) return;
    rows.push({ r: r, at: wordPadRowTime_(r), i: i });
  });
  rows.sort(function (a, b) { return (b.at - a.at) || (b.i - a.i); });
  var out = [];
  var seen = {};
  for (var j = 0; j < rows.length && out.length < WORDPAD_RECENT_MAX; j++) {
    var n = String(rows[j].r.variant === undefined || rows[j].r.variant === null ? '' : rows[j].r.variant).trim();
    var n2 = n.replace(WORDPAD_IDENT_, '').replace(/\s+/g, ' ').trim();
    if (!n2 || n2.toLowerCase() === 'default' || !/[A-Za-z]/.test(n2) || WORDPAD_PAINT_.test(n2)) continue;
    var k = n2.toLowerCase();
    if (seen[k]) continue;
    seen[k] = 1;
    out.push(n2.slice(0, 60));
  }
  return out;
}

/**
 * The model, from rows. Pure, so it is tested on fixture rows.
 * { start: [[word, n]], next: { ctx: [[word, n]] }, next2: { 'a b': [[word, n]] },
 *   usage: { word: [7 days, 30 days] }, recent: [name] }
 */
function wordPadModelFrom_(skuRows, itemRows, config, now) {
  var names = wordPadNames_(skuRows, itemRows);
  var disp = new Map();
  var seqs = [];
  names.forEach(function (n) {
    var seq = [];
    wordPadTokenize_(n).forEach(function (t) {
      var k = wordPadNorm_(t);
      var c = wordPadClass_(t);
      wordPadCount_(wordPadSub_(disp, k), c ? String(t).replace(/\s+/g, '').replace(/\*/g, 'x') : t);
      seq.push([k, c || k]);
    });
    if (seq.length) seqs.push(seq);
  });
  var D = function (k) { return disp.has(k) ? wordPadMostCommon_(disp.get(k))[0][0] : k; };
  var price = /^\d+\.\d\d$/;

  var start = new Map(), nxt = new Map(), nxt2 = new Map();
  seqs.forEach(function (seq) {
    wordPadCount_(start, seq[0][0]);
    for (var i = 0; i < seq.length - 1; i++) {
      wordPadCount_(wordPadSub_(nxt, seq[i][1]), seq[i + 1][0]);
      if (i >= 1) wordPadCount_(wordPadSub_(nxt2, seq[i - 1][1] + ' ' + seq[i][1]), seq[i + 1][0]);
    }
  });

  // Words as themselves; a class as its two most common concrete forms.
  var expand = function (counter, n) {
    var agg = new Map();
    counter.forEach(function (v, k) {
      if (!price.test(k)) wordPadCount_(agg, wordPadClass_(k) || k, v);
    });
    var out = [];
    var ranked = wordPadMostCommon_(agg);
    for (var r = 0; r < ranked.length && out.length < n; r++) {
      var k = ranked[r][0];
      if (k.charAt(0) === '<') {
        var forms = new Map();
        counter.forEach(function (v, f) { if (wordPadClass_(f) === k && !price.test(f)) forms.set(f, v); });
        wordPadMostCommon_(forms).slice(0, 2).forEach(function (fc) { out.push([D(fc[0]), fc[1]]); });
      } else {
        out.push([D(k), ranked[r][1]]);
      }
    }
    return out.slice(0, n);
  };

  var sagg = new Map();
  start.forEach(function (v, k) { wordPadCount_(sagg, wordPadClass_(k) || k, v); });
  var S = [];
  wordPadMostCommon_(sagg).slice(0, 12).forEach(function (kv) {
    var k = kv[0];
    if (k.charAt(0) === '<') {
      var forms = new Map();
      start.forEach(function (v, f) { if (wordPadClass_(f) === k) forms.set(f, v); });
      wordPadMostCommon_(forms).slice(0, 3).forEach(function (fc) { S.push([D(fc[0]), fc[1]]); });
    } else {
      S.push([D(k), kv[1]]);
    }
  });
  S.sort(function (a, b) { return b[1] - a[1]; });

  var total = function (cnt) { var s = 0; cnt.forEach(function (v) { s += v; }); return s; };
  var NX = {};
  nxt.forEach(function (cnt, c) {
    if (total(cnt) >= 3) NX[c.charAt(0) === '<' ? c : D(c).toLowerCase()] = expand(cnt, 6);
  });
  var N2 = {};
  nxt2.forEach(function (cnt, c) {
    if (total(cnt) >= 4) N2[c] = expand(cnt, 5);
  });
  return {
    names_used: seqs.length, start: S, next: NX, next2: N2,
    usage: wordPadUsage_(skuRows, config || wordPadDefault_(), now),
    recent: wordPadRecent_(skuRows)
  };
}

/**
 * The model, cached for six hours and chunked under CacheService's 100 KB
 * value cap. A missing chunk is a miss and the model is rebuilt; a put that
 * fails costs only speed.
 */
function wordPadModel_() {
  var cache = null;
  try {
    cache = CacheService.getScriptCache();
    var head = cache.get(WORDPAD_MODEL_KEY);
    if (head) {
      var parts = Number(head);
      var keys = [];
      for (var i = 0; i < parts; i++) keys.push(WORDPAD_MODEL_KEY + ':' + i);
      var got = parts > 0 ? cache.getAll(keys) : {};
      var joined = '';
      var whole = parts > 0;
      for (var j = 0; j < parts; j++) {
        var piece = got[WORDPAD_MODEL_KEY + ':' + j];
        if (piece === null || piece === undefined) { whole = false; break; }
        joined += piece;
      }
      if (whole) {
        try { return JSON.parse(joined); } catch (e) { /* rebuild */ }
      }
    }
  } catch (e) {
    cache = null;
  }

  // The words counted are the config's as it is now; a word added after
  // this build has no count yet, and the phone then says nothing about it.
  var model = wordPadModelFrom_(readAll_(TAB_SKUS), readAll_(TAB_ORDER_ITEMS), wordPadConfig_(), new Date());
  model.built = new Date().toISOString();

  if (cache) {
    try {
      var text = JSON.stringify(model);
      var payload = {};
      var n = 0;
      for (var k = 0; k < text.length; k += WORDPAD_MODEL_CHUNK) {
        payload[WORDPAD_MODEL_KEY + ':' + n] = text.substring(k, k + WORDPAD_MODEL_CHUNK);
        n++;
      }
      payload[WORDPAD_MODEL_KEY] = String(n);
      cache.putAll(payload, WORDPAD_MODEL_TTL_S);
    } catch (e) {
      warn_('TS-WPD-23', 'Could not cache the word pad predictions: ' + e);
    }
  }
  return model;
}
