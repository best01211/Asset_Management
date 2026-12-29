package com.assetmanagement.app.capture

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.assetmanagement.app.data.AccountLink
import com.assetmanagement.app.data.CardLink
import com.assetmanagement.app.data.NotificationUpload

/**
 * Payment notifications waiting to reach the server. They stay on the phone until the server answers,
 * so nothing is lost while offline; the same event id is sent again on every retry.
 *
 * Notifications from an app not yet linked to a card are held here too (awaiting_link = 1), with the card
 * ending they showed, and go out once the user links that app. Held ones older than [HOLD_DAYS] are dropped.
 * Deposits and withdrawals from bank apps (direction set) are held the same way until the app is linked to an account,
 * with the account digits they showed in card_digits.
 *
 * Every event id taken in is remembered in `handled`, because reconnecting reads the notifications still shown again
 * and one that was already sent must not go out a second time.
 */
class EventQueue(context: Context) : SQLiteOpenHelper(context, "capture.db", null, 5) {
    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """create table events (
                device_event_id text primary key,
                source_package text not null,
                received_at text not null,
                card_id text,
                merchant text,
                amount_minor integer,
                occurred_at text,
                failure text,
                attempts integer not null default 0,
                last_error text,
                created_ms integer not null,
                awaiting_link integer not null default 0,
                card_digits text,
                direction text,
                counterparty text,
                account_id text,
                balance_minor integer
            )""",
        )
        createHandled(db)
    }

    private fun createHandled(db: SQLiteDatabase) =
        db.execSQL("create table handled (device_event_id text primary key, at_ms integer not null)")

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        if (oldVersion < 2) {
            db.execSQL("alter table events add column awaiting_link integer not null default 0")
            db.execSQL("alter table events add column card_digits text")
        }
        if (oldVersion < 3) {
            db.execSQL("alter table events add column direction text")
            db.execSQL("alter table events add column counterparty text")
            db.execSQL("alter table events add column account_id text")
        }
        if (oldVersion < 4) createHandled(db)
        if (oldVersion < 5) db.execSQL("alter table events add column balance_minor integer")
    }

    private fun values(event: NotificationUpload) = ContentValues().apply {
        put("card_id", event.card_id)
        put("merchant", event.parsed?.merchant)
        put("amount_minor", event.parsed?.amount_minor ?: event.movement?.amount_minor)
        put("occurred_at", event.parsed?.occurred_at ?: event.movement?.occurred_at)
        put("failure", event.failure)
        put("direction", event.movement?.direction)
        put("counterparty", event.movement?.counterparty)
        put("account_id", event.movement?.account_id)
        put("balance_minor", event.movement?.balance_minor)
    }

    /** Queues an event to send now. Returns false when the same event was taken in before. */
    fun add(event: NotificationUpload) = insert(event, held = false, digits = null)

    /** Keeps an event from an app with no linked card until [release] gives it one. */
    fun hold(event: NotificationUpload, digits: String?) {
        writableDatabase.delete(
            "events", "awaiting_link = 1 and created_ms < ?",
            arrayOf((System.currentTimeMillis() - HOLD_DAYS * 86_400_000L).toString()),
        )
        insert(event, held = true, digits = digits)
    }

    private fun insert(event: NotificationUpload, held: Boolean, digits: String?): Boolean {
        val db = writableDatabase
        val now = System.currentTimeMillis()
        db.beginTransaction()
        try {
            db.delete("handled", "at_ms < ?", arrayOf((now - HANDLED_DAYS * 86_400_000L).toString()))
            val first = db.insertWithOnConflict("handled", null, ContentValues().apply {
                put("device_event_id", event.device_event_id)
                put("at_ms", now)
            }, SQLiteDatabase.CONFLICT_IGNORE) != -1L
            val added = first && db.insertWithOnConflict("events", null, values(event).apply {
                put("device_event_id", event.device_event_id)
                put("source_package", event.source_package)
                put("received_at", event.received_at)
                put("created_ms", now)
                put("awaiting_link", if (held) 1 else 0)
                put("card_digits", digits)
            }, SQLiteDatabase.CONFLICT_IGNORE) != -1L
            db.setTransactionSuccessful()
            return added
        } finally {
            db.endTransaction()
        }
    }

    /**
     * Gives the held events of [packageName] a card from [links], the same way a new notification gets one,
     * and makes them ready to send. Returns how many were released.
     */
    fun release(packageName: String, links: List<CardLink>): Int =
        if (links.isEmpty()) 0 else releaseHeld(packageName, movements = false) { event, digits -> withCard(event, links, digits) }

    /** Like [release], for held deposits and withdrawals once the app is linked to accounts. */
    fun releaseMovements(packageName: String, links: List<AccountLink>): Int =
        if (links.isEmpty()) 0 else releaseHeld(packageName, movements = true) { event, digits -> withAccount(event, links, digits) }

    private fun releaseHeld(packageName: String, movements: Boolean, link: (NotificationUpload, String?) -> NotificationUpload): Int {
        val held = readableDatabase.query(
            "events", null,
            "awaiting_link = 1 and source_package = ? and direction is " + if (movements) "not null" else "null",
            arrayOf(packageName), null, null, "created_ms",
        ).use { c -> buildList { while (c.moveToNext()) add(event(c) to c.getString(c.getColumnIndexOrThrow("card_digits"))) } }
        held.forEach { (event, digits) ->
            writableDatabase.update(
                "events", values(link(event, digits)).apply { put("awaiting_link", 0) },
                "device_event_id = ?", arrayOf(event.device_event_id),
            )
        }
        return held.size
    }

    data class Queued(val event: NotificationUpload, val attempts: Int, val lastError: String?)

    private fun event(c: Cursor): NotificationUpload {
        fun s(name: String) = c.getString(c.getColumnIndexOrThrow(name))
        val merchant = s("merchant")
        val direction = s("direction")
        val amountIndex = c.getColumnIndexOrThrow("amount_minor")
        val balanceIndex = c.getColumnIndexOrThrow("balance_minor")
        return NotificationUpload(
            device_event_id = s("device_event_id"),
            source_package = s("source_package"),
            received_at = s("received_at"),
            card_id = s("card_id"),
            parsed = if (merchant != null && !c.isNull(amountIndex)) {
                NotificationUpload.Parsed(merchant, c.getLong(amountIndex), s("occurred_at"))
            } else null,
            failure = s("failure"),
            movement = if (direction != null && !c.isNull(amountIndex)) {
                NotificationUpload.Movement(
                    s("account_id"), direction, c.getLong(amountIndex), s("occurred_at"), s("counterparty"),
                    if (c.isNull(balanceIndex)) null else c.getLong(balanceIndex),
                )
            } else null,
        )
    }

    /** Events to send now, least tried first, so ones the server keeps refusing do not hold up the rest. */
    fun waiting(limit: Int = 50): List<Queued> = readableDatabase.query(
        "events", null, "awaiting_link = 0", null, null, null, "attempts, created_ms", limit.toString(),
    ).use { c ->
        buildList {
            while (c.moveToNext()) {
                add(Queued(event(c), c.getInt(c.getColumnIndexOrThrow("attempts")), c.getString(c.getColumnIndexOrThrow("last_error"))))
            }
        }
    }

    /** Events ready to send that have not reached the server yet. */
    fun count(): Int = readableDatabase.rawQuery("select count(*) from events where awaiting_link = 0", null)
        .use { it.moveToFirst(); it.getInt(0) }

    /** Held events per app, waiting for the user to link that app to a card. */
    fun heldByApp(): Map<String, Int> = readableDatabase.rawQuery(
        "select source_package, count(*) from events where awaiting_link = 1 group by source_package", null,
    ).use { c -> buildMap { while (c.moveToNext()) put(c.getString(0), c.getInt(1)) } }

    fun remove(id: String) {
        writableDatabase.delete("events", "device_event_id = ?", arrayOf(id))
    }

    fun failed(id: String, error: String) {
        writableDatabase.execSQL(
            "update events set attempts = attempts + 1, last_error = ? where device_event_id = ?", arrayOf(error, id),
        )
    }

    companion object {
        const val HOLD_DAYS = 30
        private const val HANDLED_DAYS = 90

        @Volatile private var instance: EventQueue? = null
        fun get(context: Context) = instance ?: synchronized(this) {
            instance ?: EventQueue(context.applicationContext).also { instance = it }
        }
    }
}
