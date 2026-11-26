# Theia Reader — Feature Ideas & Roadmap

Potential features and improvements aligned with Theia Reader's local-first architecture (Wails v3, Foliate.js, SQLite, `@lnreader/cli`, and local `llama.cpp` translation).

---

## Reading & Annotations

- [x] **Highlights & Margin Notes (EPUB)** — Multi-color CFI-based highlights with notes via `foliate-js`'s `addAnnotation` / `overlayer`, stored in SQLite alongside bookmarks, with Markdown export.
- [x] **Additional E-book Formats** — Wire up import, multi-format storage, and metadata handling for formats bundled in `foliate-js`: **CBZ** (comics/manga), **MOBI/AZW/AZW3**, and **FB2/FB2.ZIP**.
- [x] **Read Aloud (TTS)** — Local offline Read Aloud via `llama.cpp` (`ggml-org/Kokoro-82M-GGUF` with built-in English G2P and multi-voice presets, plus custom GGUF + mmproj override), sharing the `llama.cpp` runtime and idle auto-unload lifecycle with local translation, with sentence chunking, lookahead pre-synthesis, active-segment highlighting, and floating mini-player in both EPUB and Online Novel readers.
- [ ] **Reading Appearance Controls** — Page width/margin sliders, paragraph spacing controls, and custom local font selection (`.ttf`/`.otf`).
- [ ] **Reading Time & Progress Stats** — Track daily reading sessions, reading speed, and estimated time remaining in the current chapter/book.

---

## Online Novels & Offline Support

- [ ] **Offline Chapter Downloads & Update Checker** — Download chapters (next N or full novel) to local storage for offline reading, plus a "Check for new chapters" indicator on bookshelf cards.
- [ ] **Export Online Novel to EPUB** — Package downloaded chapters (and optionally cached translations) into a standalone `.epub` using Go's `archive/zip`.
- [ ] **Seamless Next-Chapter Loading** — Optional infinite scroll in the online reader that pre-fetches and appends the next chapter near the bottom of the current one.

---

## Local Translation & Language Learning

- [ ] **Per-Book Glossary / Name Map** — Maintain fixed translations for recurring character, place, and skill names per book and inject them into the translation prompt for cross-chapter consistency.
- [ ] **Background Pre-Translation Queue** — Queue the next 3–5 chapters to translate in the background while reading, populating the existing SQLite translation cache ahead of time.
- [ ] **Saved Vocabulary & Anki Export** — Add a "Save Word" action to the Dictionary modal (saving word, definition, and sentence context) with CSV/Anki export.

---

## Library & Desktop Polish

- [ ] **Restore Open Tabs on Launch** — Persist open tabs and active tab in `kv_store` so relaunching Theia resumes the previous workspace.
- [ ] **Quick Switcher / Command Palette (`Ctrl+K`)** — Keyboard-driven palette to jump to any book, bookshelf, recent read, setting, or reader command.
- [ ] **Shelf Filtering, Sorting & Bulk Actions** — Filter by reading status (`Unread`, `Reading`, `Finished`), tag, or source (`Local` / `Online`); sort by last read, title, author, or progress; multi-select books to move, tag, or delete.
- [ ] **Library Backup & Restore** — One-click `.zip` export and import of `~/.theia-reader` (SQLite database, covers, books, and config) from Settings.
- [ ] **OS File Association** — Register `.epub` (and supported formats) so double-clicking a book in Windows Explorer opens it directly in Theia Reader via CLI arguments.
