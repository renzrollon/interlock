// The environment a step of the settle tester runs in, and the secrets of the machine it runs on
// (change settle-tester-proof). A step is the pull request's own code, and what it writes into its
// `out` directory is posted under the account of whoever runs the tester. So a step is given what a
// command needs to start and not what the person's shell holds.
//
// - A `prepare` or `capture` step gets the variables of `STARTS_A_COMMAND`, a proxy's address and
//   git's settings, and no other.
// - A gate step may need any variable the project's suite reads, so it gets all of them but those
//   that read as a secret, by name or by a password in a URL.
// - `pass` names what a step gets all the same. The planner takes it from a profile the pull request
//   did not write alone.
//
// What a step can read for itself, such as an untracked `.env`, no environment keeps from it. So
// the scan is also given the values of `secretValues`, and refuses a file or a text that holds one.
//
// Pure: the environment and the text of a file in, names and values out.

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
// A proxy's address may hold a password, and nothing reaches the network without it. `secretValues` holds it.
const PROXY = /(?:^|_)proxy$/i
// Git's settings of a session. They are numbered and counted, so git stops when one of them is missing.
const GIT_CONFIG = /^GIT_CONFIG_/
const SECRET_SETTING = /authorization|extraheader|token|secret|passw/i

const SECRET_NAME = /token|secret|passw|passphrase|credential|cookie|(?:^|[^a-z])(?:pass|pwd|auth|keys?|apikey|pat|dsn)(?:[^a-z]|$)/i
// The working directory, and the path of a socket.
const NO_SECRET = /^(?:old)?pwd$|_sock$/i
const URL_PASSWORD = /[a-z][a-z0-9+.-]*:\/\/[^\s/@:]*:([^\s/@]+)@/i

const readsAsSecret = (name, value) => !NO_SECRET.test(name) && (SECRET_NAME.test(name) || (!PROXY.test(name) && URL_PASSWORD.test(value)))
const startsACommand = name => STARTS_A_COMMAND.has(name.toUpperCase()) || PROXY.test(name) || name.startsWith('LC_')

/**
 * `{ env, withheld }`: what of `present` a step of this phase is given, and the names of the rest.
 * `pass` names the variables it is given whatever they read as.
 */
export function stepEnvironment(present, { phase, pass = [] }) {
  const gate = phase === 'gate' || phase === 'linked-gate'
  const settings = !Object.entries(present).some(([name, value]) => GIT_CONFIG.test(name) && (SECRET_SETTING.test(value) || URL_PASSWORD.test(value)))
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

/** The `[name, value]` pairs of a `.env` file. A value with an escaped line break is given both ways. */
export function parseDotenv(text) {
  const pairs = []
  const entry = /^[ \t]*(?:export[ \t]+)?([\w.-]+)[ \t]*=[ \t]*("(?:\\[^]|[^"\\])*"|'[^']*'|[^\r\n]*)/gm
  for (const [, name, written] of String(text).matchAll(entry)) {
    const quoted = /^(["'])([^]*)\1$/.exec(written.trim())
    const value = quoted ? quoted[2] : written.replace(/(?:^|[ \t])#.*$/, '').trim()
    pairs.push([name, value])
    if (value.includes('\\n')) pairs.push([name, value.replaceAll('\\n', '\n')])
  }
  return pairs
}

const SHORTEST = 8
// A path to a secret is none, and neither is a number, a placeholder or one short plain word:
// `postgres` as a local password would refuse every text that names the database.
const PATH_VALUE = /^(?:~|\.{1,2}|[A-Za-z]:|\/(?:Users|home|root|tmp|private|var|etc|opt|usr|run|mnt|Volumes))[/\\]/
const PLAIN = /^(?:[\d.,:-]+|[A-Za-z]{1,15}|<[^>]*>|\$\{?\w+\}?)$/

/** The values, of `[name, value]` pairs, that no published text may hold. */
export function secretValues(pairs) {
  const values = new Set()
  for (const [name, given] of pairs) {
    const value = String(given ?? '').trim()
    if (!readsAsSecret(name, value) && !PROXY.test(name)) continue
    const password = URL_PASSWORD.exec(value)?.[1]
    for (const text of [password, PROXY.test(name) ? null : value]) {
      if (text && text.length >= SHORTEST && !PATH_VALUE.test(text) && !PLAIN.test(text)) values.add(text)
    }
  }
  return [...values]
}
