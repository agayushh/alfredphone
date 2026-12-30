package net.oxog.phonebox.deskpanel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class BatteryPolicyTest {
    private fun unplugged(level: Int) = BatteryPolicy.Power(level, plugged = false, charging = false)
    private val hour = 3_600_000L

    @Test fun pluggedInKeepsTheScreenOnWhateverElse() {
        val plugged = BatteryPolicy.Power(5, plugged = true, charging = false)
        assertTrue(BatteryPolicy.keepScreenOn(plugged, 5, hour, false))
        assertTrue(BatteryPolicy.keepScreenOn(null, 5, hour, false))
    }

    @Test fun byDefaultTheClockStaysUntilTheBatteryIsLow() {
        assertTrue(BatteryPolicy.keepScreenOn(unplugged(21), 0, hour, false))
        assertFalse(BatteryPolicy.keepScreenOn(unplugged(20), 0, 0, false))
        assertTrue(BatteryPolicy.keepScreenOn(unplugged(-1), 0, hour, false))
    }

    @Test fun theChosenIdleTimeReleasesTheScreenAndATouchTakesItBack() {
        assertTrue(BatteryPolicy.keepScreenOn(unplugged(80), 5, 299_999, false))
        assertFalse(BatteryPolicy.keepScreenOn(unplugged(80), 5, 300_000, false))
        assertTrue(BatteryPolicy.keepScreenOn(unplugged(80), 5, 0, false))
    }

    @Test fun aRequestOrARunningTimerHoldsTheScreen() {
        assertTrue(BatteryPolicy.keepScreenOn(unplugged(3), 5, hour, true))
    }

    @Test fun theSlowestRefreshRateIsChosen() {
        assertEquals(60f, BatteryPolicy.slowRate(listOf(90f, 60f)))
        assertEquals(48f, BatteryPolicy.slowRate(listOf(120f, 48f)))
        // the A52 names only its 90 Hz mode
        assertEquals(60f, BatteryPolicy.slowRate(listOf(90f)))
        assertEquals(60f, BatteryPolicy.slowRate(emptyList()))
    }
}
