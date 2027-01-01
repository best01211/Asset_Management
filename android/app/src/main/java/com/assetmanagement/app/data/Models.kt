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
    val scheduled_minor: String? = null,
    val review: Review? = null,
    val recovery_count: Int? = null,
    val recurring: List<Upcoming>? = null,
    val recent: List<Recent>? = null,
) {
    /** What is left to spend this month: budget less spending and unpaid recurring payments; null until all three are known. */
    val availableMinor: Long? get() {
        val budget = budget_minor?.toLongOrNull() ?: return null
        val spent = spent_minor?.toLongOrNull() ?: return null
        val scheduled = scheduled_minor?.toLongOrNull() ?: return null
        return budget - spent - scheduled
    }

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
    val payment_account_id: String? = null,
    val card_id: String? = null,
    val category_id: String? = null,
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
    /** The bank, cash and card accounts the transaction moved money in or out of. */
    val accounts: List<Option> = emptyList(),
    /** True once a correction reversed this purchase. */
    val reversed: Boolean = false,
    /** The categories that can move to another one; absent when the transaction's category cannot move. */
    val categoryAssignments: List<CategoryAssignment>? = null,
    /** Set on check-card purchases: the card used and the account it pays from. */
    val card: CardLink? = null,
    /** Set when this transaction replaced one at another time: how many moves led here and the time before the last. */
    val retimed: Retimed? = null,
) {
    @Serializable
    data class Retimed(val revision: Int, val previous: String)

    /** The memo and tags the owner wrote, which search also looks in. */
    @Serializable
    data class Annotation(val memo: String? = null, val tags: List<String> = emptyList(), val version: Int = 0)

    /** One category of the transaction: [sourceId] as posted, [currentId] and [name] as it shows now. */
    @Serializable
    data class CategoryAssignment(val sourceId: String, val currentId: String, val name: String)

    @Serializable
    data class CardLink(val id: String? = null, val accountId: String)
}

@Serializable
data class History(val rows: List<HistoryRow>)

@Serializable
data class Recommendations(
    val today: String, val categories: List<Option>, val results: List<CardResult>,
    val places: List<PlaceRow> = emptyList(), val waiting: List<PlaceRow> = emptyList(), val rest: PlaceRow? = null,
) {
    /** One place (or a group of places sharing a benefit) and the card worth using there today. */
    @Serializable
    data class PlaceRow(
        val title: String, val names: String, val how: String, val condition: String, val left: String,
        val card_id: String, val card_name: String, val visits: Int = 0,
    )

    @Serializable
    data class CardResult(
        val card_id: String,
        val card_name: String,
        val reason: String,
        val reason_text: String,
        val benefit_minor: String,
        val rate_bps: Int,
        val flat_minor: String? = null,
        val how: String = "",
        val times_text: String? = null,
        val min_purchase_minor: String? = null,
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
    /** A deposit or withdrawal from a bank app linked to an account; sent instead of [parsed]. */
    val movement: Movement? = null,
) {
    @Serializable
    data class Parsed(val merchant: String, val amount_minor: Long, val occurred_at: String)

    /** [account_id] stays null while the bank app is not linked to an account yet; such events wait on the phone. */
    @Serializable
    data class Movement(
        val account_id: String? = null,
        val direction: String,
        val amount_minor: Long,
        val occurred_at: String,
        val counterparty: String? = null,
        /** The account balance the bank reported after this movement, to compare with the ledger. */
        val balance_minor: Long? = null,
    )
}

/** A deposit or withdrawal waiting for the user to say what it was. */
@Serializable
data class BankMovement(
    val id: String,
    val account_id: String,
    val account_name: String,
    /** "in" or "out". */
    val direction: String,
    val amount_minor: Long,
    val occurred_at: String,
    val counterparty: String? = null,
    /** The opposite movement of the same amount on another of the user's accounts: together, one transfer. */
    val pair_id: String? = null,
    val version: Int,
    /** A card purchase on the same account that this withdrawal repeats (a debit card payment). */
    val card_purchase_id: String? = null,
    /** What this most likely was, ready to record in one tap. */
    val suggestion: MovementSuggestion? = null,
)

/** A transit card's monthly bill ("transit_bill") or a card's cash back ("payback"), with the values to record it with. */
@Serializable
data class MovementSuggestion(
    val kind: String,
    val action: String,
    val category_id: String,
    val category_name: String,
    val card_id: String? = null,
    val card_name: String? = null,
)

/** A check card and the account it pays from. */
@Serializable
data class MovementCard(val id: String, val name: String, val account_id: String)

@Serializable
data class NamedOption(val id: String, val name: String)

@Serializable
data class BankMovements(
    val movements: List<BankMovement> = emptyList(),
    val accounts: List<NamedOption> = emptyList(),
    val income_categories: List<NamedOption> = emptyList(),
    val cards: List<MovementCard> = emptyList(),
)

@Serializable
data class HeartbeatUpload(val device_id: String, val listener_enabled: Boolean, val app_version: String?)

/** GET /api/mobile/collection-status: the server's verdict from heartbeats and collected notifications. */
@Serializable
data class CollectionStatus(
    val status: String,
    val last_heartbeat_at: String? = null,
    val last_notification_at: String? = null,
    val listener_enabled: Boolean? = null,
)
