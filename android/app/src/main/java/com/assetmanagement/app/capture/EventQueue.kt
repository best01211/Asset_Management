package com.assetmanagement.app.capture

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.assetmanagement.app.data.NotificationUpload

/**
 * Payment notifications waiting to reach the server. They stay on the phone until the server answers,
 * so nothing is lost while offline; the same event id is sent again on every retry.
 */
class EventQueue(context: Context) : SQLiteOpenHelper(context, "capture.db", null, 1) {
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
                created_ms integer not null
            )""",
        )
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun add(event: NotificationUpload) {
        writableDatabase.insertWithOnConflict("events", null, ContentValues().apply {
            put("device_event_id", event.device_event_id)
            put("source_package", event.source_package)
            put("received_at", event.received_at)
            put("card_id", event.card_id)
            put("merchant", event.parsed?.merchant)
            event.parsed?.amount_minor?.let { put("amount_minor", it) }
            put("occurred_at", event.parsed?.occurred_at)
            put("failure", event.failure)
            put("created_ms", System.currentTimeMillis())
        }, SQLiteDatabase.CONFLICT_IGNORE)
    }

    data class Queued(val event: NotificationUpload, val attempts: Int, val lastError: String?)

    fun waiting(limit: Int = 50): List<Queued> = readableDatabase.query(
        "events", null, null, null, null, null, "created_ms", limit.toString(),
    ).use { c ->
        buildList {
            while (c.moveToNext()) {
                fun s(name: String) = c.getString(c.getColumnIndexOrThrow(name))
                val merchant = s("merchant")
                val amountIndex = c.getColumnIndexOrThrow("amount_minor")
                add(
                    Queued(
                        NotificationUpload(
                            device_event_id = s("device_event_id"),
                            source_package = s("source_package"),
                            received_at = s("received_at"),
                            card_id = s("card_id"),
                            parsed = if (merchant != null && !c.isNull(amountIndex)) {
                                NotificationUpload.Parsed(merchant, c.getLong(amountIndex), s("occurred_at"))
                            } else null,
                            failure = s("failure"),
                        ),
                        attempts = c.getInt(c.getColumnIndexOrThrow("attempts")),
                        lastError = s("last_error"),
                    ),
                )
            }
        }
    }

    fun count(): Int = readableDatabase.rawQuery("select count(*) from events", null).use { it.moveToFirst(); it.getInt(0) }

    fun remove(id: String) {
        writableDatabase.delete("events", "device_event_id = ?", arrayOf(id))
    }

    fun failed(id: String, error: String) {
        writableDatabase.execSQL(
            "update events set attempts = attempts + 1, last_error = ? where device_event_id = ?", arrayOf(error, id),
        )
    }

    companion object {
        @Volatile private var instance: EventQueue? = null
        fun get(context: Context) = instance ?: synchronized(this) {
            instance ?: EventQueue(context.applicationContext).also { instance = it }
        }
    }
}
