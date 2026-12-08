package com.assetmanagement.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import com.assetmanagement.app.capture.SyncWorker
import com.assetmanagement.app.data.Api
import com.assetmanagement.app.data.AuthStore
import com.assetmanagement.app.data.Settings
import com.assetmanagement.app.summary.DailySummaryWorker

class AssetApp : Application() {
    lateinit var auth: AuthStore
        private set
    lateinit var api: Api
        private set
    lateinit var settings: Settings
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        auth = AuthStore(this)
        settings = Settings(this)
        api = Api(auth)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(SUMMARY_CHANNEL, "하루 요약", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "승인을 기다리는 거래와 남은 예산을 하루 한 번 알려 줍니다."
            },
        )
        if (auth.signedIn) {
            DailySummaryWorker.schedule(this, settings.summaryHour, settings.summaryMinute)
            SyncWorker.enqueue(this)
        }
    }

    companion object {
        const val SUMMARY_CHANNEL = "daily_summary"
        lateinit var instance: AssetApp
            private set
    }
}
