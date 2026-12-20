package com.assetmanagement.app

import android.app.Application
import android.app.NotificationChannel
import android.app.NotificationManager
import com.assetmanagement.app.capture.Heartbeat
import com.assetmanagement.app.capture.HeartbeatWorker
import com.assetmanagement.app.capture.ListenerHealth
import com.assetmanagement.app.capture.ListenerHealthWorker
import com.assetmanagement.app.capture.SyncWorker
import com.assetmanagement.app.data.Api
import com.assetmanagement.app.data.AuthStore
import com.assetmanagement.app.data.Settings
import com.assetmanagement.app.summary.DailySummaryWorker
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class AssetApp : Application() {
    lateinit var auth: AuthStore
        private set
    lateinit var api: Api
        private set
    lateinit var settings: Settings
        private set
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)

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
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CAPTURE_CHANNEL, "알림 수집 상태", NotificationManager.IMPORTANCE_DEFAULT).apply {
                description = "결제 알림을 받지 못하게 되면 알려 줍니다."
            },
        )
        if (auth.signedIn) {
            DailySummaryWorker.schedule(this, settings.summaryHour, settings.summaryMinute)
            SyncWorker.enqueue(this)
            ListenerHealthWorker.schedule(this)
            HeartbeatWorker.schedule(this)
            Heartbeat.load()
            checkListener()
        }
    }

    /** Reconnects the notification listener if it was lost. */
    fun checkListener() { scope.launch { ListenerHealth.ensure(this@AssetApp) } }

    /** The app came to the front: reconnects the listener if needed and tells the server the phone is collecting. */
    fun opened() {
        checkListener()
        scope.launch { Heartbeat.onOpened(this@AssetApp) }
    }

    /** Just signed in: starts the background work. The time signed out was not a sleep. */
    fun startCollecting() {
        DailySummaryWorker.schedule(this, settings.summaryHour, settings.summaryMinute)
        SyncWorker.enqueue(this)
        ListenerHealthWorker.schedule(this)
        HeartbeatWorker.schedule(this)
        Heartbeat.markAlive(detect = false)
        opened()
    }

    companion object {
        const val SUMMARY_CHANNEL = "daily_summary"
        const val CAPTURE_CHANNEL = "capture_status"
        lateinit var instance: AssetApp
            private set
    }
}
