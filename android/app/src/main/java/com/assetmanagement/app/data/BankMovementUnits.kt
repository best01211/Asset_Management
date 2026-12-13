package com.assetmanagement.app.data

/**
 * One row of the deposit/withdrawal review list. A paired withdrawal and deposit (same amount, two of the user's
 * accounts, minutes apart) are one row, one transfer; any other movement is a row on its own.
 */
data class MovementUnit(val outgoing: BankMovement?, val incoming: BankMovement?) {
    val paired: Boolean get() = outgoing != null && incoming != null
    val main: BankMovement get() = outgoing ?: incoming!!
}

/** The review rows, newest first as the server lists them; a pair takes the place of its first side. */
fun movementUnits(movements: List<BankMovement>): List<MovementUnit> {
    val byId = movements.associateBy { it.id }
    val shown = mutableSetOf<String>()
    return movements.mapNotNull { m ->
        if (!shown.add(m.id)) return@mapNotNull null
        val partner = m.pair_id?.let(byId::get)?.takeIf { it.direction != m.direction && it.id !in shown }
        partner?.let { shown += it.id }
        MovementUnit(
            outgoing = if (m.direction == "out") m else partner,
            incoming = if (m.direction == "in") m else partner,
        )
    }
}
