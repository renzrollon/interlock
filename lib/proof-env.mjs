// The environment a step of the settle tester runs in (change settle-tester-proof). A step is the pull request's own code, and what it writes into its
// `out` directory is posted under the account of whoever runs the tester. So a step is given what a
// command needs to start and not what the person's shell holds.
//
// - A `prepare` or `capture` step gets the variables of `STARTS_A_COMMAND`, a proxy's address and
//   git's settings, and no other.
// - A gate step may need any variable the project's suite reads, so it gets all of them but those
//   that read as a secret, by name, by a password in the value or by the value's own shape.
// - `pass` names what a step gets all the same. The planner takes it from a profile the pull request
//   did not write alone.
//
// What a step can read for itself, such as an untracked `.env`, no environment keeps from it. The
// scan does not look for those values, because it would have to read them, and this bundle reads no
// credential (SECURITY.md). The brief names those files instead, before anything runs.
//
// Pure: the environment in, the step's own out. No value is kept, printed or compared with a text.

import { secretsIn } from './batch-issue.mjs'

const STARTS_A_COMMAND = new Set([
  ...['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'PWD', 'TMPDIR', 'TMP', 'TEMP', 'TZ', 'LANG', 'LANGUAGE'],
  ...['TERM', 'COLORTERM', 'NO_COLOR', 'FORCE_COLOR', 'CI', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'],
  // The network of a sandbox or a company: without these a step reaches no host at all.
  'SANDBOX_RUNTIME',
  ...['NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE', 'GIT_SSL_CAINFO'],
  // Where a tool chain is installed.
  ...['JAVA_HOME', 'ANDROID_HOME', 'NVM_DIR', 'VOLTA_HOME', 'PNPM_HOME', 'PYENV_ROOT', 'GOPATH', 'CARGO_HOME', 'RUSTUP_HOME'],
  ...['PLAYWRIGHT_BROWSERS_PATH', 'PUPPETEER_EXECUTABLE_PATH', 'CHROME_PATH', 'DOCKER_HOST'],
  ...['SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA']
])
// A proxy's address may hold a password, and nothing reaches the network without it.
const PROXY = /(?:^|_)proxy$/i
// Git's settings of a session. They are numbered and counted, so git stops when one of them is missing.
const GIT_CONFIG = /^GIT_CONFIG_/
const SECRET_SETTING = /authorization|extraheader|token|secret|passw/i

// A secret's word often ends a name with nothing before it (`SSHPASS`, `PRIVATEKEY`), as a few harmless words do.
const RUN_IN = /(?<!ask|by|com|don|hot|mon|tur)(?:keys?|pass)$/i
const SECRET_NAME = /token|secret|passw|passphrase|credential|cookie|webhook|connection_?str|authori[sz]ation|bearer|jwt|(?:^|[^a-z])(?:pass|psw|pwd|auth|keys?|apikey|pat|dsn)(?:[^a-z]|$)/i
// The working directory, and the path of a socket.
const NO_SECRET = /^(?:old)?pwd$|_sock$/i
// A URL's user name as long as this is a token (`https://<token>@host`), and no person's.
const URL_TOKEN = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]{16,}@/i
const URL_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:[^\s/@]+@/i
// One field of a connection string: `Server=db;Password=…`.
const PASSWORD_FIELD = /(?:^|[;&?\s])(?:password|pwd|accountkey|sharedaccess(?:key|signature)|secret)\s*=\s*[^\s;&]/i

const holdsSecret = value => URL_PASSWORD.test(value) || URL_TOKEN.test(value) || PASSWORD_FIELD.test(value) || secretsIn(value).length > 0
const readsAsSecret = (name, value) => !NO_SECRET.test(name) && (SECRET_NAME.test(name) || RUN_IN.test(name) || (!PROXY.test(name) && holdsSecret(value)))
const startsACommand = name => STARTS_A_COMMAND.has(name.toUpperCase()) || PROXY.test(name) || name.startsWith('LC_')

/**
 * `{ env, withheld }`: what of `present` a step of this phase is given, and the names of the rest.
 * `pass` names the variables it is given whatever they read as.
 */
export function stepEnvironment(present, { phase, pass = [] }) {
  const gate = phase === 'gate' || phase === 'linked-gate'
  const settings = !Object.entries(present).some(([name, value]) => GIT_CONFIG.test(name) && (SECRET_SETTING.test(value) || holdsSecret(value)))
  const lets = (name, value) => (GIT_CONFIG.test(name) ? settings : gate ? !readsAsSecret(name, value) : startsACommand(name))
  const env = {}
  const withheld = []
  for (const [name, value] of Object.entries(present)) {
    if (value === undefined) continue
    if (pass.includes(name) || lets(name, value)) env[name] = value
    else withheld.push(name)
  }
  return { env, withheld: withheld.sort() }
}
