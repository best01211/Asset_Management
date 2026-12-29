# 운영 DB 백업

이 PC가 매주 일요일 13시에 운영 DB를 암호화해 저장하고, 저장한 내용을 임시 DB에 되살려 원본과 같은지 확인한다. 확인에 실패하면 파일을 남기지 않고 알림 창을 띄운다. 13시에 PC가 꺼져 있었으면 다음에 켰을 때 실행한다.

## 처음 설정

저장소 폴더에서 실행한다. Docker Desktop, Node.js, `npm install`이 필요하다.

```powershell
powershell -ExecutionPolicy Bypass -File .\backup\setup.ps1
```

입력할 것은 세 가지다.

1. **연결 주소**: Supabase 대시보드 → Connect → **Session pooler**. `[YOUR-PASSWORD]`는 그대로 둔다.
2. **DB 비밀번호**: 잊었으면 대시보드의 Database Settings에서 새로 정한다. 웹과 앱은 이 비밀번호를 쓰지 않아 영향이 없다.
3. **백업 암호**: 새로 정한다. **잊으면 백업을 열 수 없으니 이 PC가 아닌 곳에 적어 둔다.**

첫 백업이 성공해야 매주 실행이 예약된다. 설정을 바꿀 때도 같은 명령을 쓴다.

## PC 밖에도 보관하기

보관할 폴더를 정하면 `-CopyTo`를 붙여 다시 설정한다. 정하기 전에는 이 PC에만 저장되므로, PC와 Supabase가 함께 망가지면 복구할 수 없다.

```powershell
powershell -ExecutionPolicy Bypass -File .\backup\setup.ps1 -CopyTo "C:\Users\이름\OneDrive\가계부 백업"
```

## 저장되는 것

`C:\Users\이름\AssetManagementBackup`에 저장한다.

| 파일 | 내용 |
|---|---|
| `files\asset-db-날짜-시각.dump.enc` | 암호화한 DB. 최근 8개와 최근 12개월의 달마다 마지막 하나를 남긴다 |
| `files\asset-db-….dump.enc.json` | 만든 시각, 파일 해시, 표별 행 수. 금액이나 거래 내용은 없다 |
| `files\asset-signing-….zip.enc` | 암호화한 앱 서명 키(`android-signing`). 키가 바뀔 때만 새로 만들고 지우지 않는다 |
| `*.secret` | DB 비밀번호와 백업 암호. 이 PC의 이 Windows 계정만 풀 수 있다 |
| `backup.log` | 실행 결과 |

- 로그인 계정은 들어가지만 로그인 세션과 일회용 토큰은 뺀다. 복구하면 다시 로그인해야 한다.
- Storage의 영수증 파일 본체는 들어가지 않는다. 2026-12-29 기준 저장된 파일은 없다.
- 연결은 암호화(`sslmode=require`)하지만 서버 인증서까지 대조하지는 않는다.

## 바로 백업하기

```powershell
powershell -ExecutionPolicy Bypass -File .\backup\backup.ps1
```

## 저장한 파일 확인하기

백업 암호를 직접 입력받아 임시 DB에 되살린다. 적어 둔 암호가 맞는지도 확인되니 가끔 해 보면 좋다.

```powershell
powershell -ExecutionPolicy Bypass -File .\backup\restore.ps1 -File <백업 파일>
```

## 실제로 복구해야 할 때

`-OpenTo`로 암호를 풀면 PostgreSQL 17의 `pg_restore`로 읽을 수 있는 파일이 나온다. 암호가 풀린 파일이니 다 쓰면 지운다.

```powershell
powershell -ExecutionPolicy Bypass -File .\backup\restore.ps1 -File <백업 파일> -OpenTo <새 파일>
```

새 Supabase 프로젝트에는 `auth`와 `storage` 스키마가 이미 있어서, `public`·`private`는 구조와 내용을 함께, `auth`는 `users`와 `identities`의 내용만 넣어야 한다. **새 Supabase 프로젝트에 넣는 과정은 아직 해 보지 않았다.** 운영 DB에 바로 덮어쓰지 말고 새 프로젝트에서 먼저 확인한다.

이 스크립트가 없어도 OpenSSL로 풀 수 있다.

```
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -in <백업 파일> -out <새 파일>
```

## 시험

```powershell
node scripts/test-database-backup.mjs --docker
```

가상 데이터로 백업, 되살리기, 틀린 비밀번호, 깨진 파일을 확인한다. `--docker`를 빼면 Docker 없이 되는 것만 확인한다.
