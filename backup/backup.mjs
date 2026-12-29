// 운영 DB를 암호화한 파일로 저장하고, 저장한 파일을 임시 DB에 되살려 원본과 같은지 확인한다.
// 보통은 backup.ps1과 restore.ps1이 이 파일을 부른다. 쓰는 법은 README.md에 있다.
import { spawn } from 'node:child_process'
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto'
import { access, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { zipSync } from 'fflate'

const IMAGE = 'postgres:17-alpine'
const SCHEMAS = ['public', 'private', 'auth', 'storage', 'supabase_migrations']
// 로그인 세션과 일회용 토큰은 되살릴 필요가 없고 새면 위험해서, 표만 남기고 내용은 뺀다.
const WITHOUT_ROWS = ['audit_log_entries', 'flow_state', 'mfa_amr_claims', 'mfa_challenges', 'oauth_authorizations',
  'oauth_client_states', 'one_time_tokens', 'refresh_tokens', 'saml_relay_states', 'sessions', 'webauthn_challenges']
const ROLES = ['anon', 'authenticated', 'authenticator', 'dashboard_user', 'service_role', 'supabase_admin',
  'supabase_auth_admin', 'supabase_storage_admin']
const DOCKER_DESKTOP = 'C:\\Program Files\\Docker\\Docker'
const NAME = /^asset-db-(\d{4}-\d{2})-\d{2}-\d{6}\.dump\.enc$/

// 암호화: `openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256`으로도 풀 수 있는 형식이다.
const deriveKey = (passphrase, salt) => pbkdf2Sync(passphrase, salt, 600000, 48, 'sha256')

export function encrypt(data, passphrase) {
  const salt = randomBytes(8)
  const key = deriveKey(passphrase, salt)
  const cipher = createCipheriv('aes-256-cbc', key.subarray(0, 32), key.subarray(32))
  return Buffer.concat([Buffer.from('Salted__'), salt, cipher.update(data), cipher.final()])
}

export function decrypt(data, passphrase) {
  if (data.subarray(0, 8).toString('latin1') !== 'Salted__') throw new Error('백업 파일이 아니거나 앞부분이 깨졌어요.')
  const key = deriveKey(passphrase, data.subarray(8, 16))
  const decipher = createDecipheriv('aes-256-cbc', key.subarray(0, 32), key.subarray(32))
  try {
    return Buffer.concat([decipher.update(data.subarray(16)), decipher.final()])
  } catch {
    throw new Error('파일을 열지 못했어요. 백업 암호가 다르거나 파일이 깨졌어요.')
  }
}

function decryptDump(data, passphrase) {
  const dump = decrypt(data, passphrase)
  // 틀린 암호가 우연히 통과해도 pg_dump 파일 머리글은 맞을 수 없다.
  if (dump.subarray(0, 5).toString('latin1') !== 'PGDMP') throw new Error('파일을 열지 못했어요. 백업 암호가 다르거나 파일이 깨졌어요.')
  return dump
}

// Supabase의 Session pooler 연결 문자열에서 비밀번호를 뺀 나머지만 읽는다.
export function readConnection(text) {
  const match = /^postgres(?:ql)?:\/\/([^:@/\s]+)(?::.*)?@([^:@/\s]+):(\d+)\/([^?\s]+)/.exec(String(text).trim())
  if (!match) throw new Error('연결 문자열을 읽지 못했어요. postgresql://로 시작하는 주소 전체를 붙여 넣어 주세요.')
  const [, user, host, port, database] = match
  if (/^db\..+\.supabase\.co$/.test(host)) throw new Error('Direct connection 주소예요. Session pooler 주소를 골라 주세요.')
  if (port === '6543') throw new Error('Transaction pooler 주소예요. 포트가 5432인 Session pooler 주소를 골라 주세요.')
  return { user, host, port, database }
}

// 최근 8개와, 최근 12개월의 달마다 마지막 하나를 남긴다. 다른 이름의 파일은 건드리지 않는다.
export function filesToRemove(names) {
  const backups = names.filter((name) => NAME.test(name)).sort().reverse()
  const keep = new Set(backups.slice(0, 8))
  const months = new Set()
  for (const name of backups) {
    const month = NAME.exec(name)[1]
    if (months.size < 12 && !months.has(month)) {
      months.add(month)
      keep.add(name)
    }
  }
  return backups.filter((name) => !keep.has(name))
}

// 표마다 행 수와 내용 해시, 사용자마다 계좌 잔액 해시를 구한다. 원본과 복원한 DB에서 같은 SQL을 쓴다.
const literal = (value) => `'${value.replaceAll("'", "''")}'`
const PROOF_SQL = `
set local timezone = 'UTC';
select format('select %L, count(*), md5(coalesce(string_agg(t::text, E''\\n'' order by t::text collate "C"), '''')) from %I.%I t',
  n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind = 'r' and n.nspname in (${SCHEMAS.map(literal).join(',')})
  and not (n.nspname = 'auth' and c.relname in (${WITHOUT_ROWS.map(literal).join(',')}))
order by 1 \\gexec
select format('select set_config(''request.jwt.claim.sub'', %L, true)', id),
  format('select %L, count(*), md5(coalesce(string_agg(b::text, E''\\n'' order by b::text collate "C"), '''')) from public.list_account_balances() b', 'balances:' || id)
from auth.users order by id \\gexec
`

// 한 시점(snapshot)에서 증거와 덤프를 함께 뜬다. 그 사이에 거래가 들어와도 둘이 어긋나지 않는다.
const DUMP_SQL = `
begin isolation level repeatable read read only;
select pg_export_snapshot() as snapshot \\gset
\\setenv SNAPSHOT :snapshot
select 'role', rolname from pg_roles where rolname !~ '^pg_' and rolname <> 'postgres' order by 2;
${PROOF_SQL}
\\! pg_dump --snapshot="$SNAPSHOT" --format=custom --no-owner ${SCHEMAS.map((name) => '--schema=' + name).join(' ')} '--exclude-table-data=auth.(${WITHOUT_ROWS.join('|')})' --file=/work/dump && touch /work/ok
commit;
`

export function readProof(text) {
  const proof = { roles: [], rows: {} }
  for (const line of text.split('\n')) {
    const [name, count, hash] = line.split('|')
    if (name === 'role') proof.roles.push(count)
    else if (hash) proof.rows[name] = { count: Number(count), hash }
  }
  return proof
}

export function differences(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((name) => before[name]?.count !== after[name]?.count || before[name]?.hash !== after[name]?.hash)
}

function run(command, args, { input, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, windowsHide: true })
    const out = []
    const err = []
    child.stdout.on('data', (chunk) => out.push(chunk))
    child.stderr.on('data', (chunk) => err.push(chunk))
    child.stdin.on('error', () => {}) // 프로그램이 먼저 끝나면 아래 종료 코드로 알린다.
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(out))
      else reject(new Error(Buffer.concat(err).toString().trim().slice(-1500) || `${command} 종료 코드 ${code}`))
    })
    child.stdin.end(input)
  })
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function dockerReady() {
  try {
    return (await run('docker', ['version', '--format', '{{.Server.Version}}'])).toString().trim() !== ''
  } catch {
    return false
  }
}

// Docker가 꺼져 있으면 켜고, 일을 마친 뒤 이 스크립트가 켠 경우에만 다시 끈다.
async function withDocker(work) {
  const started = !(await dockerReady())
  if (started) {
    console.log('Docker를 켜는 중이에요...')
    const desktop = spawn(join(DOCKER_DESKTOP, 'Docker Desktop.exe'), { detached: true, stdio: 'ignore' })
    await new Promise((resolve, reject) => desktop.once('spawn', resolve).once('error', () => reject(new Error('Docker Desktop을 찾지 못했어요.'))))
    desktop.unref()
    const deadline = Date.now() + 5 * 60 * 1000
    while (!(await dockerReady())) {
      if (Date.now() > deadline) throw new Error('Docker가 5분 안에 켜지지 않았어요. Docker Desktop을 직접 열어 오류가 있는지 봐 주세요.')
      await sleep(3000)
    }
  }
  try {
    return await work()
  } finally {
    if (started) await run(join(DOCKER_DESKTOP, 'DockerCli.exe'), ['-Shutdown']).catch(() => console.log('Docker를 끄지 못했어요. 직접 꺼 주세요.'))
  }
}

async function takeDump(settings, password) {
  const names = ['PGPASSWORD', 'PGHOST', 'PGPORT', 'PGUSER', 'PGDATABASE', 'PGSSLMODE', 'PGCONNECT_TIMEOUT']
  const script = 'psql -X -q -At -v ON_ERROR_STOP=1 -f - > /work/proof && test -f /work/ok && cat /work/proof && printf "\\0" && cat /work/dump'
  // 비밀번호는 명령줄에 남지 않게 환경 변수로만 넘기고, 풀린 덤프는 컨테이너의 메모리에만 둔다.
  const output = await run('docker', ['run', '--rm', '-i', '--tmpfs', '/work', ...names.flatMap((name) => ['-e', name]), IMAGE, 'sh', '-c', script], {
    input: DUMP_SQL,
    env: { PGPASSWORD: password, PGHOST: settings.host, PGPORT: String(settings.port), PGUSER: settings.user,
      PGDATABASE: settings.database, PGSSLMODE: settings.sslmode ?? 'require', PGCONNECT_TIMEOUT: '20' },
  })
  const end = output.indexOf(0)
  return { proof: readProof(output.subarray(0, end).toString()), dump: output.subarray(end + 1) }
}

// 네트워크가 없고 데이터를 메모리에만 두는 임시 DB에 되살린 뒤 지운다.
async function restoreAndProve(dump, roles) {
  const name = `asset-backup-check-${process.pid}-${randomBytes(3).toString('hex')}`
  await run('docker', ['run', '-d', '--rm', '--name', name, '--network', 'none', '--tmpfs', '/var/lib/postgresql/data', '--tmpfs', '/work',
    '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', IMAGE])
  const inside = (command, input) => run('docker', ['exec', '-i', name, 'sh', '-c', command], { input })
  const psql = 'psql -X -q -At -v ON_ERROR_STOP=1 -U postgres -f -'
  try {
    const deadline = Date.now() + 60 * 1000
    while (!(await inside('pg_isready -q -h 127.0.0.1').then(() => true, () => false))) {
      if (Date.now() > deadline) throw new Error('임시 DB가 켜지지 않았어요.')
      await sleep(500)
    }
    await inside('cat > /work/dump', dump)
    const contents = (await inside('pg_restore --list /work/dump')).toString()
    await inside(psql, [
      ...new Set([...ROLES, ...roles]),
    ].map((role) => `create role "${role.replaceAll('"', '""')}" nologin;`).join('\n') + `
      create schema extensions;
      create extension pgcrypto schema extensions;
      create extension "uuid-ossp" schema extensions;
      ${/ SCHEMA - public /.test(contents) ? 'drop schema public;' : ''}`)
    await inside('pg_restore -U postgres -d postgres --no-owner --exit-on-error --single-transaction /work/dump')
    return readProof((await inside(psql, `begin isolation level repeatable read read only;\n${PROOF_SQL}\ncommit;`)).toString())
  } finally {
    await run('docker', ['rm', '-f', name]).catch(() => {})
  }
}

async function writeFinished(path, data) {
  await writeFile(path + '.partial', data)
  await rename(path + '.partial', path)
}

const exists = (path) => access(path).then(() => true, () => false)
const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function stamp(date) {
  const two = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
}

// 앱 서명 키는 내용이 바뀔 때만 새 파일로 남기고, 지우지 않는다.
async function saveSigningKey(source, folder, passphrase) {
  if (!(await exists(source))) return null
  const files = {}
  for (const entry of (await readdir(source, { withFileTypes: true })).filter((item) => item.isFile()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    files[entry.name] = new Uint8Array(await readFile(join(source, entry.name)))
  }
  if (Object.keys(files).length === 0) return null
  const id = sha256(Buffer.concat(Object.entries(files).flatMap(([name, data]) => [Buffer.from(name + '\0'), data]))).slice(0, 8)
  const target = join(folder, `asset-signing-${id}.zip.enc`)
  if (!(await exists(target))) await writeFinished(target, encrypt(Buffer.from(zipSync(files)), passphrase))
  return basename(target)
}

export async function backUp({ settings, password, passphrase, signingFolder, now = new Date() }) {
  if (!password || !passphrase) throw new Error('비밀번호가 저장돼 있지 않아요. setup.ps1을 먼저 실행해 주세요.')
  return withDocker(async () => {
    console.log('운영 DB를 읽는 중이에요...')
    const { proof, dump } = await takeDump(settings, password)
    const encrypted = encrypt(dump, passphrase)

    console.log('임시 DB에 되살려 확인하는 중이에요...')
    const restored = await restoreAndProve(decryptDump(encrypted, passphrase), proof.roles)
    const wrong = differences(proof.rows, restored.rows)
    if (wrong.length > 0) throw new Error(`되살린 DB가 원본과 달라요: ${wrong.slice(0, 5).join(', ')}`)

    const name = `asset-db-${stamp(now)}.dump.enc`
    const tables = Object.fromEntries(Object.entries(proof.rows).filter(([key]) => !key.startsWith('balances:')).map(([key, row]) => [key, row.count]))
    const details = { created_at: now.toISOString(), sha256: sha256(encrypted), roles: proof.roles, tables }
    let signing = null
    for (const folder of settings.folders) {
      await mkdir(folder, { recursive: true })
      await writeFinished(join(folder, name), encrypted)
      await writeFinished(join(folder, name + '.json'), JSON.stringify(details, null, 2))
      if (sha256(await readFile(join(folder, name))) !== details.sha256) throw new Error(`저장한 파일이 깨졌어요: ${join(folder, name)}`)
      signing = await saveSigningKey(signingFolder, folder, passphrase)
      for (const old of filesToRemove(await readdir(folder))) {
        await rm(join(folder, old), { force: true })
        await rm(join(folder, old + '.json'), { force: true })
      }
    }
    return { name, bytes: encrypted.length, tables, signing }
  })
}

// 저장해 둔 파일을 다시 확인한다. 옆에 .json이 있으면 그때의 행 수와도 비교한다.
export async function check(file, passphrase) {
  const encrypted = await readFile(file)
  const details = (await exists(file + '.json')) ? JSON.parse(await readFile(file + '.json', 'utf8')) : null
  if (details && details.sha256 !== sha256(encrypted)) throw new Error('백업한 뒤에 파일 내용이 바뀌었어요.')
  const dump = decryptDump(encrypted, passphrase)
  const { rows } = await withDocker(() => restoreAndProve(dump, details?.roles ?? []))
  const wrong = Object.entries(details?.tables ?? {}).filter(([name, count]) => rows[name]?.count !== count).map(([name]) => name)
  if (wrong.length > 0) throw new Error(`행 수가 백업할 때와 달라요: ${wrong.slice(0, 5).join(', ')}`)
  return Object.fromEntries(Object.entries(rows).map(([name, row]) => [name, row.count]))
}

const summary = (tables) => `표 ${Object.keys(tables).filter((name) => !name.startsWith('balances:')).length}개, 거래 ${tables['public.transactions'] ?? 0}건`

async function main([command, ...args]) {
  const home = process.env.ASSET_BACKUP_HOME ?? join(homedir(), 'AssetManagementBackup')
  const passphrase = process.env.ASSET_BACKUP_PASSPHRASE
  const settingsFile = join(home, 'settings.json')
  if (command === 'configure') {
    const folders = [join(home, 'files'), ...args]
    await mkdir(home, { recursive: true })
    await writeFinished(settingsFile, JSON.stringify({ ...readConnection(process.env.ASSET_BACKUP_CONNECTION), folders }, null, 2))
    console.log(`보관할 폴더: ${folders.join(', ')}`)
  } else if (command === 'run') {
    const settings = JSON.parse(await readFile(settingsFile, 'utf8').catch(() => { throw new Error('설정이 없어요. setup.ps1을 먼저 실행해 주세요.') }))
    const result = await backUp({ settings, password: process.env.ASSET_BACKUP_DB_PASSWORD, passphrase,
      signingFolder: process.env.ASSET_BACKUP_SIGNING ?? fileURLToPath(new URL('../android-signing', import.meta.url)) })
    console.log(`백업하고 되살리기까지 확인했어요: ${result.name} (${Math.ceil(result.bytes / 1024)}KB, ${summary(result.tables)})`)
    console.log(result.signing ? `앱 서명 키: ${result.signing}` : '앱 서명 키 폴더가 없어 키는 저장하지 않았어요.')
  } else if (command === 'check') {
    console.log(`되살릴 수 있는 파일이에요: ${summary(await check(args[0], passphrase))}`)
  } else if (command === 'open') {
    const encrypted = await readFile(args[0])
    const plain = args[0].endsWith('.dump.enc') ? decryptDump(encrypted, passphrase) : decrypt(encrypted, passphrase)
    await writeFile(args[1], plain, { flag: 'wx' })
    console.log(`암호를 푼 파일을 만들었어요: ${args[1]}`)
  } else {
    throw new Error('쓰는 법: node backup.mjs run | check <파일> | open <파일> <새 파일>')
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}
