/**
 * Times Sister.gs's verify + decrypt of a 1 MB blob in plain node, with no
 * Apps Script stubs: sisterOpen_ is pure JS over typed arrays, so this is
 * the code Apps Script runs. Run it as Apps Script's V8 is closest to, too:
 *
 *   node apps-script/test/sister-bench.cjs [bytes]
 *   node --jitless apps-script/test/sister-bench.cjs [bytes]
 *
 * Prints one JSON line: { bytes, base64_chars, ms, phases, jitless }. run.cjs runs it --jitless and
 * asserts the time.
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const DIR = path.join(__dirname, '..')
const code = ['Errors.gs', 'Sister.gs'].map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')).join('\n')
// Only what the phase markers touch outside the pure-JS cipher: one property write per phase.
const props = {}
const PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => props[k], setProperty: (k, v) => { props[k] = v } }) }
const withScriptLockOptional_ = (ms, fn) => fn()
const load = new Function('PropertiesService', 'withScriptLockOptional_', code + '\nreturn { sisterOpen_: sisterOpen_, bytesOfHex_: bytesOfHex_, ' +
  'startRun: function () { SISTER_RUN_ = { t0: Date.now(), phase: "", phaseStart: Date.now(), phases: [] }; }, ' +
  'timings: function () { var t = sisterTimings_(); SISTER_RUN_ = null; return t; } };')
const gs = load(PropertiesService, withScriptLockOptional_)
props.SISTER_DEPLOY = JSON.stringify({ run: { phase: 'claimed' } })

const N = Number(process.argv[2]) || 1024 * 1024
const keyHex = crypto.randomBytes(32).toString('hex')
const hmac = (k, d) => crypto.createHmac('sha256', k).update(d).digest()
const key = Buffer.from(keyHex, 'hex')
const kenc = hmac(key, 'enc'), kmac = hmac(key, 'mac')
const nonce = crypto.randomBytes(16)
// JSON text with non-ASCII, the shape a real blob decrypts to.
const unit = 'function f() { return "café ✓ 送货"; }\r\n'
// About N bytes of JSON: whole units, then ASCII padding to exactly N.
const doc = (s) => Buffer.from(JSON.stringify({ s: s }), 'utf8')
const per = Buffer.byteLength(JSON.stringify(unit)) - 2
let body = unit.repeat(Math.floor((N - 8) / per))
body += 'x'.repeat(Math.max(0, N - doc(body).length))
const pt = doc(body)
const ct = Buffer.alloc(pt.length)
for (let i = 0, n = 0; i < pt.length; i += 32, n++) {
  const c = Buffer.alloc(4); c.writeUInt32BE(n)
  const ks = hmac(kenc, Buffer.concat([nonce, c]))
  for (let j = 0; j < 32 && i + j < pt.length; j++) ct[i + j] = pt[i + j] ^ ks[j]
}
const blob = Buffer.concat([Buffer.from('SDv1'), nonce, ct, hmac(kmac, Buffer.concat([nonce, ct]))])
const b64 = blob.toString('base64').replace(/(.{76})/g, '$1\n') + '\n'

const t = process.hrtime.bigint()
// Inside a "run", as in Apps Script: the phase markers and the time guard (every 1024 blocks) included.
gs.startRun()
const out = gs.sisterOpen_(gs.bytesOfHex_(keyHex), b64)
JSON.parse(out)
const phases = gs.timings()
const ms = Number(process.hrtime.bigint() - t) / 1e6
if (out !== Buffer.from(pt).toString('utf8')) throw new Error('decrypted text differs')
console.log(JSON.stringify({ bytes: pt.length, base64_chars: b64.length, ms: Math.round(ms), phases: phases.trim(), jitless: process.execArgv.indexOf('--jitless') >= 0 }))
