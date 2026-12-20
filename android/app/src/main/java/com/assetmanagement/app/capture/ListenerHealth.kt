package com.assetmanagement.app.capture

import android.Manifest
import android.app.PendingIntent
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.content.pm.PackageManager
import android.os.Build
import android.os.IBinder
import android.service.notification.NotificationListenerService
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import com.assetmanagement.app.AssetApp
import com.assetmanagement.app.MainActivity
import com.assetmanagement.app.R
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.TimeUnit

enum class CaptureState { OFF, CONNECTING, CONNECTED, LOST }

/** What the screens show. [lost] is set only after reconnecting was tried, so a normal start is not shown as a failure. */
fun captureState(allowed: Boolean, connected: Boolean, lost: Boolean): CaptureState = when {
    !allowed -> CaptureState.OFF
    connected -> CaptureState.CONNECTED
    lost -> CaptureState.LOST
    else -> CaptureState.CONNECTING
}

/**
 * Keeps the notification listener connected. After the phone kills the app, the system can keep believing the listener
 * is bound and never start it again, although notification access is still on. Everything posted meanwhile is missed.
 */
object ListenerHealth {
    private const val TAG = "ListenerHealth"
    private const val WARNING_ID = 2
    private const val WAIT_MS = 8_000L
    private const val WARN_AGAIN_MS = 24 * 60 * 60 * 1000L

    private val connectedFlow = MutableStateFlow(false)
    private val lostFlow = MutableStateFlow(false)
    private val mutex = Mutex()

    /** Whether the listener is connected. It runs in this process, so a new process starts as false. */
    val connected: StateFlow<Boolean> = connectedFlow
    /** Whether the last try to reconnect failed. */
    val lost: StateFlow<Boolean> = lostFlow

    fun allowed(context: Context) = NotificationManagerCompat.getEnabledListenerPackages(context).contains(context.packageName)

    internal fun onConnected(context: Context) {
        connectedFlow.value = true
        lostFlow.value = false
        AssetApp.instance.settings.captureWarnedAt = 0
        NotificationManagerCompat.from(context).cancel(WARNING_ID)
    }

    internal fun onDisconnected() { connectedFlow.value = false }

    private suspend fun waitConnected() = withTimeoutOrNull(WAIT_MS) { connectedFlow.first { it } } != null

    /** Reconnects when access is on but the listener is not connected. Returns whether it is connected at the end. */
    suspend fun ensure(context: Context): Boolean = mutex.withLock {
        val app = context.applicationContext
        lostFlow.value = false
        if (!allowed(app)) return@withLock false
        // A process that has just started gets a moment for the system's own connection.
        if (waitConnected()) return@withLock true
        val component = ComponentName(app, PaymentNotificationService::class.java)

        // requestRebind helps only after an unbind request. Binding to our own service makes the system start it,
        // and a started service also answers the system's binding that was left waiting.
        runCatching { NotificationListenerService.requestRebind(component) }
        if (withOwnBinding(app, component)) return@withLock connectedBy("own binding")

        if (Build.VERSION.SDK_INT >= 34) {
            runCatching {
                NotificationListenerService.requestUnbind(component)
                NotificationListenerService.requestRebind(component)
            }
            if (withOwnBinding(app, component)) return@withLock connectedBy("unbind and rebind")
        }
        Log.w(TAG, "The listener could not be reconnected")
        lostFlow.value = true
        false
    }

    private fun connectedBy(how: String): Boolean { Log.i(TAG, "Reconnected by $how"); return true }

    private suspend fun withOwnBinding(context: Context, component: ComponentName): Boolean {
        val connection = object : ServiceConnection {
            override fun onServiceConnected(name: ComponentName?, service: IBinder?) = Unit
            override fun onServiceDisconnected(name: ComponentName?) = Unit
        }
        runCatching { context.bindService(Intent().setComponent(component), connection, Context.BIND_AUTO_CREATE) }
            .onFailure { Log.w(TAG, "Own binding failed", it) }
        return try { waitConnected() } finally { runCatching { context.unbindService(connection) } }
    }

    /** Tells the user, at most once a day, that payments are being missed and only they can fix it. */
    internal fun warn(context: Context) {
        val settings = AssetApp.instance.settings
        val now = System.currentTimeMillis()
        if (settings.cardLinks.isEmpty() && settings.accountLinks.isEmpty()) return
        if (now - settings.captureWarnedAt < WARN_AGAIN_MS) return
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED) return
        val open = PendingIntent.getActivity(
            context, WARNING_ID,
            Intent(context, MainActivity::class.java).putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_CAPTURE),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
        val text = "결제 알림을 받지 못하고 있어요. 눌러서 알림 접근 권한을 확인해 주세요."
        val notification = NotificationCompat.Builder(context, AssetApp.CAPTURE_CHANNEL)
            .setSmallIcon(R.drawable.ic_launcher)
            .setContentTitle("알림 수집이 멈췄어요")
            .setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text))
            .setContentIntent(open)
            .setAutoCancel(true)
            .build()
        try {
            NotificationManagerCompat.from(context).notify(WARNING_ID, notification)
            settings.captureWarnedAt = now
        } catch (_: SecurityException) {
        }
    }
}

/** Checks the listener every half hour, so a lost connection does not last until the app is opened. */
class ListenerHealthWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        if (!AssetApp.instance.auth.signedIn) return Result.success()
        Heartbeat.markAlive()
        if (!ListenerHealth.ensure(applicationContext)) ListenerHealth.warn(applicationContext)
        return Result.success()
    }

    companion object {
        fun schedule(context: Context) {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "listener-health", ExistingPeriodicWorkPolicy.KEEP,
                PeriodicWorkRequestBuilder<ListenerHealthWorker>(30, TimeUnit.MINUTES).build(),
            )
        }
    }
}
