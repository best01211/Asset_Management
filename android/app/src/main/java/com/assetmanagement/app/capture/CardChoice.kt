package com.assetmanagement.app.capture

import com.assetmanagement.app.data.AccountLink
import com.assetmanagement.app.data.CardLink
import com.assetmanagement.app.data.NotificationUpload

/**
 * Which linked card a payment notification is for. An app with one card always means that card. An app with
 * several needs the notification to show the card's last four digits and exactly one linked card to match them;
 * otherwise it is null, and the event goes to the web recovery list as `ambiguous_payment` instead of a guess.
 */
fun chooseCard(links: List<CardLink>, digits: String?): String? = when {
    links.size == 1 -> links.single().cardId
    digits == null -> null
    else -> links.filter { it.last4 == digits }.singleOrNull()?.cardId
}

/**
 * The event to send once its app's linked cards are known. A parsed payment whose card cannot be told
 * drops its parsed values and is sent as `ambiguous_payment`; a parse failure keeps its own code.
 */
fun withCard(event: NotificationUpload, links: List<CardLink>, digits: String?): NotificationUpload {
    val cardId = chooseCard(links, digits)
    return if (cardId != null || event.parsed == null) event.copy(card_id = cardId)
    else event.copy(card_id = null, parsed = null, failure = "ambiguous_payment")
}

/**
 * Cards already linked to some app. A card's payments are tracked through one app only, so these are not offered
 * to another app: two apps would send the same payment twice.
 */
fun linkedCardIds(links: Map<String, List<CardLink>>): Set<String> = links.values.flatten().mapTo(mutableSetOf()) { it.cardId }

/**
 * Which linked account a deposit or withdrawal notification is for. An app with one account always means that
 * account. With several, exactly one linked account's digits must appear in the account number the notification shows.
 */
fun chooseAccount(links: List<AccountLink>, digits: String?): String? = when {
    links.size == 1 -> links.single().accountId
    digits == null -> null
    else -> links.filter { it.digits != null && it.digits in digits }.singleOrNull()?.accountId
}

/**
 * The movement event to send once its app's linked accounts are known. When the account cannot be told, it is sent
 * as `ambiguous_payment` without its values, so it waits in the web recovery list instead of landing on a guess.
 */
fun withAccount(event: NotificationUpload, links: List<AccountLink>, digits: String?): NotificationUpload {
    val movement = event.movement ?: return event
    val accountId = chooseAccount(links, digits)
    return if (accountId != null) event.copy(movement = movement.copy(account_id = accountId))
    else event.copy(movement = null, failure = "ambiguous_payment")
}

/** Accounts already linked to some app; like cards, each account is tracked through one app only. */
fun linkedAccountIds(links: Map<String, List<AccountLink>>): Set<String> = links.values.flatten().mapTo(mutableSetOf()) { it.accountId }
