package com.assetmanagement.app.capture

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
