package com.assetmanagement.app.data

import kotlinx.serialization.Serializable

// Shapes of the web API responses the app reads. Amounts are integer won strings, as on the server.

@Serializable
data class Session(val access_token: String, val refresh_token: String, val expires_in: Long)

@Serializable
data class Home(
    val today: String,
    val month: String,
    val spent_minor: String? = null,
    val budget_minor: String? = null,
    val review: Review? = null,
    val recovery_count: Int? = null,
    val recurring: List<Upcoming>? = null,
    val recent: List<Recent>? = null,
) {
    @Serializable
    data class Review(val count: Int, val duplicate_count: Int, val won_minor: String)

    @Serializable
    data class Upcoming(val id: String, val name: String, val due_on: String, val amount_minor: String, val currency: String)

    @Serializable
    data class Recent(
        val id: String, val name: String, val date: String, val amount_minor: String, val currency: String,
        val kind: String, val category: String? = null, val payment: String? = null,
    )
}

@Serializable
data class Named(val name: String)

@Serializable
data class PendingItem(
    val id: String,
    val merchant: String,
    val amount_minor: String,
    val currency: String,
    val occurred_at: String,
    val payment_method: String,
    val status: String,
    val version: Int,
    val account: Named? = null,
    val card: Named? = null,
    val category: Named? = null,
)

@Serializable
data class PendingPage(val transactions: List<PendingItem>)

@Serializable
data class ApprovalItem(val id: String, val expected_version: Int, val idempotency_key: String)

@Serializable
data class ApprovalRequest(val items: List<ApprovalItem>)

@Serializable
data class ApprovalResults(val results: List<ApprovalResult>) {
    @Serializable
    data class ApprovalResult(val id: String, val status: Int)
}

@Serializable
data class Option(val id: String, val name: String)

@Serializable
data class AccountOption(val id: String, val name: String, val kind: String)

@Serializable
data class CategoryOption(
    val id: String,
    val name: String,
    val group: String? = null,
    val group_order: Int? = null,
    val sort_order: Int? = null,
)

@Serializable
data class CardOption(val id: String, val name: String, val kind: String, val account_id: String, val active: Boolean = true)

@Serializable
data class PurchaseOptions(
    val accounts: List<AccountOption>,
    val categories: List<CategoryOption>,
    val cards: List<CardOption> = emptyList(),
)

@Serializable
data class QuickEntry(
    val request_id: String,
    val merchant: String,
    val amount_minor: Long,
    val occurred_at: String,
    val payment_method: String,
    val payment_account_id: String,
    val category_id: String,
    val card_id: String? = null,
)

@Serializable
data class HistoryRow(
    val id: String,
    val name: String,
    val date: String,
    val amount: String,
    val currency: String,
    val kind: String,
    val categories: List<Option> = emptyList(),
    val payment: String? = null,
    val annotation: Annotation? = null,
) {
    /** The memo and tags the owner wrote on the web, which search also looks in. */
    @Serializable
    data class Annotation(val memo: String? = null, val tags: List<String> = emptyList())
}

@Serializable
data class History(val rows: List<HistoryRow>)

@Serializable
data class Recommendations(val today: String, val categories: List<Option>, val results: List<CardResult>) {
    @Serializable
    data class CardResult(
        val card_id: String,
        val card_name: String,
        val reason: String,
        val reason_text: String,
        val benefit_minor: String,
        val rate_bps: Int,
        val flat_minor: String? = null,
        val rule: String,
        val remaining_minor: String? = null,
        val gap_minor: String? = null,
    )
}

@Serializable
data class NotificationUpload(
    val device_event_id: String,
    val source_package: String,
    val received_at: String,
    val card_id: String? = null,
    val parsed: Parsed? = null,
    val failure: String? = null,
) {
    @Serializable
    data class Parsed(val merchant: String, val amount_minor: Long, val occurred_at: String)
}
