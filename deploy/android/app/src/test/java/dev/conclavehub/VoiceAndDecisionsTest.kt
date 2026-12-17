package dev.conclavehub

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VoiceAndDecisionsTest {
    @Test
    fun cleanSpeechTextStripsMarkdownAndCodeBlocks() {
        val raw = "## Summary\nFixed `auth.ts`:\n```ts\nconst x = 1;\n```\n**All tests pass**."
        val clean = cleanSpeechText(raw)
        assertFalse(clean.contains("```"))
        assertFalse(clean.contains("**"))
        assertTrue(clean.contains("Summary"))
        assertTrue(clean.contains("auth.ts"))
        assertTrue(clean.contains("code block"))
        assertTrue(clean.contains("All tests pass"))
    }

    @Test
    fun parseDecisionGatesReadsPendingListAndOptions() {
        val raw = """
            {
              "success": true,
              "data": [
                {
                  "id": "dec-1",
                  "agentId": "coder",
                  "question": "Deploy migration now?",
                  "options": ["Approve", "Hold"],
                  "status": "pending",
                  "createdAt": 1700000000000
                }
              ]
            }
        """.trimIndent()
        val list = parseDecisionGates(raw)
        assertEquals(1, list.size)
        assertEquals("dec-1", list[0].id)
        assertEquals("coder", list[0].agentId)
        assertEquals(listOf("Approve", "Hold"), list[0].options)
    }
}
