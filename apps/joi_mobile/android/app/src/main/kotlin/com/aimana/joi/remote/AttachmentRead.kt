package com.aimana.joi.remote

import java.io.ByteArrayOutputStream
import java.io.InputStream

/** Providers may omit sizes, so charge a selection by its actual bytes. */
internal class AttachmentRead(private var remaining: Long?) {
    class TooLarge : Exception()

    fun read(input: InputStream): ByteArray {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(DEFAULT_BUFFER_SIZE)
        val limit = remaining
        while (true) {
            val count = input.read(buffer)
            if (count < 0) break
            if (limit != null && out.size().toLong() + count > limit) throw TooLarge()
            out.write(buffer, 0, count)
        }
        if (limit != null) remaining = limit - out.size()
        return out.toByteArray()
    }
}
