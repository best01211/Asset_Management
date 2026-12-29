package com.assetmanagement.app.summary

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.MainActivity
import com.assetmanagement.app.R
import com.assetmanagement.app.data.Home
import com.assetmanagement.app.ui.won
import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/**
 * The notification's sentence, or null when nothing waits for approval. The budget left is the home screen's
 * figure, after unpaid recurring payments; when it could not be worked out, the sentence leaves it out.
 */
internal fun summaryText(home: Home): String? {
    val review = home.review?.takeIf { it.count > 0 } ?: return null
    val left = home.availableMinor
    return listOfNotNull(
        "결제 ${review.count}건 · ${won(review.won_minor)}이 승인을 기다려요.",
        left?.let { if (it >= 0) "이번 달 예산은 ${won(it)} 남았어요." else "이번 달 예산을 ${won(-it)} 넘었어요." },
    ).joinToString(" ")
}

/** Once a day: how many captured payments wait for approval, and how much budget is left. */
class DailySummaryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = AssetApp.instance
        if (!app.auth.signedIn || !app.settings.summaryEnabled) return Result.success()
        if (ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) return Result.success()
        val home = runCatching { app.api.home() }.getOrElse { return Result.retry() }
        val text = summaryText(home) ?: return Result.success()

        val open = PendingIntent.getActivity(
            applicationContext, 0,
            Intent(applicationContext, MainActivity::class.java).putExtra(MainActivity.EXTRA_TAB, "transactions"),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val notification = NotificationCompat.Builder(applicationContext, AssetApp.SUMMARY_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("오늘의 거래 확인")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(applicationContext).notify(1, notification)
        } catch (_: SecurityException) {
        }
        return Result.success()
    }

    companion object {
        private const val NAME = "daily-summary"

        /** Runs every 24 hours, first at the next hour:minute in Seoul time. */
        fun schedule(context: Context, hour: Int, minute: Int) {
            val now = LocalDateTime.now(ZoneId.of("Asia/Seoul"))
            var next = now.withHour(hour).withMinute(minute).withSecond(0).withNano(0)
            if (!next.isAfter(now)) next = next.plusDays(1)
            val request = PeriodicWorkRequestBuilder<DailySummaryWorker>(24, TimeUnit.HOURS)
                .setInitialDelay(Duration.between(now, next).toMinutes(), TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
        }

        fun cancel(context: Context) = WorkManager.getInstance(context).cancelUniqueWork(NAME)
    }
}
