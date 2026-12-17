package com.assetmanagement.app.capture

import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.compose.currentStateAsState
import androidx.lifecycle.compose.LocalLifecycleOwner

/** Whether payment notifications are being received now; read again when the screen comes back from settings. */
@Composable
fun rememberCaptureState(): CaptureState {
    val context = LocalContext.current
    val connected by ListenerHealth.connected.collectAsStateWithLifecycle()
    val lost by ListenerHealth.lost.collectAsStateWithLifecycle()
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val allowed = remember(lifecycle.isAtLeast(Lifecycle.State.RESUMED)) { ListenerHealth.allowed(context) }
    return captureState(allowed, connected, lost)
}
