package expo.modules.humanbridgeclient.util

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MimeTypesTest {
  @Test
  fun `documents map to their real types`() {
    assertEquals("application/pdf", MimeTypes.forName("report.pdf"))
    assertEquals(
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      MimeTypes.forName("notes.docx"),
    )
    assertEquals("text/csv", MimeTypes.forName("data.CSV"))
  }

  @Test
  fun `media maps to their real types`() {
    assertEquals("image/jpeg", MimeTypes.forName("photo.jpg"))
    assertEquals("video/mp4", MimeTypes.forName("clip.mp4"))
    assertEquals("audio/mpeg", MimeTypes.forName("song.mp3"))
  }

  @Test
  fun `archives map to their real types`() {
    assertEquals("application/zip", MimeTypes.forName("bundle.zip"))
    assertEquals("application/x-7z-compressed", MimeTypes.forName("backup.7z"))
  }

  @Test
  fun `unknown and extensionless names fall back to octet-stream`() {
    assertEquals(MimeTypes.FALLBACK, MimeTypes.forName("mystery.qqq"))
    assertEquals(MimeTypes.FALLBACK, MimeTypes.forName("noextension"))
  }

  @Test
  fun `generic detection matches the fallback`() {
    assertTrue(MimeTypes.isGeneric(MimeTypes.FALLBACK))
    assertTrue(MimeTypes.isGeneric(null))
    assertTrue(MimeTypes.isGeneric(""))
    assertFalse(MimeTypes.isGeneric("application/pdf"))
  }
}

class FileNameSanitizerTest {
  @Test
  fun `strips path traversal`() {
    assertEquals("passwd", FileNameSanitizer.sanitize("../../etc/passwd"))
    assertEquals("evil.exe", FileNameSanitizer.sanitize("C:\\Windows\\evil.exe"))
  }

  @Test
  fun `strips control characters and illegal chars`() {
    assertEquals("ab.txt", FileNameSanitizer.sanitize("a\u0000b\u0001.txt"))
    assertEquals("file.txt", FileNameSanitizer.sanitize("fi<le>.txt"))
  }

  @Test
  fun `rejects reserved Windows device names`() {
    assertTrue(runCatching { FileNameSanitizer.sanitize("CON") }.isFailure)
    assertTrue(runCatching { FileNameSanitizer.sanitize("com1.txt") }.isFailure)
  }

  @Test
  fun `rejects empty and dot-only names`() {
    assertTrue(runCatching { FileNameSanitizer.sanitize("") }.isFailure)
    assertTrue(runCatching { FileNameSanitizer.sanitize("..") }.isFailure)
  }

  @Test
  fun `truncates to 200 bytes while keeping the extension`() {
    val result = FileNameSanitizer.sanitize("a".repeat(400) + ".pdf")
    assertTrue(result.toByteArray(Charsets.UTF_8).size <= 200)
    assertTrue("extension must survive truncation", result.endsWith(".pdf"))
  }
}
