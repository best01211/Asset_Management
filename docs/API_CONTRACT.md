# Q79 거래 승인 API 계약 (MVP v0.1)

## 설계 범위와 전제
- 범위: KRW 신용카드·체크카드·현금 구매 승인 및 검토, 카테고리 분할, 초기 잔액·대조, 카드 대금 납부, 본인 계좌 이체, 구매 환불.
- 후속 범위에는 카드사 명세서 기반 할부 정산, 대출, 외환, 주식, 영수증 품목별 배분 및 확정 거래의 일반 정정이 포함된다.
- 인증: Supabase Auth 사용자 세션 기반. 모든 RPC의 user_id는 `auth.uid()`만 신뢰한다.
- 결제 알림 자동 수집은 Android Kotlin 네이티브 계층에서 담당. 웹과 모바일은 공통 거래 API를 사용.

## 계정 모델
- `financial_accounts.kind`: `asset`, `liability`, `expense`, `income`, `equity`.
- `credit_card` 구매 → payment account: `liability`(카드 미지급금), category expense account: `expense`.
- `debit_card` / `cash` 구매 → payment account: `asset`(예금/현금), category expense account: `expense`.
- 사용자는 필요한 계정과 카테고리를 사전 생성한다. 원화 자산·부채 계좌의 초기 잔액과 카드 대금 납부를 기록할 수 있다.
- KRW 원화: `amount_minor`는 양의 정수 원 단위, 0/음수는 불허.

## 알림 수집 및 복구 API

`POST /api/notification-events`는 이벤트와 대기 거래 후보를 하나의 DB 트랜잭션에서 처리한다. 웹은 인증 쿠키를, Android는 Supabase 사용자 액세스 토큰을 `Authorization: Bearer <token>`으로 보낸다.

실패한 파싱의 요청 예시

```json
{
  "device_event_id": "galaxy-s23plus:app-event-stable-id",
  "source_package": "com.example.cardapp",
  "received_at": "2026-11-25T08:00:00+09:00",
  "extraction": { "status": "failed", "error_code": "missing_fields" }
}
```

- 실패 코드는 `unrecognized_format`, `missing_fields`, `ambiguous_payment` 중 하나다. 원문 또는 추가 필드는 허용하지 않는다. 날짜는 시간대가 포함된 ISO 8601 형식이다.
- 파싱 성공 또는 수동 복구 시 같은 이벤트 정보와 `extraction.status: "parsed"`를 보낸다. `extraction`에는 `merchant`, `amount_minor`, `occurred_at`, `payment_method`, `payment_account_id`, `category_id`가 필요하다. 선택 필드 `card_id`로 결제한 카드를 정한다. `card_id`가 `null`이면 카드 없이 계좌에서 결제한 것이다. `card_id`를 보내지 않은 체크카드(`debit_card`) 결제는 그 통장에 연결된 사용 중인 체크카드가 한 장뿐일 때 그 카드로 채운다. 신용카드 결제는 그 신용카드로 채운다. 통장에 연결되지 않은 카드를 보내면 `400 INVALID_INPUT`이다.
- 저장 또는 재전송 성공은 HTTP `200`과 `event_id`, `status`, `pending_transaction_id`, `error_code`를 반환한다. 상태는 `candidate_ready` 또는 `parse_failed`다. 계좌나 카테고리를 다시 골라야 할 때는 `parse_failed`와 `account_category_mismatch`를 반환한다.
- 이벤트 키, 출처 패키지, 최초 수신 시각을 기기에서 재전송마다 유지한다. 같은 이벤트에 일치하는 후보를 다시 제출하면 기존 후보 ID를 반환한다. 출처·최초 수신 시각 또는 이미 연결된 후보의 내용이 달라지면 `409 NOTIFICATION_EVENT_CONFLICT`를 반환한다.
- 다른 이벤트 키는 결제 항목이 같아도 각각의 대기 후보를 생성한다. 결제 중복 검토는 별도 흐름이다. 사용자 승인 전까지 확정 원장에는 반영하지 않는다.

`GET /api/notification-events`는 현재 사용자의 복구 대상만 반환한다. `events`에는 `event_id`, `device_event_id`, `source_package`, `received_at`, `status`, `error_code`가 포함된다. 이미 후보가 연결된 이벤트는 제외하며, 기존 미처리 이벤트의 상태는 `received`다. `limit` 기본값은 50이고 범위는 1~100이다. 다음 페이지는 `next_cursor`의 `before_received_at`과 `before_id`를 쿼리에 함께 넣어 조회한다.

### 기존 알림 이벤트 RPC
`supabase.rpc('record_notification_event', { p_device_event_id, p_source_package, p_received_at, p_payload })`

최소 예시:
```json
{
  "p_device_event_id": "galaxy-s23plus:app-event-stable-id",
  "p_source_package": "com.example.cardapp",
  "p_received_at": "2026-11-24T13:05:00+09:00",
  "p_payload": { "merchant": "스타벅스", "amount_text": "5,500원" }
}
```
결과: 이벤트 UUID. 같은 사용자의 같은 `device_event_id` 재전송은 동일 UUID 반환. **이벤트 ID는 재시도에 안정적이어야 하며 결제의 고유 승인번호와 동일하다고 단정하면 안 된다.** 서버 측 allowlist/알림 출처 검증 강화는 Android 연동 단계의 필수 후속 작업.

## Android 앱 API

모든 웹 API는 브라우저 쿠키 외에 `Authorization: Bearer <Supabase 액세스 토큰>`도 받는다(`src/lib/supabase/server.ts`). 앱은 이 토큰으로 기존 API(`GET /api/pending-transactions`, `POST /api/pending-transactions/batch-approve`, `GET /api/pending-transactions/options`, `GET /api/transactions`)를 그대로 쓰고, 아래 앱 전용 API를 더 쓴다. 앱 번들에는 공개용 publishable key만 들어간다.

- `GET /api/mobile/home`: 홈 한 화면에 필요한 값. `spent_minor`(이번 달 예산 기준 확정 지출. `get_monthly_budget`의 `spent_minor`로, 할부 결제는 전체 금액 대신 이번 달 청구되는 회차 원금과 수수료만 넣는다. 웹 홈의 '이번 달 실제 남은 예산'과 같은 값), `budget_minor`(월 예산 총액, 없으면 null), `review`(`count`, `duplicate_count`, `won_minor`), `recovery_count`(복구할 알림 수), `recurring`(오늘 이후 남은 정기 결제 3건), `recent`(이번 달 최근 확정 거래 5건). 조회에 실패한 항목은 null이다.
- `POST /api/mobile/quick-entry`: `+` 지출 입력. 본문은 `request_id`(UUID), `merchant`, `amount_minor`(양의 정수), `occurred_at`, `payment_method`, `payment_account_id`, `category_id`, 선택 `card_id`. 웹과 같은 `create_manual_pending_expense`로 초안을 만들고 곧바로 `approve_pending_expense`로 승인한다(사용자가 직접 입력한 지출이므로 저장이 곧 승인). 같은 `request_id` 재전송은 같은 거래를 돌려준다. 승인에 실패하면 초안은 승인 대기 목록에 남고 오류와 `pending_transaction_id`를 반환한다.
- 앱의 거래 고치기는 웹과 같은 규칙과 API를 쓴다. 승인 대기 거래는 `PATCH /api/pending-transactions/{pendingId}`로 금액·가게·날짜·결제 수단·카테고리를 바로 고친다. 확정 거래는 금액·가게·날짜를 바꿀 수 없어서, 앱이 `POST /api/account-activity`(`kind: "purchase_reversal"`, 정해진 사유 `앱에서 금액·가게·날짜 고침`)로 정정한 뒤 같은 `request_id`의 `POST /api/mobile/quick-entry`로 고친 거래를 새로 만든다. 새 거래 저장이 실패하면 다시 저장할 때 정정은 같은 사유라 재생되고 새 거래만 다시 시도한다. 카테고리는 `PATCH /api/transactions/{id}/category`, 메모·태그는 `PATCH /api/transactions/{id}`로 바꾼다.
- `GET /api/mobile/recommend?category_id=&merchant=&amount=`: 웹 카드 혜택 추천과 같은 계산(`recommend`)으로 보유 카드별 예상 혜택을 혜택 큰 순서로 `results`에 반환한다. `merchant`는 60자 이내 가게 이름(선택)이며 약관의 가게 이름 조건에 쓴다. 결과에는 혜택 방식 문장 `how`, 남은 횟수 `times_text`, 최소 결제액 `min_purchase_minor`가 들어간다. `rate_bps`와 `flat_minor`는 이미 설치된 앱을 위해 남겨 둔다. `categories`는 지난 지출이 많은 순서다.
  결제 금액과 관계없이 `places`(지금 혜택이 있는 곳, 최근 90일에 많이 간 순서), `waiting`(실적 미달이나 횟수·한도 소진으로 지금은 못 받는 곳), `rest`(그 밖의 곳에서 쓸 카드 또는 `null`)도 반환한다. 각 항목은 `title`, `names`, `how`, `condition`, `left`, `visits`, `card_id`, `card_name`이다. 원장에는 아무것도 쓰지 않는다.
- `POST /api/mobile/notifications`: 앱이 알림에서 읽은 값을 보낸다. 본문은 `device_event_id`, `source_package`, `received_at`, `card_id`(사용자가 그 앱에 연결한 카드. 한 앱에 카드가 여러 장이면 앱이 알림의 카드 끝 4자리로 고르고, 고르지 못하면 `card_id` 없이 `failure: 'ambiguous_payment'`로 보내 웹 복구 목록에서 카드를 고르게 한다. 카드를 연결하기 전에 온 결제 알림은 폰에 30일 보관했다가 연결하면 보낸다), `parsed`(`merchant`, `amount_minor`, `occurred_at`) 또는 `failure`(`unrecognized_format`·`missing_fields`·`ambiguous_payment`). 서버가 카드에서 결제 계좌·결제 방식(신용카드 → `credit_card`, 체크카드 → `debit_card`)을 정하고, 카테고리는 `suggest_expense_category`가 가게 이름 분류 규칙이나 같은 가게의 최근 확정 내역(2건 이상이고 분류가 모두 같을 때)에서 찾은 것을 쓰고, 없으면 `미분류`·`기타`·`기타 지출` 카테고리를 쓴다. 카드나 카테고리를 정하지 못하거나 내용의 형식이 맞지 않으면 실패 이벤트로 저장해 웹 복구 목록에 보인다. `400 INVALID_INPUT`은 `device_event_id`·`source_package`·`received_at`이 잘못돼 저장할 수 없을 때만 돌려주며, 앱은 이때 알림을 지우지 않고 폰에 보관한다. 저장은 `POST /api/notification-events`와 같은 `ingest_notification_event`라 재전송·충돌 규칙이 같다. 알림 원문은 보내지 않는다.
- 체크카드 출금 묶기: 카드 앱의 신용카드 대기 거래와 은행 앱의 출금이 같은 금액이고 1분 안이며, 그 계좌의 하나뿐인 체크카드가 신용카드와 같은 카드사(카드 이름의 괄호 속 이름)이면, 어느 알림이 먼저 와도 거래를 그 체크카드와 계좌로 바꾸고 출금을 묶는다. 후보가 둘 이상이거나 사용자가 카드를 직접 고친 거래는 바꾸지 않는다. 확정된 신용카드 거래도 바꾸지 않고, `GET /api/bank-movements`의 `credit_purchase_id`, `credit_purchase_status`, `credit_purchase_transaction_id`로 알려만 준다. 묶인 거래를 제외하거나 금액·계좌를 고치거나 확정 뒤 정정하면 출금은 확인 목록으로 돌아간다.
- 입출금 확인: `GET /api/mobile/bank-movements`와 `GET /api/bank-movements`는 `cards`(활성 체크카드의 `id`, `name`, `account_id`)와 거래마다 `suggestion`을 준다. `suggestion`은 `kind`(`transit_bill` 교통대금, `payback` 카드 페이백), `action`, `category_id`, `category_name`, `card_id`, `card_name`이며 짐작할 수 없으면 `null`이다. `POST`는 `action: 'expense'`일 때만 `card_id`를 받고, 그 통장의 활성 체크카드여야 한다(아니면 `CARD_ACCOUNT_MISMATCH`). 카드를 보내면 체크카드 결제로 기록하고 출금을 그 거래에 묶는다.
- `PATCH /api/transactions/cards`는 카드 없이 통장에서 나간 지출(`purchase_cash`)에도 그 통장의 체크카드를 붙이거나 뗀다. 원장 분개는 바뀌지 않는다.

`전체` 메뉴 앱 화면은 아래 읽기 API를 쓴다. 모두 웹 화면과 같은 RPC와 `src/lib` 계산을 서버에서 돌려 화면에 바로 쓸 값을 돌려준다. 금액은 원 단위 정수 문자열이고, 알 수 없는 값은 null이다.

- `GET /api/mobile/menu`: 전체 메뉴 옆 숫자. `income_minor`(이번 달 받은 수입), `recurring_left`(이번 달 남은 정기 결제 건수), `goals_active`(진행 중 목표 수), `statement_due`(가장 가까운 미납 명세서 납부일).
- `GET /api/mobile/assets`: `asset_workspace` + 투자 장부로 `netWorth`. 순자산(`net_minor`, 잔액 모르는 계좌가 있으면 null이고 `known_net_minor`와 `unknown`을 함께 준다), 현금·계좌, 투자 평가액과 시세 시각, 부채(카드 대금·대출, 대출은 금리와 다음 상환).
- `GET /api/mobile/budget?month=YYYY-MM`: `read_budget_workspace` + `analyzeBudget`. 남은 예산·사용률과 대분류별 쓴 돈·예산·`version`·상태(`over`·`warning`·`normal`·`unknown`·`unset`)·지난달 쓴 돈. 응답의 `categories[].id`는 대분류 ID다. 기존 앱은 이를 `category_id`로 보내도 된다. 금액 바꾸기는 `PUT /api/budgets`(`month`, `group_id`, `amount_minor`, `expected_version`).
- `GET /api/mobile/income?month=YYYY-MM`: `income_workspace`. 받은 수입 합계·건수, 지난달 합계, 정기 수입 상태(`recurringStatus`), 받은 수입 목록, 입력에 쓸 분류·계좌. 웹 수입 화면처럼 투자 장부의 순배당도 수입에 넣는다. 입력은 `POST /api/income` `{ action: 'record' }`.
- `GET /api/mobile/recurring?month=YYYY-MM`: `read_recurring_month` + `monthTotals`. 원화 예정·결제됨·남은 합계와 회차 목록(상태, D-day).
- `GET /api/mobile/investments`: `read_investment_workspace` + `replay`·`holdings`. 평가액·원금·손익·수익률, 종목별 평가액·수익률, 올해 배당, 마지막 시세 시각. 시세 새로 받기는 `POST /api/investments/workspace` `{ action: 'refresh' }`.
- `GET /api/mobile/goals`: `goals_workspace` + `goalProgress`. 목표별 모은 금액·진행률·매달 필요한 금액·예상 달성 월·상태. 저축·꺼내기는 `POST /api/goals` `{ action: 'contribute' }`(꺼내기는 음수 금액).
- `GET /api/mobile/closing?month=YYYY-MM`: `get_monthly_financial_closing`(최신 거래 기준)으로 지출·수입·순자산·저축률과 지난달 대비, 많이 쓴 카테고리 6개, 확정 여부.
- `GET /api/mobile/statements?month=YYYY-MM`: `statement_workspace`. 카드별 명세서(단계, 납부 상태, 청구·납부·남은 금액, 혜택, 출금 계좌)와 그달 할부, 출금 계좌 목록. 「납부했어요」는 `POST /api/card-statements` `{ action: 'manual' }`(확정 명세서만).
- `GET /api/mobile/assistant`: 저장된 대화, 오늘 물어본 횟수, 하루 한도, 설정 여부.
- `POST /api/mobile/assistant`: `request_id`(UUID), `question`(500자 이내). 웹 비서는 도구를 브라우저에서 돌리지만 앱은 그럴 수 없어서, 서버가 웹과 같은 장부 스냅샷(최근 13개월 거래, 예산, 수입, 목표, 카드 혜택)을 만들고 `runTool`로 도구를 돌린 뒤 답과 숫자 카드를 저장해 돌려준다. 하루 한도·중복 요청 규칙은 `POST /api/assistant`와 같다.
- 이체는 `POST /api/account-activity` `{ kind: 'own_transfer' }`를 그대로 쓴다(선택지는 `GET /api/account-activity`).

## 미승인 거래 생성 API
`POST /api/pending-transactions`

```json
{
  "merchant": "스타벅스",
  "amount_minor": 5500,
  "occurred_at": "2026-11-24T13:05:00+09:00",
  "payment_method": "credit_card",
  "payment_account_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  "category_id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  "notification_event_id": null
}
```

성공 `201`:
```json
{ "pending_transaction_id":"<uuid>", "status":"pending_review" }
```
- API는 현재 인증된 사용자의 `create_pending_expense` RPC를 호출한다.
- 웹 수동 입력은 `request_id`를 추가할 수 있다. 알림 이벤트를 연결하지 않은 수동 요청에서 같은 UUID와 원본 내용으로 재시도하면 현재 거래 상태와 기존 ID를 반환하고, 내용이 다르면 `409 MANUAL_REQUEST_CONFLICT`를 반환한다.
- 새 Android 수집·재제출은 한 번의 `POST /api/notification-events`를 사용한다. 이 경로는 실패를 별도로 저장하고 대기 후보 중복을 막는다.
- 하나의 이벤트에 둘 이상의 대기 거래가 연결되는 것을 `(user_id, notification_event_id)` 유니크 제약으로 차단한다. 이 제약 때문에 **한 이벤트에 여러 건의 결제가 함께 포함되는 카드앱 형식**은 추후 별도 구조 설계가 필요하다.

## 연결된 거래 검토 목록

`GET /api/pending-transactions`는 인증된 웹 세션에 속한 거래를 반환한다. `status`는 `pending_review`(기본), `duplicate_suspected`, `confirmed`, `dismissed` 중 하나다. 거래 시각과 ID의 내림차순이며 `limit` 기본값은 25, 범위는 1~100이다. 다음 페이지가 있으면 반환된 `next_cursor.before_occurred_at`과 `next_cursor.before_id`를 함께 보낸다.

`transactions`의 각 항목에는 가맹점, 결제 수단, 거래 시각과 통화, 계좌·카테고리 ID 및 이름, 상태와 버전이 포함된다. `bank_withdrawal`은 은행 앱이 알린 출금이 이 거래에 묶여 있으면 `true`이며, 그 출금은 거래와 함께 확정된다. `amount_minor`는 큰 정수의 정확도를 유지하기 위해 문자열로 반환한다. 세션이 없으면 `401 UNAUTHORIZED`, 목록 조회에 실패하면 `500 TRANSACTION_LIST_FAILED`를 반환한다.

## 미승인 거래 수정 API

`PATCH /api/pending-transactions/{pendingId}`에 `expected_version`, `merchant`, `amount_minor`, `occurred_at`, `payment_method`, `payment_account_id`, `category_id`를 보낸다. 금액은 양의 십진 정수 문자열이며, 거래 시각에는 시간대가 필요하다. `GET /api/pending-transactions/options`는 현재 사용자의 활성 KRW 결제 계좌와 KRW 비용 계정에 연결된 카테고리를 반환한다.

저장 결과는 `200`과 `pending_transaction_id`, `status`, `version`이다. 실제 변경이 있는 경우 버전을 증가시키고 변경 전후 값을 감사 로그에 남긴다. 이전 버전이거나 검토 대기 상태가 아니면 `409 STALE_OR_NOT_REVIEWABLE`, 결제 수단·계좌·카테고리가 일치하지 않으면 `422 ACCOUNT_CATEGORY_MISMATCH`를 반환한다.

## 원화 구매 CSV 가져오기

`POST /api/pending-transactions/import-csv`는 인증된 사용자의 `text/csv` 요청을 처리한다. UTF-8(선택적 BOM), 128 KiB 이내, 데이터 1~100행을 지원한다. 헤더 순서는 다음과 같다.

```csv
merchant,amount_minor,occurred_at,payment_method,payment_account_id,category_id
```

마지막에 `card_id` 열을 더할 수 있다(선택). 칸에 카드 UUID를 넣으면 그 카드로 결제한 것으로 남는다. 칸이 비었거나 열이 없으면, 체크카드 결제는 그 통장에 사용 중인 체크카드가 한 장뿐일 때 그 카드로 채운다. 현금 행에는 카드를 넣을 수 없고, 통장에 연결되지 않은 카드는 `422 CSV_ROW_REJECTED`다.

금액은 양의 원 단위 정수다. 발생 시각은 시간대를 포함한 ISO 형식, 결제 수단은 `credit_card`, `debit_card`, `cash` 중 하나다. 계좌와 카테고리에는 사용자가 소유한 UUID를 사용한다. 쉼표·인용 부호·개행이 포함된 텍스트는 CSV 인용 규칙을 따른다.

한 행이라도 잘못되면 모든 변경이 롤백된다. `422 CSV_ROW_REJECTED`의 `row`는 헤더를 1로 세는 CSV 레코드 번호다. 성공하면 각 행의 `pending_transaction_id`, `status`, `replayed`, `row`를 반환한다. 같은 내용과 순서로 재전송하면 기존 ID를 반환한다. 같은 파일 안의 동일한 두 행은 각각의 거래 후보로 등록되며 기존 중복 검토에서 확인할 수 있다. CSV 가져오기는 거래를 승인하거나 원장에 기록하지 않는다.

## 영수증 품목과 구매 카테고리 분할

`GET /api/pending-transactions/{pendingId}/splits`는 분할과 선택할 수 있는 카테고리를 반환한다. `PUT`에는 `expected_version`과 `allocations` 배열을 보낸다. 분할 항목에는 `category_id`와 양의 정수 문자열 `amount_minor`가 필요하다. 서로 다른 2~30개 카테고리의 합계가 거래 금액과 일치해야 한다. 빈 배열로 분할을 해제하고 기존 단일 카테고리 방식으로 돌아갈 수 있다. 합계가 다르면 `422 PENDING_SPLIT_AMOUNT_MISMATCH`, 버전이 다르면 `409 STALE_OR_NOT_REVIEWABLE`를 반환한다.

`GET /api/pending-transactions/{pendingId}/receipt`는 거래 버전·상태·결제액·확정 거래 ID와 저장된 `receipt`를 반환한다. `PUT`은 `expected_version`과 `receipt`를 받는다. `receipt`에는 `source`(`manual` 또는 사용자가 검토를 마친 `ocr_reviewed`), `shipping_minor`, `discount_minor`, `points_minor`, `items` 배열(1~100개)이 필요하다. 품목 필드는 `label`, `category_id`, `gross_minor`, `discount_minor`다. 금액은 원 단위 문자열이다.

품목별 할인 후 금액 합계에 배송비를 더하고 주문 할인과 포인트를 빼면 결제액과 일치해야 한다. 결제액은 품목별 할인 후 금액에 비례해 배분한다. 1원 미만의 잔여가 큰 품목부터 1원씩 배정하며, 잔여가 같으면 품목 입력 순서를 사용한다. 응답의 각 품목은 배분한 금액을 `net_minor`로 반환한다. 완전히 할인된 품목은 영수증에 남으며 0원 분개는 만들지 않는다.

영수증 저장은 기존 대기 카테고리 분할을 교체한다. 영수증이 연결된 동안에는 수동 분할을 변경하면 `409 RECEIPT_CONTROLS_SPLITS`를 반환한다. 대기 중 `receipt: null`을 보내면 영수증과 파생 분할을 함께 해제한다. 승인 뒤 품목은 읽을 수 있으며 수정은 거절된다. 결제액 불일치는 `422 RECEIPT_TOTAL_MISMATCH`, 사용할 수 없는 카테고리는 `422 RECEIPT_CATEGORY_INVALID`를 반환한다.

## 중복 거래 비교 및 검토

`GET /api/pending-transactions/{pendingId}/duplicates`는 현재 거래에 연결된 `linked_id`와 비교 후보 `candidates`를 반환한다. 후보는 같은 통화와 금액의 전후 72시간 이내 거래를 최대 20건 표시한다. 이름이 같은 가맹점과 거래 시각이 가까운 후보를 우선한다.

`POST /api/pending-transactions/{pendingId}/duplicates`는 `expected_version`과 `action`을 받는다. `flag`는 비교 상대의 `reference_id`가 필요하다. `keep`은 검토 대기로 되돌리고, `dismiss`는 연결된 비교 상대를 확인한 뒤 제외한다. 결과는 `status`와 `version`이며, 참조 관계가 유효하지 않으면 `422 DUPLICATE_REFERENCE_INVALID`를 반환한다. 상태 변경과 연결 관계는 감사 이력에 기록한다.

## 승인 API
`POST /api/pending-transactions/{pendingId}/approve`

```json
{
  "expected_version": 1,
  "idempotency_key": "cccccccc-cccc-4ccc-8ccc-cccccccccccc"
}
```

정상 승인 `200`:
```json
{
  "status": "confirmed",
  "transaction_id": "<uuid>",
  "ledger_posted": true,
  "replayed": false
}
```
같은 `pendingId`와 같은 `idempotency_key`로 재시도하면 `200`, `replayed=true`, 동일 transaction ID. 다른 idempotency key로 이미 확정된 거래에 재승인 시 `409`.

### 선택 일괄 승인

`POST /api/pending-transactions/batch-approve`에 `items` 배열을 보내며, 각 항목은 `id`, `expected_version`, `idempotency_key`를 갖는다. 한 요청에 1~20건을 보낼 수 있고, 거래 ID와 요청 키는 배열 안에서 각각 유일해야 한다.

유효한 요청은 `200`과 입력 순서의 `results`를 반환한다. 결과마다 `id`, `status`, `body`가 있으며 상태와 본문은 단건 승인 API와 같은 형식이다. 각 항목은 독립된 승인 트랜잭션으로 처리되므로 성공한 거래는 확정되고, 충돌이나 기타 오류가 있는 항목은 별도 결과로 표시된다.

## 에러 상태
| HTTP | code | 설명 |
|---|---|---|
| 400 | INVALID_INPUT | 잘못된 요청 본문/UUID/버전/원화 금액 |
| 401 | UNAUTHORIZED | 세션 없음 |
| 404 | PENDING_NOT_FOUND | 사용자 소유 대기 거래 없음 |
| 409 | STALE_OR_NOT_REVIEWABLE | 이미 승인됐거나 검토 가능한 상태 아님, 버전 불일치 |
| 409 | IDEMPOTENCY_KEY_REUSED | 다른 pending에 사용한 요청 키 재사용 |
| 409 | NOTIFICATION_EVENT_CONFLICT | 같은 알림 이벤트 키에 다른 출처, 최초 수신 시각 또는 후보 내용 제출 |
| 422 | ACCOUNT_CATEGORY_MISMATCH | 결제 수단과 자산/부채/비용 계정이 일치하지 않음 |
| 500 | APPROVAL_FAILED | 기타 데이터베이스/서버 오류. 상세 내부 오류 메시지 노출 금지 |
| 500 | NOTIFICATION_INGESTION_FAILED / NOTIFICATION_RECOVERY_FAILED | 알림 저장 또는 복구 목록 조회 중 서버 오류 |
| 503 | SUPABASE_NOT_CONFIGURED | API 서버에 Supabase 프로젝트 URL 또는 publishable key 미설정. 대기 거래 생성 API에도 적용 |

## 금융 원장 분개
- 신용카드 구매: DR expense, CR card payable.
- 체크카드/현금 구매: DR expense, CR asset.
- `ledger_entries`에서 각 transaction별 debit 합계 = credit 합계.
- 사용자 승인 전 `transactions`/`ledger_entries` 없음.
- 일괄 승인에서 거래별 확정·실패·확인 필요 결과를 구분한다.
- `transaction_splits`는 확정 구매의 카테고리별 비용을 기록한다. 다중 카테고리 분할의 합계와 비용 분개는 거래 금액과 일치해야 한다. 영수증 품목의 할인·포인트 배분은 후속 범위다.

### 확정 원장 집계

웹의 `/ledger-summary`는 사용자 세션으로 `summarize_confirmed_purchases(p_month)`를 호출한다. 한국 시간 기준 확정 KRW 구매 건수·구매액·환불액·순지출, 카테고리별 순지출과 자산·부채 계좌 증감을 반환한다. 지출은 환불 처리 월에 원본 구매의 카테고리에서 차감된다. 카드 대금 납부와 본인 계좌 이체는 계좌 증감에 반영한다. 금액은 정수 문자열이다.

### 계좌 초기 잔액과 계산 잔액

`GET /api/account-balances`는 사용자의 원화 자산·부채 계좌와 초기 잔액, 기준 시각, 원장 증감 및 계산 잔액을 반환한다. 초기 잔액 미등록 계좌의 계산 잔액은 `null`이다. 초기 잔액의 기준 시각부터 현재까지의 확정 거래를 반영한다.

`POST /api/account-balances`는 `account_id`, 0 이상의 정수 문자열 `amount_minor`, 시간대를 포함한 과거 또는 현재의 `effective_at`을 받는다. 계좌별 한 번 기록하며, 같은 내용의 재요청은 기존 결과를 반환한다. 금액 또는 시각이 다른 재요청은 `409 OPENING_BALANCE_ALREADY_RECORDED`로 응답한다. 0원은 기준 기록만 생성하고, 양수 금액은 자산·부채와 자본 계정에 복식 분개한다. 초기 잔액은 구매 지출 집계에서 제외한다.

### 실제 잔액 대조와 주요 금융 거래

`GET /api/account-activity`는 계좌와 최근 대조 기록을 조회한다. `purchase_id`를 지정하면 해당 사용자의 원본 구매와 환불 가능액, 환불·정정 여부도 반환한다.

`POST /api/account-activity`의 공통 필드는 `kind`, 정수 문자열 `amount_minor`, 시간대를 포함한 `at`, UUID `request_id`다. 한 사용자의 동일 요청 ID를 같은 내용으로 다시 보내면 기존 결과를 반환한다. 내용이 다르면 HTTP `409`로 응답한다.

| kind | 추가 필드와 동작 |
|---|---|
| `balance_check` | `account_id`와 실제 잔액. 기준 시각의 원장 잔액과 `실제 - 원장` 차이를 기록한다. 조정 전표는 생성하지 않는다. |
| `card_payment` | `from_account_id`(자산), `to_account_id`(부채). 자산과 카드 부채를 함께 줄인다. |
| `own_transfer` | 서로 다른 자산 계좌의 `from_account_id`, `to_account_id`. `fee_minor` 기본값은 `"0"`이다. 수수료가 있으면 `fee_category_id`가 필요하며 원금·수수료가 함께 확정된다. |
| `purchase_refund` | `original_purchase_id`. 원본 계좌와 비용의 반대 분개를 기록한다. 누적 환불 한도는 원본 구매액이다. 부분 환불은 각 카테고리의 남은 금액에 비례해 배분하며, 1원 미만 잔여분은 나머지가 큰 순서로 배정한다. 나머지가 같으면 카테고리 ID 순서를 사용한다. |

차액 조정은 같은 API에 `kind: "balance_adjustment"`와 `balance_check_id`만 보낸다. 승인 직전에 확인 시각의 원장 잔액을 다시 계산하고, 저장된 대조 금액이 달라졌거나 이후 날짜의 조정이 이미 있으면 `409 BALANCE_CHECK_STALE`를 반환한다. 조정은 계좌와 자본 계정에 분개하며 지출 합계에서 제외한다.

잘못 입력한 확정 구매를 정정하려면 같은 API에 `kind: "purchase_reversal"`, `original_purchase_id`, 정정 사유 `reason`(1~200자)을 보낸다. 원본 구매일에 정확한 역분개를 생성하고 원본 구매와 연결한다. 같은 사유로 재시도하면 기존 정정 ID를 반환한다. 사유가 다르거나 이미 환불한 구매는 각각 `409 PURCHASE_ALREADY_REVERSED`, `409 PURCHASE_HAS_REFUNDS`로 응답한다. 정정 전표의 CSV `original_purchase_id`에 원본 구매 ID가 표시된다.

### 카드 할부 청구 계획

`PUT /api/card-installments`는 `purchase_id`, 현재 `version`(최초 0), `first_month`(`YYYY-MM`), `payment_count`(2~60), 원 단위 문자열 `principal_minor`와 `fee_minor`를 받는다. 해제할 때는 날짜·회차·금액 필드 모두에 `null`을 보낸다. 다른 화면에서 수정한 경우 `409 INSTALLMENT_VERSION_CONFLICT`를 반환한다.

`get_card_installment_plan`과 `list_card_installments`는 소유자의 확정 원화 신용카드 구매를 조회한다. 원금과 예상 수수료의 원 단위 잔여분은 앞 회차부터 1원씩 배정한다. 환불 이후 확인이 필요한 계획은 합계에서 제외하고, 구매 정정 시 월별 계획에서 제외한다. 실제 청구·납부와 기존 원장 분개는 별도로 처리한다.

### 카드 혜택

`POST /api/card-benefits`는 공통으로 `card_id`, `category_id`(미지정 시 `null`)를 받는다.

- `action: "register"`는 `request_id`, `effective_from`, `effective_until`(없으면 `null`), `source`, `rate_bps`(7.5%는 750), `prior_spend_minor`, `monthly_cap_minor`(무제한이면 `null`)를 받는다. 같은 요청 ID와 내용을 다시 보내면 저장된 버전을 반환한다.
- `action: "estimate"`는 `purchase_date`, `eligible_amount_minor`, `prior_eligible_minor`, `used_benefit_minor`를 받는다. 금액은 원 단위 문자열이다. 구매 예정일의 약관 버전과 출처, 예상 혜택, 적용 여부와 남은 월 한도를 반환한다. 혜택 금액은 원 단위로 내림하며 실제 지급·원장과 분리한다.
  규칙이 둘 이상이거나 실적 구간·제외 업종·건당 최소액·규칙 한도, 또는 아래의 선택 조건이 있는 약관에는 `422 BENEFIT_TERMS_REQUIRE_WORKSPACE`를 반환한다.
- `GET /api/card-benefits?view=workspace&month=YYYY-MM`은 원화 신용카드, 지출 카테고리, 모든 약관 버전, 조회 월 13개월 전부터의 카드 결제·환불 행, 최근 3개월 카테고리별 지출, 확정 명세서의 이용 기간과 확인 혜택, 카드사 인정 실적, 원장 시작일을 반환한다. 결제 행의 카테고리는 확정 원장 집계와 같은 보고 분류·환불 배분·역분개 제외 규칙을 따른다. 혜택 계산은 `src/lib/card-benefits.ts`에서 수행하며 결과를 원장에 쓰지 않는다.
- `action: "terms"`는 `terms` 객체를 받는다. 필드는 `card_id`, `request_id`, `effective_from`, `effective_until`, `source`, `annual_fee`(원 단위 문자열 또는 `null`), `fee_month`(1~12 또는 `null`), `excluded`(제외 카테고리 ID 최대 50개), `tiers`(오름차순 `min_prior`와 월 통합 한도 `cap` 1~5개), `rules`(서로 다른 `label`, `category_ids`(비우면 전 가맹점), `rate_bps`, `min_purchase`, 규칙 월 한도 `cap` 1~20개), `notes`(계산에서 뺀 혜택 설명, 300자 이내 최대 30개)다. 새 버전 번호를 반환하며, 같은 요청 ID에 다른 내용을 보내면 409다. 저장한 버전은 수정할 수 없다.
  - 혜택 방식은 `rate_bps`(결제액의 %), `flat`(건당 정액), `unit`(잔돈 할인. 1000이면 1,000원 미만 금액) 중 하나만 쓴다. `rate_bps`를 쓰지 않으면 0을 보낸다.
  - 규칙의 선택 조건: `merchants`·`except`(대상·제외 가게 이름, 60자 이내 최대 60개. 같은 가게의 다른 표기는 `/`로 잇는다), `max_benefit`(건당 최대 혜택), `per_day`·`per_month`·`per_year`(횟수 1~999), `group`(같은 이름의 규칙끼리 횟수를 함께 센다), `min_prior`(카드 구간 대신 쓰는 규칙 자체의 전월 실적. `0`이면 실적과 무관), `outside_cap`(월 통합 한도와 별도), `overseas_only`(해외 결제만), `first`(다른 규칙보다 먼저 적용). 쓰지 않은 조건은 저장하지 않는다.
- `action: "performance"`는 `card_id`, `month`(YYYY-MM), `amount_minor`, `source`를 받아 카드사 인정 실적을 저장한다. `amount_minor: null`은 입력값을 삭제한다. 이 값은 다음 달 실적 구간 판단에만 쓰며 변경 이력은 감사 로그에 남는다.
- 계산 규칙: 결제일에 유효한 약관을 적용한다. 전월 실적은 카드사 인정 실적이 있으면 그 값, 없으면 제외 업종을 뺀 해당 카드의 원장 결제−환불이다. 원장 시작 전의 달은 산정 보류이며, 1구간 기준액이 0원이면 실적과 무관하게 1구간을 적용한다. 규칙은 업종이나 가게 이름 중 하나만 맞아도 대상이고, 둘 다 비어 있으면 모든 가맹점이 대상이다. 가게 이름은 띄어쓰기와 대소문자를 무시하며, 영문·숫자 이름(`CU`, `KT`)은 다른 단어 속에 있으면 맞는 것으로 보지 않는다. 한 결제에는 조건이 맞는 규칙 중 `first` 규칙을, 없으면 월 한도 적용 전 혜택액이 가장 큰 규칙 하나를 적용한다. 원 단위로 내림한 뒤 건당 최대 혜택, 규칙 월 한도, 구간 월 통합 한도를 적용한다. 횟수는 혜택을 실제로 받은 결제만 센다. 환불은 원구매 혜택을 금액 비율로 차감하며 사용한 한도와 횟수는 되돌리지 않는다.

### 자산·부채와 대출

- `GET /api/assets?view=workspace`는 `asset_workspace()` 결과를 반환한다.
  - `accounts`: 계좌별 잔액. 대출 부채 계정은 `loan: true`로 표시한다.
  - `loans`: 대출 정보, 초기 잔액(`opening_minor`, `opening_at`), 현재 잔액(`balance_minor`).
  - `payments`: 상환 이력.
  - `categories`: 사용 중인 지출 카테고리.
  - `closings`: 월별 최신 결산 버전의 순자산(`net_minor`).
- `GET /api/assets?view=forecast&from=YYYY-MM`은 `from`부터 12개월의 확정 지출 후보를 반환한다.
  - 응답 형태: `months: [{ month, installments: [{ label, detail, amount_minor }], recurring: [{ label, due_on, currency, amount_minor }] }]`.
  - 할부는 `list_card_installments`, 정기 결제는 `read_recurring_month`와 같은 기준이다.
  - 재확인이 필요한 할부의 금액은 `null`이다. 건너뛰었거나 남은 금액이 없는 정기 결제 회차는 제외한다.
  - 대출 상환 일정은 클라이언트의 `src/lib/assets.ts`가 계산한다.
- `POST /api/assets`의 `action: "loan"`은 `loan` 객체를 받아 `register_loan`을 호출한다.
  - 필드: `request_id`(UUID), `name`, `lender`, `original_principal_minor`, `balance_minor`(남은 원금, 원금 이하), `balance_at`(남은 원금 기준 시각), `annual_rate`(소수점 넷째 자리까지의 % 문자열), `method`(`equal_payment`, `equal_principal`, `bullet`), `start_date`, `term_months`(1~600), `payment_day`(1~31), `repayment_account_id`, `interest_category_id`.
  - 대출마다 비활성 부채 계정을 만들고, 남은 원금을 기준 시각의 초기 잔액으로 기록한다.
- `POST /api/assets`의 `action: "payment"`는 `payment` 객체를 받아 `record_loan_payment`를 호출한다.
  - 필드: `request_id`, `loan_id`, `paid_at`, `installment`(회차 또는 `null`), `from_account_id`, `principal_minor`, `interest_minor`. 둘 중 하나는 0보다 커야 한다.
  - 원금은 `loan_repayment`(차변 대출 부채, 대변 출금 계좌)로, 이자는 `loan_interest`(차변 이자 카테고리 비용, 대변 출금 계좌)로 기록한다.
  - 이자는 확정 지출, 예산, 결산, 수수료 보고에서 비용으로 집계한다.
- 같은 요청 ID에 같은 내용을 보내면 기존 결과를 반환한다. 오류 응답은 다음과 같다.
  - `409`: `LOAN_REQUEST_CONFLICT`(같은 요청 ID에 다른 내용), `LOAN_NAME_TAKEN`.
  - `404`: `LOAN_NOT_FOUND`.
  - `422`: `REPAYMENT_ACCOUNT_INVALID`, `INTEREST_CATEGORY_INVALID`, `LOAN_PRINCIPAL_EXCEEDS_BALANCE`, `LOAN_PAYMENT_BEFORE_BALANCE`.
- `loans`와 `loan_payments`는 사용자 본인만 조회할 수 있고 수정·삭제할 수 없다.

### 목표·저축

- `GET /api/goals?month=YYYY-MM`은 `goals_workspace(month)` 결과를 반환한다.
  - `goals`: 목표마다 `saved_minor`(모은 금액)와 `version`을 포함한다.
  - `contributions`: 저축·인출 기록.
  - `accounts`: 사용 중인 원화 예금 계좌와 잔액.
  - `settings`: `monthly_income_minor`, `version`. 아직 저장한 적이 없으면 `null`이다.
  - `spending`: 조회 월까지 12개월의 월별 확정 지출. 원장 비용 계정 순증가이며 초기 잔액은 뺀다.
- `POST /api/goals`의 `action: "create"`는 `goal` 객체를 받는다.
  - 필드: `request_id`(UUID), `name`, `target_minor`, `target_date`(오늘 이후 또는 `null`), `account_id`(사용 중인 원화 예금 계좌), `initial_minor`(이미 모은 금액 또는 `null`).
  - 이미 모은 금액은 생성일의 '시작 금액' 기록이 된다.
- `action: "update"`는 `goal` 객체를 받는다.
  - 필드: `goal_id`, `expected_version`(문자열), `name`, `target_minor`, `target_date`, `status`(`active`, `achieved`, `closed`).
  - 저축 계좌는 바꿀 수 없다.
  - 종료한 목표는 저축 기록을 받지 않고, 계좌 배정과 이름 중복 검사에서 빠진다.
- `action: "contribute"`는 `goal` 객체를 받는다.
  - 필드: `request_id`, `goal_id`, `amount_minor`(0이 아닌 정수 문자열, 음수는 인출), `contributed_on`(오늘까지), `note`(200자 이하).
  - 진행 중인 목표에만 기록할 수 있다. 인출 후 모은 금액은 0원 이상이어야 한다.
- `action: "settings"`는 `monthly_income_minor`(원 단위 문자열 또는 `null`)와 `expected_version`(처음 0)을 받는다.
- 목표와 기록은 원장에 분개하지 않는다. 실제 이체는 기존 계좌 이체로 기록한다.
- 같은 요청 ID에 같은 내용을 보내면 기존 결과를 반환한다. 오류 응답은 다음과 같다.
  - `409`: `GOAL_REQUEST_CONFLICT`, `GOAL_NAME_TAKEN`, `GOAL_VERSION_CONFLICT`, `SETTINGS_VERSION_CONFLICT`.
  - `404`: `GOAL_NOT_FOUND`.
  - `422`: `GOAL_ACCOUNT_INVALID`, `GOAL_NOT_ACTIVE`, `GOAL_WITHDRAWAL_EXCEEDS_SAVED`.
- 세 테이블은 사용자 본인만 조회할 수 있다. 저축 기록은 수정·삭제할 수 없고, 목표와 설정은 RPC로만 바꾼다.

### 수입

- `GET /api/income?month=YYYY-MM`은 `income_workspace(month)` 결과를 반환한다.
  - `categories`: 사용 중인 수입 분류(`id`, `name`, `group`).
  - `accounts`: 입금할 수 있는 사용 중인 원화 예금 계좌. 대출 계좌는 빠진다.
  - `recurring`: 정기 수입 전체. `amount_minor`, `day_of_month`, `starts_on`(월 1일), `active`, `version`을 포함한다.
  - `records`: 조회 월까지 12개월의 수입 기록(한국 시간 기준). 취소한 기록은 `reversed: true`와 `reversal_reason`을 포함한다. `recurring_month`는 `YYYY-MM`이다.
- `POST /api/income`의 `action: "record"`는 `income` 객체를 받는다.
  - 필드: `request_id`(UUID), `category_id`(수입 분류), `account_id`(입금 계좌), `amount_minor`(1원 이상 정수 문자열), `received_at`(지금까지의 시각), `payer`(100자 이하), `memo`(200자 이하), `recurring_id`와 `recurring_month`(정기 수입 입금분이면 둘 다, `YYYY-MM-01`).
  - 입금 계좌 차변, 수입 분류의 수입 계정 대변으로 분개한다. 수입 계정은 분류마다 처음 기록할 때 분류 이름으로 만든다.
  - 같은 정기 수입의 같은 달에 취소하지 않은 기록이 있으면 거부한다.
- `action: "reverse"`는 `request_id`, `income_id`, `reason`(1~200자)을 받는다. 원래 입금일에 반대 분개(`income_reversal`)를 남기며 한 기록은 한 번만 취소할 수 있다.
- `action: "recurring"`은 정기 수입을 만들거나 바꾼다.
  - 만들기: `request_id`, `name`, `category_id`, `account_id`, `amount_minor`, `day_of_month`(1~31), `starts_on`(`YYYY-MM-01`).
  - 수정: `id`, `expected_version`(문자열), `name`, `category_id`, `account_id`, `amount_minor`, `day_of_month`, `active`.
  - 사용 중인 정기 수입끼리 이름(대소문자 무시)이 겹치면 거부한다. 정기 수입은 원장에 분개하지 않는다.
- 같은 요청 ID에 같은 내용을 보내면 기존 결과를 반환한다. 오류 응답은 다음과 같다.
  - `409`: `INCOME_REQUEST_CONFLICT`, `INCOME_ALREADY_RECEIVED`, `INCOME_ALREADY_REVERSED`, `RECURRING_INCOME_NAME_TAKEN`, `RECURRING_INCOME_VERSION_CONFLICT`.
  - `404`: `INCOME_NOT_FOUND`, `RECURRING_INCOME_NOT_FOUND`.
  - `422`: `INCOME_ACCOUNT_INVALID`, `INCOME_CATEGORY_INVALID`.
- 네 테이블(`income_records`, `income_reversals`, `recurring_incomes`, `income_category_accounts`)은 사용자 본인만 조회할 수 있다. 수입 기록과 취소는 수정·삭제할 수 없고, 정기 수입은 RPC로만 바꾼다.

### AI 금융 비서

- 도구(지출 집계, 거래 검색, 월간 요약, 목표, 카드 추천)는 브라우저에서 원장 스냅샷으로 실행한다. 서버는 GPT 호출을 중계하고 대화를 저장한다. OpenAI 키는 서버에만 있다.
- `GET /api/assistant`(로그인 필요)는 `assistant_workspace()` 결과를 반환한다.
  - `messages`: 최근 40개(오래된 순). 각 항목은 `id`, `request_id`, `role`(`user`·`assistant`), `content`, `cards`, `created_at`.
  - `asked_today`(한국 시간 기준 오늘 질문 수), `limit`(하루 제한), `configured`(키 설정 여부).
- `POST /api/assistant`의 `action: "ask"`는 한 라운드를 진행한다.
  - 필드: `mode`(`demo`면 샘플), `request_id`(UUID, 질문마다 하나), `question`(1~500자), `steps`, `cards`(8개 이하), `categories`(분류 이름 목록), `history`(샘플 모드만, 최근 6개 사용).
  - `steps`: 이전 라운드의 assistant 도구 호출 메시지와 tool 결과 메시지. 모든 도구 호출에 결과가 있어야 한다.
  - 응답이 `{ type: "tools", message }`이면 브라우저가 도구를 실행해 `steps`에 붙여 다시 보낸다. 최대 4라운드이며 마지막 라운드는 도구 없이 답한다.
  - 응답이 `{ type: "answer", answer, saved }`이면 끝이다. 연결 모드는 질문, 답, 카드를 `save_assistant_turn`으로 저장한다.
  - 카드는 `metrics`, `list`, `progress` 세 종류다. 금액은 정수 문자열이다. 링크는 `/`로 시작하는 앱 내부 경로만 받으며, 형식이 틀린 카드는 거부한다.
  - 연결 모드의 대화 맥락은 서버에 저장된 최근 6개 메시지다.
- `action: "clear"`는 본인 대화를 모두 지운다.
- 오류
  - `400 INVALID_INPUT`, `401 UNAUTHORIZED`.
  - `503`: `SUPABASE_NOT_CONFIGURED`, `ASSISTANT_NOT_CONFIGURED`(키 없음).
  - `403 ASSISTANT_DEMO_DISABLED`: 운영 환경에서 `ASSISTANT_DEMO=on`이 아니면 샘플 모드 질문을 거부한다.
  - `429 ASSISTANT_DAILY_LIMIT`: 질문의 첫 라운드에서만 센다. 기본 30회, `ASSISTANT_DAILY_LIMIT`로 바꾼다.
  - `409 ASSISTANT_REQUEST_DONE`: 이미 저장된 요청 ID.
  - `502 ASSISTANT_UPSTREAM_FAILED`.
- `assistant_messages`는 사용자 본인만 조회한다. 쓰기는 RPC로만 한다. 사용자별 최근 200개만 남고, 저장과 지우기는 감사 로그에 남는다.

### 월말 결산 버전

- `GET /api/monthly-closings?month=YYYY-MM`은 가장 최근에 저장한 결산과 현재 원장 기준 결산을 반환한다. `version`을 지정하면 해당 버전을 현재 값과 비교한다.
- `POST /api/monthly-closings`는 `month`와 `expected_version`(최초 0)을 받는다. 한국 시간 기준으로 지나간 달을 결산할 수 있다. 현재 값이 이전 결산과 달라졌을 때 새 버전을 추가한다.
- 응답은 `latest_version`, `saved`, `current`, `changed`를 포함한다. 스냅샷은 원장 집계와 월간 예산, 월말 원화 자산·부채 잔액, 확인 가능한 계좌만 반영한 순자산 및 미확인 잔액 건수를 포함한다. 월 경계는 한국 시간이며 기간 표시는 UTC다.
- 과거 버전 부재는 `404 CLOSING_VERSION_NOT_FOUND`, 버전 충돌은 `409 CLOSING_VERSION_CONFLICT`, 진행 중이거나 미래의 월은 `422 CLOSING_MONTH_IN_PROGRESS`를 반환한다.

### 월별 예산과 CSV 내보내기

- `GET /api/budgets?month=YYYY-MM`는 전체 예산과 대분류별 예산·확정 순지출을 반환한다. `PUT /api/budgets`는 `month`, `group_id`(전체 예산은 `null`), `amount_minor`(해제 시 `null`), `expected_version`을 받는다. 존재하지 않는 예산의 초기 버전은 0이다. 해제 후에도 서버 버전을 유지한다.
- `GET /api/ledger-export?month=YYYY-MM&kind=transactions|entries`는 인증된 사용자의 월별 확정 거래 또는 분개 CSV를 내려준다. 월 구분은 한국 시간이며 CSV의 시각 값은 UTC다. 초기 잔액과 비지출 금융 기록도 내보내기에 포함한다.
- `GET /api/finance-settings`는 현재 사용자의 원화 결제 계좌와 비용 카테고리를 반환한다. `POST`는 `type`(`account` 또는 `category`)과 `name`을 받으며, 계좌에는 `kind`(`asset` 또는 `liability`)가 필요하다.
- `GET /api/category-rules`는 개인 가맹점 규칙과 카테고리 목록을 반환한다. `POST`의 `action: "save"`는 `merchant`, `category_id`를 받고, `category_id: null`로 해제한다. `action: "match"`는 가맹점의 대소문자와 앞뒤 공백을 정규화해 정확히 일치하는 카테고리를 제안한다. 이미 선택한 분류와 기존 거래는 변경하지 않는다.

## 이벤트·거래의 구별
`notification_events`는 OS에서 수신한 원본 알림 이벤트. `pending_transactions`는 앱이 추론한 사용자 검토 후보. `transactions`는 사용자 승인 이후 회계 이벤트. 결제 완료가 곧 해당 계좌의 서버 잔고 조회와 일치한다는 보장은 없으므로 향후 대사/잔액 보정은 별도 처리한다.

## 투자 거래·환전

`GET /api/investments`는 사용자 증권 계좌를 나열한다. `account_id`를 보내면 보유 수량, 원화 이동평균 원가, 실현손익, 순배당, 통화별 순현금 이동을 조회한다. 투자 워크스페이스 마이그레이션 이후에는 입출금·계좌 이동과 거래 정정도 반영한다.

`GET /api/investments/workspace`는 인증 사용자의 계좌, 유효 거래(취소 표시 포함), 자산별 마지막 시세를 반환한다. `asset=티커|통화`는 선택 종목의 시세 이력, `asset=analysis`는 기간 비교용 시세 이력을 포함한다. 같은 경로의 POST는 `account`, `event`, `quote`, `refresh`를 받는다. 거래의 `request`는 요청 UUID, `entry.id`는 원본 거래 UUID, `entry.version`은 마지막 조회 버전이다. 신규는 `create: true`, 정정은 다음 버전 추가, 취소는 `entry.cancelled: true`를 사용한다. 잔액·수량 부족은 422, 버전 충돌은 409다.

- `POST /api/investments`의 `action: "account"`는 계좌 `name`을 받는다.
- `action: "event"`는 `account_id`, `request_id`, `event`를 받는다. 이벤트에는 `kind`(`buy`, `sell`, `dividend`, `fx`), 시간대가 포함된 `occurred_at`, `currency`, `gross`, `fee`, `krw_per_unit`, `source`가 필요하다. 매수·매도는 `symbol`과 `quantity`, 배당은 `symbol`, 환전은 `target_currency`와 `target_amount`를 받는다. 수량과 금액, 환율은 소수 8자리 이하 문자열이다. 원화 환율은 1을 사용한다. 매수·매도는 계좌·종목·통화별 체결 순서대로 기록한다.
- `action: "value"`는 `account_id`와 최대 100개의 `quotes`를 받는다. 각 인용에는 `symbol`, `currency`, `unit_price`, `krw_per_unit`, `as_of`, `source`가 필요하다. 평가 금액은 입력한 가격 기준이며, 시세가 빠진 종목의 가치는 미확인으로 반환한다.

## 카드 명세서 정산

- `GET /api/card-statements?month=YYYY-MM`은 카드사 실제 청구액, 입력된 실제 혜택, 연결된 납부액과 미납액을 조회한다.
- 같은 경로의 `view=workspace`는 카드 계좌·명세서·실제 납부 후보를 제공한다. `analysis=1`이면 6개월 비교와 향후 할부 잔액을 포함한다. `view=sources`는 `card`, `start`, `end`를 받아 원거래 대조 자료를 제공한다.
- POST의 `save`는 버전 확인 후 명세서와 항목을 한 번에 저장한다. `manual`은 요청 UUID로 수동 납부 전표를 기록하고 일부 또는 전액을 배정한다. 기존 납부의 연결과 해제에는 `allocate`를 사용한다.
- `POST /api/card-statements`의 `action: "register"`는 `card_id`, `month`, `due_on`, `billed_minor`, 선택적 `benefit_minor`, `source`를 받는다. 동일 카드·월의 동일 입력을 다시 보내면 기존 명세서 ID를 반환한다.
- `action: "allocate"`는 `statement_id`, 기존 카드 납부 전표의 `payment_id`, 원 단위 문자열 `amount_minor`를 받는다. 0은 연결 해제다. 명세서 청구액과 기존 납부액을 초과해서 배분할 수 없다. 연결 기록은 생활비나 카드 납부를 다시 분개하지 않는다.

## 영수증 원본과 OCR

기존 대기 거래 ID를 사용한다. `POST /api/pending-transactions/{id}/attachments?request_id={uuid}`는 JPEG·PNG·PDF 본문을 최대 4 MiB까지 저장한다. `GET`으로 첨부 목록을 보고, `file`을 지정해 원본을 내려받는다. 같은 이름으로 다른 파일을 덮어쓸 수 없다.

`POST /api/pending-transactions/{id}/attachments/ocr?file={name}`은 PDF 최대 5쪽 또는 이미지 한 장을 처리한다. PDF에 추출 가능한 텍스트가 있으면 해당 텍스트를 사용하고, 스캔 페이지와 사진에는 한국어·영어 OCR을 실행한다. 응답의 `requires_review`가 참이며, 검토를 마친 품목은 별도의 영수증 품목 API로 저장한다.

## 월간 보고서

`GET /api/monthly-reports?month=YYYY-MM&format=csv|xlsx|pdf`는 월 지출·예산·원화 계좌 잔액과 카드 명세서를 다운로드한다. `version`을 지정하면 원장·예산·잔액과 카드 명세서를 해당 버전의 스냅샷에서 출력한다. 카드 자료가 없는 과거 결산에는 미보관으로 표시한다.

## 최종 안전 조건
1. 익명 RPC는 모두 거절한다.
2. 사용자 입력으로 `user_id`, 원장 분개 금액, `confirmed_transaction_id`를 직접 변경할 수 없다.
3. 승인 재시도 및 동시 승인에서 분개 중복을 만들지 않는다.
4. 잘못 기록한 확정 구매는 원본과 정정 사유를 보존하고 역분개로 처리한다.
5. Supabase Service Role Key는 브라우저·Android 앱 번들에 포함하지 않는다.

투자 화면의 공개 시세 조회는 계좌 식별자나 수량 없이 `POST /api/investments/market`에 `instruments`를 전달한다. 선택 필드 `through`를 YYYY-MM-DD 형식으로 보내면 해당 한국 날짜까지의 180일 범위에서 완료된 일봉을 조회한다. 응답은 `quotes`와 조회에 실패한 종목·통화 목록 `missing`을 포함한다.
