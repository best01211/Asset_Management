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
import com.assetmanagement.app.ui.won
import java.time.Duration
import java.time.LocalDateTime
import java.time.ZoneId
import java.util.concurrent.TimeUnit

/** Once a day: how many captured payments wait for approval, and how much budget is left. */
class DailySummaryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = AssetApp.instance
        if (!app.auth.signedIn || !app.settings.summaryEnabled) return Result.success()
        if (ContextCompat.checkSelfPermission(applicationContext, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) return Result.success()
        val home = runCatching { app.api.home() }.getOrElse { return Result.retry() }
        val review = home.review
        val left = if (home.budget_minor != null && home.spent_minor != null) {
            home.budget_minor.toLong() - home.spent_minor.toLong()
        } else null
        val parts = buildList {
            if (review != null && review.count > 0) add("결제 ${review.count}건 · ${won(review.won_minor)}이 승인을 기다려요.")
            if (left != null) add(if (left >= 0) "이번 달 예산은 ${won(left)} 남았어요." else "이번 달 예산을 ${won(-left)} 넘었어요.")
        }
        if (parts.isEmpty() || review == null || review.count == 0) return Result.success()

        val open = PendingIntent.getActivity(
            applicationContext, 0,
            Intent(applicationContext, MainActivity::class.java).putExtra(MainActivity.EXTRA_TAB, "transactions"),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = parts.joinToString(" ")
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
