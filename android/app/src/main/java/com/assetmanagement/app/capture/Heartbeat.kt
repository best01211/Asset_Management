package com.assetmanagement.app.capture

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.BuildConfig
import com.assetmanagement.app.data.ApiException
import com.assetmanagement.app.data.CollectionStatus
import com.assetmanagement.app.data.HeartbeatUpload
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.TimeUnit

/**
 * Tells the server this phone is still collecting payment notifications. When the phone puts the app to sleep,
 * collection stops without a sound; the missing heartbeats let the web warn, and the gap in the app's own work lets
 * the app say so when it wakes ([slept]).
 */
object Heartbeat {
    private const val TAG = "Heartbeat"
    private const val OPEN_GAP_MS = 10 * 60 * 1000L
    private const val NOTIFICATION_GAP_MS = HOUR_MS
    private const val ALIVE_WRITE_GAP_MS = 60 * 1000L

    private val statusFlow = MutableStateFlow<CollectionStatus?>(null)
    private val sleptFlow = MutableStateFlow<Int?>(null)
    private val mutex = Mutex()

    /** The server's last answer in this process; null until one came. */
    val status: StateFlow<CollectionStatus?> = statusFlow
    /** Hours the app was asleep before it last woke, while that is worth showing. */
    val slept: StateFlow<Int?> = sleptFlow

    private val settings get() = AssetApp.instance.settings

    /** Reads what earlier processes found. */
    fun load() {
        sleptFlow.value = sleptToShow(System.currentTimeMillis(), settings.sleptHours, settings.sleptFoundAt)
    }

    /**
     * Notes that some of the app's work is running. A gap of more than a day since the last time means the phone
     * had stopped the app, and the payments meanwhile were missed. [detect] is false after signing in, since the
     * time signed out is not a sleep.
     */
    fun markAlive(detect: Boolean = true) {
        val now = System.currentTimeMillis()
        val last = settings.aliveAt
        if (detect) sleptHours(now, last)?.let { hours ->
            Log.w(TAG, "The app was asleep for $hours hours")
            settings.sleptHours = hours
            settings.sleptFoundAt = now
            sleptFlow.value = hours
        }
        if (now - last >= ALIVE_WRITE_GAP_MS || now < last) settings.aliveAt = now
    }

    fun dismissSlept() {
        settings.sleptHours = 0
        sleptFlow.value = null
    }

    /** Sends a heartbeat now. Returns false when it did not reach the server. */
    suspend fun send(context: Context): Boolean = mutex.withLock {
        val app = AssetApp.instance
        if (!app.auth.signedIn || !app.api.configured) return@withLock true
        try {
            statusFlow.value = app.api.heartbeat(
                HeartbeatUpload(settings.deviceId, ListenerHealth.allowed(context), BuildConfig.VERSION_NAME),
            )
            settings.heartbeatSentAt = System.currentTimeMillis()
            true
        } catch (error: ApiException) {
            Log.w(TAG, "Heartbeat failed: ${error.code}")
            false
        }
    }

    /** On opening the app: a heartbeat if the last one is not recent, else only the status for the screens. */
    suspend fun onOpened(context: Context) {
        markAlive()
        if (heartbeatDue(System.currentTimeMillis(), settings.heartbeatSentAt, OPEN_GAP_MS)) send(context)
        else runCatching { statusFlow.value = AssetApp.instance.api.collectionStatus() }
    }

    /** A notification arrived, so the listener works; at most one heartbeat an hour comes of it. */
    fun onNotification(context: Context) {
        if (!AssetApp.instance.auth.signedIn) return
        markAlive()
        if (heartbeatDue(System.currentTimeMillis(), settings.heartbeatSentAt, NOTIFICATION_GAP_MS)) HeartbeatWorker.now(context)
    }
}

/** Sends a heartbeat every six hours, and once soon after a notification. */
class HeartbeatWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (!AssetApp.instance.auth.signedIn) return Result.success()
        Heartbeat.markAlive()
        return if (Heartbeat.send(applicationContext)) Result.success() else Result.retry()
    }

    companion object {
        private val online = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

        fun schedule(context: Context) {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "heartbeat", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<HeartbeatWorker>(6, TimeUnit.HOURS)
                    .setConstraints(online)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 15, TimeUnit.MINUTES)
                    .build(),
            )
        }

        fun now(context: Context) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                "heartbeat-now", ExistingWorkPolicy.KEEP,
                OneTimeWorkRequestBuilder<HeartbeatWorker>().setConstraints(online).build(),
            )
        }
    }
}
