package com.assetmanagement.app.data

import com.assetmanagement.app.BuildConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.add
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

class ApiException(val status: Int, val code: String) : Exception(code)

/**
 * Talks to the web app's API with the owner's Supabase access token. The server checks the token on every
 * call and Row Level Security keeps every query to the owner's own rows; the app holds no other key.
 */
class Api(private val auth: AuthStore) {
    val json = Json { ignoreUnknownKeys = true; explicitNulls = false }
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .build()
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val refreshLock = Mutex()

    val configured get() = BuildConfig.API_BASE_URL.isNotBlank() && BuildConfig.SUPABASE_URL.isNotBlank()

    suspend fun signIn(email: String, password: String) = withContext(Dispatchers.IO) {
        val session = authRequest("password", """{"email":${Json.encodeToString(email)},"password":${Json.encodeToString(password)}}""")
        auth.save(session, email)
    }

    private fun authRequest(grant: String, body: String): Session {
        val request = Request.Builder()
            .url("${BuildConfig.SUPABASE_URL}/auth/v1/token?grant_type=$grant")
            .header("apikey", BuildConfig.SUPABASE_PUBLISHABLE_KEY)
            .post(body.toRequestBody(jsonType))
            .build()
        client.newCall(request).execute().use { response ->
            val text = response.body?.string().orEmpty()
            if (!response.isSuccessful) {
                val code = runCatching { json.decodeFromString<JsonObject>(text)["error_code"]?.jsonPrimitive?.content }.getOrNull()
                throw ApiException(response.code, code ?: "AUTH_FAILED")
            }
            return json.decodeFromString(text)
        }
    }

    private suspend fun token(force: Boolean = false): String = refreshLock.withLock {
        val current = auth.accessToken
        if (!force && current != null && auth.expiresAt - 60 > System.currentTimeMillis() / 1000) return current
        val refresh = auth.refreshToken ?: throw ApiException(401, "UNAUTHORIZED")
        val session = try {
            authRequest("refresh_token", """{"refresh_token":${Json.encodeToString(refresh)}}""")
        } catch (error: ApiException) {
            if (error.status in 400..499) auth.clear()
            throw ApiException(401, "UNAUTHORIZED")
        }
        auth.save(session)
        session.access_token
    }

    suspend fun call(method: String, path: String, body: String? = null, query: Map<String, String?> = emptyMap()): String =
        withContext(Dispatchers.IO) {
            val url = (BuildConfig.API_BASE_URL + path).toHttpUrl().newBuilder().apply {
                query.forEach { (key, value) -> if (value != null) addQueryParameter(key, value) }
            }.build()
            val first = send(url, method, body, refresh = false)
            // An expired or revoked access token: refresh it once and try again.
            val result = if (first.first == 401) send(url, method, body, refresh = true) else first
            if (result.first !in 200..299) {
                val code = runCatching { json.decodeFromString<JsonObject>(result.second)["error"]?.jsonPrimitive?.content }.getOrNull()
                throw ApiException(result.first, code ?: "HTTP_${result.first}")
            }
            result.second
        }

    private suspend fun send(url: okhttp3.HttpUrl, method: String, body: String?, refresh: Boolean): Pair<Int, String> {
        val request = Request.Builder().url(url)
            .header("Authorization", "Bearer " + token(force = refresh))
            .method(method, body?.toRequestBody(jsonType))
            .build()
        return try {
            client.newCall(request).execute().use { response -> response.code to response.body?.string().orEmpty() }
        } catch (error: IOException) {
            throw ApiException(0, "NETWORK")
        }
    }

    suspend inline fun <reified T> get(path: String, query: Map<String, String?> = emptyMap()): T =
        json.decodeFromString(call("GET", path, query = query))

    suspend inline fun <reified B, reified T> post(path: String, body: B): T =
        json.decodeFromString(call("POST", path, json.encodeToString(body)))

    /** The home summary with this month's budget figures, including unpaid recurring payments when the budget loads. */
    suspend fun home(): Home {
        val home: Home = get("/api/mobile/home")
        val budget = try { budget(home.month) } catch (error: CancellationException) { throw error } catch (_: Exception) { null }
        return home.copy(
            spent_minor = budget?.spent_minor ?: home.spent_minor,
            budget_minor = budget?.total_minor ?: home.budget_minor,
            scheduled_minor = budget?.scheduled_minor,
        )
    }
    suspend fun pending(status: String): List<PendingItem> =
        get<PendingPage>("/api/pending-transactions", mapOf("status" to status, "limit" to "100")).transactions
    suspend fun approve(items: List<ApprovalItem>): ApprovalResults = post("/api/pending-transactions/batch-approve", ApprovalRequest(items))
    suspend fun options(): PurchaseOptions = get("/api/pending-transactions/options")
    suspend fun history(): History = get("/api/transactions")
    /** Confirmed transactions between two days (YYYY-MM-DD), at most a year apart. */
    suspend fun history(from: String, to: String): History = get("/api/transactions", mapOf("from" to from, "to" to to))
    suspend fun quickEntry(entry: QuickEntry): JsonObject = post("/api/mobile/quick-entry", entry)
    suspend fun recommend(categoryId: String?, merchant: String, amount: Long): Recommendations =
        get("/api/mobile/recommend", mapOf("category_id" to categoryId, "merchant" to merchant.ifBlank { null }, "amount" to amount.toString()))
    suspend fun uploadNotification(event: NotificationUpload): JsonObject = post("/api/mobile/notifications", event)
    /** Says this phone is still collecting; the answer is the collection status. */
    suspend fun heartbeat(beat: HeartbeatUpload): CollectionStatus = post("/api/mobile/heartbeat", beat)
    suspend fun collectionStatus(): CollectionStatus = get("/api/mobile/collection-status")
    suspend fun bankMovements(): BankMovements = get("/api/mobile/bank-movements")

    // 전체 menu screens. Reads come from /api/mobile/*; saves go to the same web APIs the web screens use.
    private suspend fun write(method: String, path: String, body: JsonObject): JsonObject =
        json.decodeFromString(call(method, path, body.toString()))

    // Fixing transactions, by the web's rules: an expense waiting for approval changes in place; a confirmed one keeps
    // its amount, shop and day, so fixing those is a correction plus a new expense, and only its category and memo move.
    suspend fun editPending(item: PendingItem, values: ExpenseValues) = write("PATCH", "/api/pending-transactions/${item.id}", buildJsonObject {
        put("expected_version", item.version); put("merchant", values.merchant); put("amount_minor", values.amount.toString())
        put("occurred_at", values.occurredAt); put("payment_method", values.payer.method)
        put("payment_account_id", values.payer.accountId); put("category_id", values.categoryId); put("card_id", values.payer.cardId)
    })
    /** Takes an expense off the approval list without recording it. */
    suspend fun dismissPending(item: PendingItem) = write("POST", "/api/pending-transactions/${item.id}/dismiss", buildJsonObject {
        put("expected_version", item.version)
    })
    suspend fun reversePurchase(purchaseId: String, reason: String) = write("POST", "/api/account-activity", buildJsonObject {
        put("kind", "purchase_reversal"); put("original_purchase_id", purchaseId); put("reason", reason)
    })
    /** Corrects a confirmed transfer between own accounts; its bank notifications go back to review or join another transfer. */
    suspend fun reverseTransfer(transferId: String, reason: String) = write("POST", "/api/account-activity", buildJsonObject {
        put("kind", "transfer_reversal"); put("original_transfer_id", transferId); put("reason", reason)
    })
    /**
     * Moves a confirmed purchase, transfer or card payment to [at]; the answer names the new transaction. The same
     * [requestId] with the same values replays the first move.
     */
    suspend fun retime(transactionId: String, at: String, reason: String, requestId: String) = write("POST", "/api/mobile/retime", buildJsonObject {
        put("transaction_id", transactionId); put("at", at); put("reason", reason); put("request_id", requestId)
    })
    suspend fun moveCategory(transactionId: String, sourceId: String, currentId: String, targetId: String) =
        write("PATCH", "/api/transactions/$transactionId/category", buildJsonObject {
            put("source_id", sourceId); put("current_id", currentId); put("target_id", targetId); put("confirmed", true)
        })
    suspend fun saveAnnotation(transactionId: String, memo: String, tags: List<String>, version: Int) =
        write("PATCH", "/api/transactions/$transactionId", buildJsonObject {
            put("memo", memo); putJsonArray("tags") { tags.forEach { add(it) } }; put("version", version)
        })

    /** Records a bank movement as "transfer", "expense", "income" or "dismiss"; a pair becomes one transfer. */
    suspend fun resolveMovement(movement: BankMovement, action: String, categoryId: String? = null, otherAccountId: String? = null, cardId: String? = null) =
        write("POST", "/api/mobile/bank-movements", buildJsonObject {
            put("id", movement.id); put("expected_version", movement.version); put("action", action)
            categoryId?.let { put("category_id", it) }; otherAccountId?.let { put("other_account_id", it) }
            cardId?.let { put("card_id", it) }
        })

    suspend fun menu(): MenuSummary = get("/api/mobile/menu")
    suspend fun assets(): Assets = get("/api/mobile/assets")
    suspend fun budget(month: String): Budget = get("/api/mobile/budget", mapOf("month" to month))
    suspend fun saveBudget(month: String, groupId: String?, amount: Long?, version: Int) = write("PUT", "/api/budgets", buildJsonObject {
        put("month", month); put("group_id", groupId); put("amount_minor", amount?.toString()); put("expected_version", version)
    })
    suspend fun income(month: String): Income = get("/api/mobile/income", mapOf("month" to month))
    suspend fun recordIncome(
        requestId: String, categoryId: String, accountId: String, amount: Long, receivedAt: String, payer: String,
        recurringId: String? = null, recurringMonth: String? = null,
    ) = write("POST", "/api/income", buildJsonObject {
        put("action", "record")
        put("income", buildJsonObject {
            put("request_id", requestId); put("category_id", categoryId); put("account_id", accountId)
            put("amount_minor", amount.toString()); put("received_at", receivedAt); put("payer", payer); put("memo", "")
            put("recurring_id", recurringId); put("recurring_month", recurringMonth?.let { "$it-01" })
        })
    })
    suspend fun recurring(month: String): RecurringPayments = get("/api/mobile/recurring", mapOf("month" to month))
    suspend fun investments(): Investments = get("/api/mobile/investments")
    suspend fun refreshPrices() = write("POST", "/api/investments/workspace", buildJsonObject { put("action", "refresh") })
    suspend fun goals(): Goals = get("/api/mobile/goals")
    suspend fun contribute(requestId: String, goalId: String, amount: Long, on: String, fromAccountId: String?) =
        write("POST", "/api/goals", buildJsonObject {
            put("action", "contribute")
            put("goal", buildJsonObject {
                put("request_id", requestId); put("goal_id", goalId); put("amount_minor", amount.toString())
                put("contributed_on", on); put("note", if (amount < 0) "앱에서 꺼내기" else "앱에서 저축"); put("transfer_account_id", fromAccountId)
            })
        })
    suspend fun closing(month: String): Closing = get("/api/mobile/closing", mapOf("month" to month))
    suspend fun statements(month: String): Statements = get("/api/mobile/statements", mapOf("month" to month))
    suspend fun payStatement(requestId: String, statementId: String, bankId: String, amount: String, on: String) =
        write("POST", "/api/card-statements", buildJsonObject {
            put("action", "manual"); put("id", statementId); put("bank", bankId); put("at", on + "T00:00:00+09:00")
            put("method", "계좌이체"); put("memo", ""); put("evidence", "앱에서 납부 확인"); put("amount", amount); put("request", requestId)
        })
    suspend fun activityOptions(): ActivityOptions = get("/api/account-activity")
    suspend fun transfer(requestId: String, from: String, to: String, amount: Long, fee: Long, feeCategoryId: String?, at: String) =
        write("POST", "/api/account-activity", buildJsonObject {
            put("kind", "own_transfer"); put("request_id", requestId); put("at", at); put("amount_minor", amount.toString())
            put("from_account_id", from); put("to_account_id", to); put("fee_minor", fee.toString())
            put("fee_category_id", if (fee > 0) feeCategoryId else null)
        })
    suspend fun assistant(): Assistant = get("/api/mobile/assistant")
    suspend fun clearAssistant() = write("POST", "/api/assistant", buildJsonObject { put("action", "clear") })
    suspend fun ask(requestId: String, question: String): AssistantAnswer =
        json.decodeFromString(call("POST", "/api/mobile/assistant", buildJsonObject {
            put("request_id", requestId); put("question", question)
        }.toString()))
}

/** A sentence for an error code, for the screen. */
fun errorText(error: Throwable): String = when ((error as? ApiException)?.code) {
    "NETWORK" -> "인터넷에 연결할 수 없어요. 연결을 확인하고 다시 시도해 주세요."
    "UNAUTHORIZED" -> "로그인이 끝났어요. 다시 로그인해 주세요."
    "invalid_credentials" -> "이메일 또는 비밀번호가 맞지 않아요."
    "STALE_OR_NOT_REVIEWABLE" -> "다른 곳에서 이미 바뀐 거래예요. 새로 고침해 주세요."
    "ACCOUNT_CATEGORY_MISMATCH" -> "결제 수단과 카테고리를 다시 골라 주세요."
    "CARD_ACCOUNT_MISMATCH" -> "이 카드는 고른 계좌와 연결되어 있지 않아요."
    "PENDING_NOT_FOUND", "TRANSACTION_NOT_FOUND", "ORIGINAL_PURCHASE_NOT_FOUND" -> "거래를 찾을 수 없어요. 새로 고침해 주세요."
    "PENDING_SPLIT_AMOUNT_MISMATCH" -> "카테고리를 나눠 담은 거래예요. 금액을 바꾸려면 PC 웹에서 나눈 금액도 함께 고쳐 주세요."
    "PURCHASE_HAS_REFUNDS" -> "환불 기록이 있는 거래는 앱에서 고칠 수 없어요. PC 웹에서 정리해 주세요."
    "PURCHASE_ALREADY_REVERSED", "TRANSFER_ALREADY_REVERSED" -> "이미 정정한 거래예요. 새로 고침해 주세요."
    "ORIGINAL_TRANSFER_NOT_FOUND" -> "정정할 이체를 찾지 못했어요. 새로 고침해 주세요."
    "TRANSFER_HAS_FEE" -> "수수료가 붙은 이체는 앱에서 정정할 수 없어요. PC 웹에서 정리해 주세요."
    "TRANSFER_LINKED_TO_GOAL" -> "목표 저축으로 옮긴 이체예요. 목표 저축에서 정리해 주세요."
    "STALE_ANNOTATION", "STALE_CATEGORY" -> "다른 곳에서 이미 바뀌었어요. 새로 고침한 뒤 다시 해 주세요."
    "CATEGORY_UNAVAILABLE" -> "쓸 수 없는 카테고리예요. 다른 카테고리를 골라 주세요."
    "MANUAL_REQUEST_CONFLICT" -> "저장 요청이 겹쳤어요. 다시 저장해 주세요."
    "SUPABASE_NOT_CONFIGURED" -> "서버 설정이 아직 끝나지 않았어요."
    "BUDGET_VERSION_CHANGED" -> "다른 곳에서 예산이 바뀌었어요. 새로 고침한 뒤 다시 저장해 주세요."
    "INCOME_ALREADY_RECEIVED" -> "이번 달 이 수입은 이미 받은 것으로 기록돼 있어요."
    "INCOME_ACCOUNT_INVALID" -> "입금 계좌를 다시 골라 주세요."
    "INCOME_CATEGORY_INVALID" -> "수입 분류를 다시 골라 주세요."
    "GOAL_WITHDRAWAL_EXCEEDS_SAVED" -> "모은 금액보다 많이 꺼낼 수 없어요."
    "GOAL_NOT_ACTIVE" -> "진행 중인 목표에만 저축할 수 있어요."
    "GOAL_TRANSFER_ACCOUNT_INVALID" -> "보낼 계좌를 다시 골라 주세요."
    "OPENING_BALANCE_REQUIRED" -> "이 계좌는 시작 잔액이 없어요. PC 웹에서 시작 잔액을 먼저 입력해 주세요."
    "MOVEMENT_ACCOUNT_MISMATCH" -> "보내는 계좌와 받는 계좌를 다시 골라 주세요."
    "FEE_CATEGORY_INVALID" -> "수수료 분류를 다시 골라 주세요."
    "MATCH_EXISTING_PAYMENT" -> "같은 날 같은 금액의 카드대금 출금이 이미 있어요. PC 웹에서 그 거래와 연결해 주세요."
    "ASSISTANT_DAILY_LIMIT" -> "오늘 물어볼 수 있는 횟수를 다 썼어요. 내일 다시 물어봐 주세요."
    "ASSISTANT_NOT_CONFIGURED" -> "AI 비서가 아직 설정되지 않았어요."
    "ASSISTANT_UPSTREAM_FAILED" -> "답변을 만들지 못했어요. 질문을 조금 바꿔서 다시 물어봐 주세요."
    else -> "잠시 후 다시 시도해 주세요. (${(error as? ApiException)?.code ?: error.javaClass.simpleName})"
}
