package com.assetmanagement.app.capture

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.data.ApiException
import java.util.concurrent.TimeUnit

/** Sends queued payment notifications when the phone is online, and retries later when it is not. */
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = AssetApp.instance
        if (!app.auth.signedIn) return Result.success()
        val queue = EventQueue.get(applicationContext)
        var retry = false
        for (item in queue.waiting()) {
            try {
                app.api.uploadNotification(item.event)
                queue.remove(item.event.device_event_id)
            } catch (error: ApiException) {
                when {
                    // The server already has this event, so nothing is lost by dropping the copy here.
                    error.status == 409 -> queue.remove(item.event.device_event_id)
                    // Refused and not stored on the server: this is the only copy, so it stays here and goes out again
                    // with the next one, without retrying on a timer.
                    error.status == 400 -> queue.failed(item.event.device_event_id, error.code)
                    else -> { queue.failed(item.event.device_event_id, error.code); retry = true }
                }
                if (error.status == 401 || error.status == 0) break
            }
        }
        return if (retry) Result.retry() else Result.success()
    }

    companion object {
        fun enqueue(context: Context) {
            val request = OneTimeWorkRequestBuilder<SyncWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork("notification-sync", ExistingWorkPolicy.APPEND_OR_REPLACE, request)
        }
    }
}
