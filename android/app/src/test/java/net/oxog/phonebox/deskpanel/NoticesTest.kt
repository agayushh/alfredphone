package net.oxog.phonebox.deskpanel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class NoticesTest {
    private val now = 1_000_000L
    private val data = """{"now":5000,"items":[{"id":"a","key":"s-1","kind":"finished","title":"Claude finished · shop","text":"Done.","at":4000},
        {"id":"b","key":"s-2","kind":"failed","title":"Claude stopped · app","text":"Limit.","at":4900}]}"""

    @Test fun theyAreReadWithTheComputersClock() {
        val list = Notices.parse("notices", data, now)!!
        assertEquals(Notices.Notice("a", "s-1", "Claude finished · shop", "Done.", now - 1000), list[0])
        assertEquals(now - 100, list[1].at)
        assertNull(Notices.parse("prompts", data, now))
        assertNull(Notices.parse("notices", "nonsense", now))
        assertEquals(0, Notices.parse("notices", """{"now":1,"items":[{"id":"","key":"k","title":"t"},{"id":"x","key":"k","title":" "}]}""", now)!!.size)
    }

    @Test fun whetherToWatchTheComputerComesAlong() {
        assertEquals(true, Notices.watch("notices", """{"now":1,"watch":true,"items":[]}"""))
        assertEquals(false, Notices.watch("notices", """{"now":1,"watch":false,"items":[]}"""))
        assertNull(Notices.watch("notices", data)) // an older computer
        assertNull(Notices.watch("prompts", """{"watch":true}"""))
    }

    @Test fun eachIsShownOnceAndNotWhenThePanelWasInFront() {
        val list = Notices.parse("notices", data, now)!!
        assertEquals(listOf("a", "b"), Notices.fresh(list, emptySet(), 0).map { it.id })
        assertEquals(listOf("b"), Notices.fresh(list, setOf("a"), 0).map { it.id })
        assertEquals(listOf("b"), Notices.fresh(list, emptySet(), now - 1000).map { it.id })
        assertEquals(0, Notices.fresh(list, setOf("b"), now - 500).size)
    }
}
