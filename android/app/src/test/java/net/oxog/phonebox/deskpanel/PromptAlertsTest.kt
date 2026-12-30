package net.oxog.phonebox.deskpanel

import net.oxog.phonebox.deskpanel.PromptAlerts.Answer
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PromptAlertsTest {
    private val now = 1_000_000L
    private val plain = PromptAlerts.Prompt("a1", "permission", false, "shop", null, "Read a file", "/work/shop/README.md", true, false, now + 60_000)

    @Test fun anOrdinaryRequestOffersBothAndShowsAllOfItself() {
        assertTrue(PromptAlerts.offersAllow(plain))
        assertTrue(PromptAlerts.offersDeny(plain))
        assertEquals("Read a file · shop", PromptAlerts.title(plain))
        assertEquals("/work/shop/README.md", PromptAlerts.text(plain))
    }

    @Test fun aHighRiskRequestIsNeverAllowedFromTheNotification() {
        val risky = plain.copy(tool = "Run a command", detail = "rm -rf build", highRisk = true)
        assertFalse(PromptAlerts.offersAllow(risky))
        assertTrue(PromptAlerts.offersDeny(risky))
        assertEquals(Answer.OPEN_APP, PromptAlerts.onTap(true, risky, locked = false, now = now))
        assertFalse(PromptAlerts.text(risky).contains("rm"))
        assertTrue(PromptAlerts.title(risky).startsWith("High risk"))
    }

    @Test fun aRequestTheNotificationWouldCutIsReadInTheApp() {
        for (p in listOf(plain.copy(detail = "x".repeat(PromptAlerts.MAX_SHOWN + 1)), plain.copy(whole = false),
            plain.copy(detail = "a\n".repeat(PromptAlerts.MAX_LINES)), plain.copy(detail = " "))) {
            assertFalse(PromptAlerts.offersAllow(p))
            assertEquals(Answer.OPEN_APP, PromptAlerts.onTap(true, p, locked = false, now = now))
            assertTrue(PromptAlerts.text(p).contains("Open Alfred"))
        }
        assertTrue(PromptAlerts.offersAllow(plain.copy(detail = "x".repeat(PromptAlerts.MAX_SHOWN))))
    }

    @Test fun allowNeedsAnUnlockedPhoneAndDenyDoesNot() {
        assertEquals(Answer.UNLOCK_FIRST, PromptAlerts.onTap(true, plain, locked = true, now = now))
        assertEquals(Answer.SEND, PromptAlerts.onTap(true, plain, locked = false, now = now))
        assertEquals(Answer.SEND, PromptAlerts.onTap(false, plain, locked = true, now = now))
        assertEquals(Answer.SEND, PromptAlerts.onTap(false, plain.copy(highRisk = true), locked = true, now = now))
    }

    @Test fun nothingIsSentForAPromptThatIsOver() {
        assertEquals(Answer.GONE, PromptAlerts.onTap(true, null, locked = false, now = now))
        assertEquals(Answer.GONE, PromptAlerts.onTap(false, plain.copy(expiresAt = now), locked = false, now = now))
    }

    @Test fun aQuestionOrAReplyIsAnsweredInTheApp() {
        for (p in listOf(plain.copy(kind = "question"), plain.copy(kind = "question", reply = true), plain.copy(kind = "something new"))) {
            assertFalse(PromptAlerts.offersAllow(p))
            assertFalse(PromptAlerts.offersDeny(p))
            assertEquals(Answer.OPEN_APP, PromptAlerts.onTap(true, p, locked = false, now = now))
            assertEquals(Answer.OPEN_APP, PromptAlerts.onTap(false, p, locked = false, now = now))
            assertFalse(PromptAlerts.text(p).contains("README"))
        }
    }

    @Test fun theLockedScreensVersionNamesNeitherTheRequestNorTheProject() {
        val text = PromptAlerts.publicTitle(plain)
        assertFalse(text.contains("shop") || text.contains("README") || text.contains("Read"))
    }

    @Test fun theListIsReadWithTheComputersClock() {
        val data = """{"now":5000,"items":[{"id":"ab12","kind":"permission","reply":false,"project":"shop","machine":null,"tool":"Read a file",
            "detail":"a.txt","whole":true,"highRisk":false,"expiresAt":65000}]}"""
        val p = PromptAlerts.parse("prompts", data, now)!!.single()
        assertEquals(PromptAlerts.Prompt("ab12", "permission", false, "shop", null, "Read a file", "a.txt", true, false, now + 60_000), p)
        assertEquals(emptyList<PromptAlerts.Prompt>(), PromptAlerts.parse("prompts", """{"now":1,"items":[]}""", now))
        assertNull(PromptAlerts.parse("state", data, now))
        assertNull(PromptAlerts.parse("prompts", "nonsense", now))
    }

    @Test fun whatThePromptLeavesOutCountsAgainstIt() {
        val p = PromptAlerts.parse("prompts", """{"now":0,"items":[{"id":"x","kind":"permission","detail":"ls","expiresAt":9}]}""", 0)!!.single()
        assertTrue(p.highRisk)
        assertFalse(p.whole)
        assertFalse(PromptAlerts.offersAllow(p))
        // an id that could change the request's path is no prompt
        assertEquals(0, PromptAlerts.parse("prompts", """{"now":0,"items":[{"id":"x/../y?decision=allow","kind":"permission","expiresAt":9}]}""", 0)!!.size)
    }

    @Test fun thereIsNoSecondConnectionWhileThePanelIsInFront() {
        assertTrue(PromptAlerts.wantsConnection(switchOn = true, panelInFront = false))
        assertFalse(PromptAlerts.wantsConnection(switchOn = true, panelInFront = true))
        assertFalse(PromptAlerts.wantsConnection(switchOn = false, panelInFront = false))
    }
}
