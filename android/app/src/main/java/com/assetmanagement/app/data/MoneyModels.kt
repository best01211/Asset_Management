package com.assetmanagement.app.data

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject

// Shapes of the /api/mobile/* screens under 전체 (assets, budget, income, recurring payments, investments,
// goals, closing, card statements, AI assistant). Amounts are integer won strings; null means "not known".

@Serializable
data class MenuSummary(
    val income_minor: String? = null,
    val recurring_left: Int? = null,
    val goals_active: Int? = null,
    val statement_due: String? = null,
)

@Serializable
data class Assets(
    val today: String,
    val net_minor: String? = null,
    val known_net_minor: String,
    val assets_minor: String,
    val liabilities_minor: String,
    val unknown: List<String> = emptyList(),
    val cash_minor: String,
    val investments_minor: String? = null,
    val investments_at: String? = null,
    val accounts: List<Account> = emptyList(),
    val cards_minor: String,
    val loans_minor: String,
    val debts: List<Debt> = emptyList(),
) {
    @Serializable
    data class Account(val id: String, val name: String, val balance_minor: String? = null)

    @Serializable
    data class Debt(
        val id: String, val name: String, val kind: String, val balance_minor: String? = null,
        val annual_rate: String? = null, val next_due: String? = null, val next_minor: String? = null,
    )
}

@Serializable
data class Budget(
    val month: String,
    val today: String,
    val total_minor: String? = null,
    val total_version: Int = 0,
    val spent_minor: String,
    val scheduled_minor: String,
    val remaining_minor: String? = null,
    val usage_percent: Double? = null,
    val categories: List<Category> = emptyList(),
) {
    @Serializable
    data class Category(
        val id: String, val name: String, val spent_minor: String, val budget_minor: String? = null, val version: Int = 0,
        val status: String, val percent: Double? = null, val previous_minor: String? = null,
    )
}

@Serializable
data class Income(
    val month: String,
    val today: String,
    val received_minor: String,
    val received_count: Int,
    val previous_minor: String,
    val recurring: List<Recurring> = emptyList(),
    val records: List<Record> = emptyList(),
    val categories: List<Option> = emptyList(),
    val accounts: List<Option> = emptyList(),
) {
    @Serializable
    data class Recurring(
        val id: String, val name: String, val due_on: String, val amount_minor: String, val account: String? = null,
        val category_id: String, val account_id: String, val state: String, val state_label: String,
    )

    @Serializable
    data class Record(
        val id: String, val received_at: String, val amount_minor: String, val payer: String = "", val memo: String = "",
        val category: String? = null, val account: String? = null,
    )
}

@Serializable
data class RecurringPayments(
    val month: String,
    val today: String,
    val expected_minor: String,
    val paid_minor: String,
    val remaining_minor: String,
    val foreign_count: Int = 0,
    val payments: List<Payment> = emptyList(),
) {
    @Serializable
    data class Payment(
        val id: String, val name: String, val due_on: String, val currency: String, val amount_minor: String,
        val status: String, val status_label: String, val account: String? = null,
    )
}

@Serializable
data class Investments(
    val today: String,
    val value_minor: String? = null,
    val cost_minor: String? = null,
    val gain_minor: String? = null,
    val gain_percent: Double? = null,
    val quotes_at: String? = null,
    val cash_minor: String? = null,
    val dividends_year_minor: String? = null,
    val dividends_count: Int = 0,
    val holdings: List<Holding> = emptyList(),
) {
    @Serializable
    data class Holding(
        val key: String, val symbol: String, val name: String, val currency: String, val quantity: String,
        val value_minor: String? = null, val cost_minor: String? = null, val gain_minor: String? = null, val gain_percent: Double? = null,
    )
}

@Serializable
data class Goals(val today: String, val goals: List<Goal> = emptyList(), val accounts: List<Option> = emptyList()) {
    @Serializable
    data class Goal(
        val id: String, val name: String, val status: String, val account_id: String, val account: String? = null,
        val target_minor: String, val saved_minor: String, val remaining_minor: String, val percent: Double,
        val target_date: String? = null, val required_minor: String? = null, val pace_minor: String? = null,
        val projected: String? = null, val state: String, val state_label: String,
    )
}

@Serializable
data class Closing(
    val month: String,
    val confirmed: Boolean,
    val spending_minor: String,
    val spending_change_minor: String? = null,
    val income_minor: String,
    val income_change_minor: String? = null,
    val net_minor: String? = null,
    val net_change_minor: String? = null,
    val unknown_balance_count: Int = 0,
    val savings_rate: Double? = null,
    val categories: List<Slice> = emptyList(),
) {
    @Serializable
    data class Slice(val name: String, val amount_minor: String)
}

@Serializable
data class Statements(
    val month: String,
    val today: String,
    val statements: List<Statement> = emptyList(),
    val installments: List<Installment> = emptyList(),
    val accounts: List<Option> = emptyList(),
) {
    @Serializable
    data class Statement(
        val id: String, val card_id: String, val card: String, val start: String, val end: String, val due: String,
        val stage: String, val stage_label: String, val status_label: String,
        val billed_minor: String, val paid_minor: String, val remaining_minor: String, val benefit_minor: String? = null,
        val bank_id: String? = null,
    )

    @Serializable
    data class Installment(
        val id: String, val merchant: String, val card: String, val number: Int, val count: Int, val amount_minor: String? = null,
    )
}

@Serializable
data class ActivityOptions(val accounts: List<ActivityAccount> = emptyList(), val categories: List<CategoryOption> = emptyList()) {
    @Serializable
    data class ActivityAccount(val id: String, val name: String, val kind: String, val active: Boolean = true)
}

@Serializable
data class Assistant(
    val messages: List<ChatMessage> = emptyList(),
    val asked_today: Int = 0,
    val limit: Int = 30,
    val configured: Boolean = true,
)

@Serializable
data class ChatMessage(val id: String, val role: String, val content: String, val cards: List<JsonObject> = emptyList())

@Serializable
data class AssistantAnswer(val answer: String, val cards: List<JsonObject> = emptyList(), val saved: Boolean = true)
