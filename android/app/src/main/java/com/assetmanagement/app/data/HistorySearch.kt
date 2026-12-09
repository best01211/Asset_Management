package com.assetmanagement.app.data

/**
 * Whether a confirmed transaction matches what the owner typed. Every word must match the merchant, a category,
 * the card or payment, the memo or a tag (case ignored), or the amount: "5600", "5,600" and "5,600원" all find ₩5,600.
 */
fun matchesSearch(row: HistoryRow, query: String): Boolean {
    val words = query.trim().lowercase().split(Regex("""\s+""")).filter { it.isNotEmpty() }
    if (words.isEmpty()) return true
    val text = (listOfNotNull(row.name, row.payment, row.annotation?.memo) + row.categories.map { it.name } +
        row.annotation?.tags.orEmpty()).joinToString("\n").lowercase()
    val amount = row.amount.trimStart('-')
    return words.all { word ->
        val digits = word.replace(",", "").removePrefix("₩").removeSuffix("원")
        word in text || (digits.isNotEmpty() && digits.all(Char::isDigit) && digits in amount)
    }
}
