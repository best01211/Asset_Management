package com.assetmanagement.app.data

import org.junit.Assert.assertEquals
import org.junit.Test

class BankMovementUnitsTest {
    private fun movement(id: String, direction: String, pair: String? = null) =
        BankMovement(id, "account-$id", "통장 $id", direction, 50000, "2026-12-08T09:30:00+09:00", pair_id = pair, version = 1)

    @Test fun aPairIsOneRowAndOthersStandAlone() {
        val deposit = movement("in", "in", pair = "out")
        val withdrawal = movement("out", "out", pair = "in")
        val alone = movement("solo", "out")
        assertEquals(
            listOf(MovementUnit(withdrawal, deposit), MovementUnit(alone, null)),
            movementUnits(listOf(deposit, alone, withdrawal)),
        )
        assertEquals(withdrawal, movementUnits(listOf(deposit, withdrawal)).single().main)
    }

    @Test fun aPartnerNotInTheListLeavesTheMovementAlone() {
        val deposit = movement("in", "in", pair = "gone")
        assertEquals(listOf(MovementUnit(null, deposit)), movementUnits(listOf(deposit)))
    }
}
