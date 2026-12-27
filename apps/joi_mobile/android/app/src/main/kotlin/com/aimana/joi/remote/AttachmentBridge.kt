package com.aimana.joi.remote

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ContentResolver
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.util.concurrent.Executors

/** Reads only content URIs from an explicit system picker or paste action. No persistent file grants. */
internal class AttachmentBridge(private val activity: Activity) : MethodChannel.MethodCallHandler {
    private companion object { const val PICK = 8724 }
    private val worker = Executors.newSingleThreadExecutor()
    private var pending: MethodChannel.Result? = null
    private var remaining: Long? = null

    override fun onMethodCall(call: MethodCall, result: MethodChannel.Result) {
        if (call.method != "pick" && call.method != "paste") {
            result.notImplemented()
            return
        }
        if (pending != null) {
            result.error("picker_open", null, null)
            return
        }
        pending = result
        remaining = call.argument<Number>("remaining")?.toLong()
        try {
            if (call.method == "paste") {
                val clipboard = activity.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
                collect(uris(clipboard.primaryClip))
            } else {
                val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                }
                activity.startActivityForResult(intent, PICK)
            }
        } catch (_: Exception) {
            finish(error = "attachment_unavailable")
        }
    }

    fun onActivityResult(code: Int, result: Int, data: Intent?): Boolean {
        if (code != PICK) return false
        if (result != Activity.RESULT_OK) finish()
        else collect(uris(data?.clipData).ifEmpty { listOfNotNull(data?.data) })
        return true
    }

    private fun uris(clip: ClipData?): List<Uri> =
        if (clip == null) emptyList() else (0 until clip.itemCount).mapNotNull { clip.getItemAt(it).uri }

    private fun collect(selection: List<Uri>) {
        val callback = pending ?: return
        val resolver = activity.applicationContext.contentResolver
        val budget = AttachmentRead(remaining)
        worker.execute {
            val result = try {
                selection.distinct().map { uri ->
                    require(uri.scheme == ContentResolver.SCHEME_CONTENT)
                    val name = resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use {
                        val index = it.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        if (index >= 0 && it.moveToFirst()) it.getString(index) else null
                    }
                    val bytes = requireNotNull(resolver.openInputStream(uri)).use { budget.read(it) }
                    mapOf(
                        "name" to (name?.substringAfterLast('/')?.substringAfterLast('\\')?.takeIf { it.isNotBlank() } ?: "attachment"),
                        "mime" to (resolver.getType(uri) ?: "application/octet-stream"),
                        "bytes" to bytes
                    )
                }
            } catch (_: AttachmentRead.TooLarge) {
                activity.runOnUiThread { if (pending === callback) finish(error = "mail_attachments_too_large") }
                return@execute
            } catch (_: Exception) {
                activity.runOnUiThread { if (pending === callback) finish(error = "attachment_unavailable") }
                return@execute
            }
            activity.runOnUiThread { if (pending === callback) finish(result) }
        }
    }

    private fun finish(rows: List<Map<String, Any>> = emptyList(), error: String? = null) {
        val result = pending ?: return
        pending = null
        if (error == null) result.success(rows) else result.error(error, null, null)
    }

    fun close() {
        finish()
        worker.shutdownNow()
    }
}
