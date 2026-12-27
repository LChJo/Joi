package com.aimana.joi.remote

import java.io.ByteArrayInputStream
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class AttachmentReadTest {
    @Test fun keepsSelectedBytesWhenTheEightMiBBudgetIsJustMet() {
        val size = 8 * 1024 * 1024
        val budget = AttachmentRead(size.toLong())
        val first = ByteArray(size - 1) { (it % 240).toByte() }
        assertArrayEquals(first, budget.read(ByteArrayInputStream(first)))
        assertArrayEquals(byteArrayOf(1), budget.read(ByteArrayInputStream(byteArrayOf(1))))
        assertThrows(AttachmentRead.TooLarge::class.java) { budget.read(ByteArrayInputStream(byteArrayOf(2))) }
    }

    @Test fun countsRealContentWhenProviderSizeIsUnavailable() {
        val budget = AttachmentRead(4)
        assertThrows(AttachmentRead.TooLarge::class.java) { budget.read(ByteArrayInputStream(ByteArray(5))) }
        assertEquals(4, budget.read(ByteArrayInputStream(ByteArray(4))).size)
    }

    @Test fun handlesEmptyContentAndNonMailTransfers() {
        assertEquals(0, AttachmentRead(0).read(ByteArrayInputStream(byteArrayOf())).size)
        val bytes = ByteArray(8 * 1024 * 1024 + 1)
        assertEquals(bytes.size, AttachmentRead(null).read(ByteArrayInputStream(bytes)).size)
    }
}
