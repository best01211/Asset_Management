// 암호화·보관 규칙을 확인하고, --docker를 붙이면 가상 데이터로 백업부터 복원까지 실제로 해 본다.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backUp, check, decrypt, differences, encrypt, filesToRemove, readConnection, readProof } from '../backup/backup.mjs'

const passphrase = '시험용 백업 암호 1234'
const folder = await mkdtemp(join(tmpdir(), 'asset-backup-test-'))
const source = 'asset-backup-test-source'
const docker = (args, input) => execFileSync('docker', args, { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 1e8 })

try {
  // 암호화한 내용은 같은 암호로만 열리고, 깨진 파일은 거절한다.
  const secret = Buffer.from('가계부 백업 내용')
  const encrypted = encrypt(secret, passphrase)
  assert.deepEqual(decrypt(encrypted, passphrase), secret)
  assert.ok(!encrypted.includes(secret))
  assert.throws(() => decrypt(Buffer.from('PGDMP'), passphrase), /백업 파일이 아니/)
  assert.throws(() => decrypt(encrypted.subarray(0, -1), passphrase), /열지 못했어요/)

  // 이 스크립트가 없어도 openssl로 열 수 있다.
  await writeFile(join(folder, 'sample.enc'), encrypted)
  const openssl = process.platform === 'win32' ? 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe' : 'openssl'
  assert.deepEqual(execFileSync(openssl, ['enc', '-d', '-aes-256-cbc', '-pbkdf2', '-iter', '600000', '-md', 'sha256',
    '-in', join(folder, 'sample.enc'), '-pass', 'stdin'], { input: passphrase + '\n' }), secret)

  // 비밀번호는 저장할 값에 들어가지 않고, 백업에 쓸 수 없는 주소는 거절한다.
  const pooler = { user: 'postgres.abc', host: 'aws-0-ap-northeast-2.pooler.supabase.com', port: '5432', database: 'postgres' }
  for (const password of ['[YOUR-PASSWORD]', 'p@ss:w/rd']) {
    assert.deepEqual(readConnection(` postgresql://postgres.abc:${password}@${pooler.host}:5432/postgres?sslmode=require `), pooler)
  }
  assert.throws(() => readConnection('postgresql://postgres:x@db.abc.supabase.co:5432/postgres'), /Session pooler/)
  assert.throws(() => readConnection(`postgresql://postgres.abc:x@${pooler.host}:6543/postgres`), /Session pooler/)
  assert.throws(() => readConnection('https://abc.supabase.co'), /읽지 못했어요/)

  // 최근 8개와 달마다 마지막 하나(12개월)를 남기고, 다른 파일은 건드리지 않는다.
  const weekly = Array.from({ length: 70 }, (_, week) => `asset-db-${new Date(Date.UTC(2026, 0, 4 + week * 7)).toISOString().slice(0, 10)}-120000.dump.enc`)
  const removed = filesToRemove([...weekly, '사진.jpg', 'asset-signing-1234abcd.zip.enc', weekly[0] + '.json'])
  const kept = weekly.filter((name) => !removed.includes(name))
  assert.deepEqual(kept.slice(-8), weekly.slice(-8))
  assert.equal(new Set(kept.map((name) => name.slice(9, 16))).size, 12)
  assert.ok(removed.every((name) => weekly.includes(name)))
  assert.deepEqual(filesToRemove(weekly.slice(0, 8)), [])

  // 행 수가 같아도 내용이 다르거나 표가 빠지면 알아챈다.
  const proof = readProof('role|anon\npublic.a|2|aa\npublic.b|0|bb\n12345678-0000-4000-8000-000000000001\nbalances:x|1|cc\n')
  assert.deepEqual(proof.roles, ['anon'])
  assert.deepEqual(differences(proof.rows, proof.rows), [])
  assert.deepEqual(differences(proof.rows, readProof('public.a|2|xx\nbalances:x|1|cc').rows), ['public.a', 'public.b'])
  console.log('Verified encryption, connection settings, retention, and proof comparison.')

  if (process.argv.includes('--docker')) {
    const owner = '12345678-0000-4000-8000-000000000001'
    docker(['run', '-d', '--rm', '--name', source, '-p', '127.0.0.1:0:5432', '--tmpfs', '/var/lib/postgresql/data', '-e', 'POSTGRES_PASSWORD=test-only', 'postgres:17-alpine'])
    const port = docker(['port', source, '5432']).trim().split(':').pop()
    for (let tries = 0; ; tries += 1) {
      try { docker(['exec', source, 'pg_isready', '-q', '-h', '127.0.0.1']); break } catch (error) { if (tries > 60) throw error }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    const migrations = new URL('../supabase/migrations/', import.meta.url)
    const names = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()
    const sql = [`
      create role anon nologin; create role authenticated nologin; create role service_role nologin; create role extra_role nologin;
      create schema auth;
      create table auth.users(id uuid primary key, email text);
      create table auth.sessions(id uuid primary key, user_id uuid references auth.users(id));
      create table auth.mfa_amr_claims(session_id uuid references auth.sessions(id));
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
      grant usage on schema auth to anon,authenticated,extra_role;
      create schema storage;
      create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
      create table storage.objects(id uuid default gen_random_uuid() primary key,bucket_id text references storage.buckets(id),name text);
      alter table storage.objects enable row level security;
      grant usage on schema storage to authenticated;
      create schema supabase_migrations; create table supabase_migrations.schema_migrations(version text primary key);
      create schema if not exists private;
      insert into auth.users values('${owner}','test@example.com');
      insert into auth.sessions values(gen_random_uuid(),'${owner}');
      insert into auth.mfa_amr_claims select id from auth.sessions;`]
    for (const name of names) sql.push('begin;', await readFile(new URL(name, migrations), 'utf8'), `insert into supabase_migrations.schema_migrations values('${name}'); commit;`)
    sql.push(`
      grant usage on schema public to authenticated;
      set role authenticated;
      select set_config('request.jwt.claim.sub','${owner}',false);
      select public.create_krw_payment_account('시험 은행','asset') as bank, public.create_krw_expense_category('시험 식비') as category \\gset
      select public.record_account_opening_balance(:'bank','25000','2024-01-01T00:00:00+09:00');
      select public.create_pending_expense('시험 구매',4500,'2024-01-02T09:00:00+09:00','cash',:'bank',:'category') as draft \\gset
      select public.approve_pending_expense(:'draft',1,gen_random_uuid());`)
    docker(['exec', '-i', source, 'psql', '-X', '-q', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres'], sql.join('\n'))

    const inSource = (query) => docker(['exec', source, 'psql', '-X', '-At', '-U', 'postgres', '-c', query]).trim()
    const transactions = inSource("select count(*), string_agg(merchant, ',' order by occurred_at) from public.transactions")
    assert.equal(transactions, '2|초기 잔액,시험 구매')

    const signingFolder = join(folder, 'signing')
    await mkdir(signingFolder)
    await writeFile(join(signingFolder, 'test.keystore'), 'not a real key')
    const folders = [join(folder, 'files'), join(folder, 'copy')]
    const settings = { host: 'host.docker.internal', port, user: 'postgres', database: 'postgres', sslmode: 'disable', folders }
    const input = { settings, password: 'test-only', passphrase, signingFolder }

    // 비밀번호가 틀리면 파일을 남기지 않는다.
    await assert.rejects(backUp({ ...input, password: 'wrong' }), /password authentication failed/)
    assert.deepEqual((await readdir(folder)).sort(), ['sample.enc', 'signing'])

    const result = await backUp(input)
    assert.equal(result.tables['public.transactions'], 2)
    assert.equal(result.tables['auth.users'], 1)
    assert.ok(!('auth.sessions' in result.tables))
    for (const place of folders) {
      assert.deepEqual((await readdir(place)).sort(), [result.name, result.name + '.json', result.signing].sort())
    }

    // 저장한 파일을 따로 확인한다. 세션은 표만 있고 내용은 없다.
    const file = join(folders[1], result.name)
    const counts = await check(file, passphrase)
    assert.equal(counts['public.transactions'], 2)
    assert.equal(counts[`balances:${owner}`], 1)
    const dump = decrypt(await readFile(file), passphrase)
    const sessions = docker(['run', '--rm', '-i', 'postgres:17-alpine', 'sh', '-c', 'pg_restore --data-only --schema=auth --file=-'], dump)
    assert.ok(sessions.includes('COPY auth.users') && !sessions.includes('COPY auth.sessions'))

    await assert.rejects(check(file, '틀린 암호'), /열지 못했어요/)
    const damaged = await readFile(file)
    damaged[damaged.length >> 1] ^= 1
    await writeFile(file, damaged)
    await assert.rejects(check(file, passphrase), /바뀌었어요/)
    assert.equal(docker(['ps', '-aq', '--filter', 'name=asset-backup-check']).trim(), '')
    console.log(`Verified backup and restore of ${names.length} migrations, ${Object.keys(result.tables).length} tables, and account balances.`)
  }
} finally {
  if (process.argv.includes('--docker')) try { docker(['rm', '-f', source]) } catch { /* 켜지지 않았으면 지울 것도 없다. */ }
  await rm(folder, { recursive: true, force: true })
}
