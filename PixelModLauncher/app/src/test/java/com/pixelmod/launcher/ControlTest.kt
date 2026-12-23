package com.pixelmod.launcher

import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import android.os.Looper
import java.net.Socket
import kotlin.concurrent.thread
import org.robolectric.annotation.Config as Device

@RunWith(RobolectricTestRunner::class)
@Device(sdk = [34], application = android.app.Application::class)
class ControlTest {
    private fun request(command: String, token: String): String {
        var reply = ""
        val t = thread {
            repeat(50) {
                if (reply.isNotEmpty()) return@thread
                runCatching {
                    Socket("127.0.0.1", CONTROL_PORT).use { s ->
                        s.getOutputStream().write("POST /$command HTTP/1.1\r\nAuthorization: Bearer $token\r\nContent-Length: 0\r\n\r\n".toByteArray())
                        reply = s.getInputStream().bufferedReader().readText()
                    }
                }.onFailure { Thread.sleep(100) }
            }
        }
        while (t.isAlive) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        return reply
    }

    @Test fun refusesWithoutTokenAndAnswersWithIt() {
        val controller = Robolectric.buildService(ControlService::class.java).create()
        val service = controller.get()
        ControlService::class.java.getDeclaredMethod("onServiceConnected").apply { isAccessible = true }.invoke(service)
        assertTrue(request("back", "wrong").startsWith("HTTP/1.1 401"))
        assertTrue(request("nonsense", controlToken(service)).contains("unknown command"))
        controller.destroy()
    }
}
