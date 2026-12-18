package com.assetmanagement.app.capture

import org.junit.Assert.assertEquals
import org.junit.Test

class CaptureStateTest {
    @Test fun accessAloneIsNotConnected() {
        assertEquals(CaptureState.OFF, captureState(allowed = false, connected = false, lost = true))
        assertEquals(CaptureState.CONNECTING, captureState(allowed = true, connected = false, lost = false))
        assertEquals(CaptureState.LOST, captureState(allowed = true, connected = false, lost = true))
        assertEquals(CaptureState.CONNECTED, captureState(allowed = true, connected = true, lost = false))
    }
}
