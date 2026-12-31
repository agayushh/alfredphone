package net.oxog.phonebox.deskpanel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class OfflineWatchTest {
    private val watch = OfflineWatch(waitMs = 100).apply { restart(1000) }

    @Test fun itIsSaidOnceAfterAWhileAndCountsFromTheLastWord() {
        assertFalse(watch.heard(1050))
        assertNull(watch.failed(1149, true))
        assertEquals(1050L, watch.failed(1150, true))
        assertNull(watch.failed(5000, true))
        assertTrue(watch.heard(5001))
        assertFalse(watch.heard(5002))
        assertNull(watch.failed(5050, true))
        assertEquals(5002L, watch.failed(5200, true))
    }

    @Test fun aPhoneWithoutInternetBlamesNobody() {
        assertNull(watch.failed(2000, false))
        assertNull(watch.failed(2099, true))
        assertEquals(2000L, watch.failed(2100, true))
    }

    @Test fun openingThePanelStartsOver() {
        watch.failed(2000, true)
        watch.restart(3000)
        assertNull(watch.failed(3099, true))
        assertEquals(3000L, watch.failed(3100, true))
    }
}
