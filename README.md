# Theia Reader

A local-first desktop e-book and webnovel reader built with **Wails v3**, **Go**, **React**, **Foliate.js**, and **SQLite**.

Theia Reader combines a distraction-free editorial reading environment with multi-format local library management, optional online webnovel browsing, offline chapter translation, and offline Read Aloud (TTS) powered by local `llama.cpp` models.

---

## Features

### Multi-Format Local Reading
- **Supported formats:** **EPUB**, **CBZ** (comics/manga), **MOBI**, **AZW / AZW3**, and **FB2 / FB2.ZIP / FBZ** via [`foliate-js`](https://github.com/johnfactotum/foliate-js).
- **Tabbed workspace:** Keep multiple books, bookshelves, and online novel tabs open side by side.
- **Standalone reader:** Open any supported book file directly without importing it into your library.
- **Navigation & focus:** Table of contents, CFI-based bookmarks, in-book/in-chapter search, reading progress persistence, and a distraction-free **Focus Mode**.

### Highlights, Margin Notes & Selection Tools
- **Multi-color EPUB highlights:** Annotate passages in five Folio palette colors (Amber, Sage, Rose, Sky, Lavender) with optional margin notes, stored in SQLite and exportable to Markdown.
- **Integrated English dictionary:** Select words or short phrases to look up definitions via the English Wiktionary REST API with part-of-speech tagging (`prose/v3`) and local caching.
- **Context menu actions:** Copy quotes, search within the book, start Read Aloud from a selection, or search the web (Google, DuckDuckGo, Bing, or Yandex).

### Editorial Typography & Themes
- Designed around the **Folio** design system (see [`DESIGN.md`](DESIGN.md)).
- Four reading themes: **Parchment**, **Crisp**, **Sepia**, and **Night**, plus Light/Dark application chrome.
- Configurable font family (`Literata`, `Hanken Grotesk`, `Georgia`, `serif`), font size (`13–28px`), line height (`1.0–3.0`), text justification, and **Paginated** or **Scrolled** layout flow.

### Bookshelves & Library Organization
- Organize local and online books across custom bookshelves with tags, covers, and a **Recently Read** view.
- All library metadata, bookmarks, and highlights are stored locally in SQLite (no external accounts or cloud sync required).

### Online Webnovel Sources (Optional)
- Integrates with [`@lnreader/cli`](https://www.npmjs.com/package/@lnreader/cli) and `@lnreader/cli-browser` (installed on demand inside `~/.theia-reader/lnreader`; requires Node.js 22+).
- Install source plugins, browse popular and latest listings with plugin filters, search across sources, authenticate via an interactive browser flow when needed, and add online novels directly to your bookshelves.

### Local Offline Translation (`llama.cpp`)
- Powered by a shared local `llama.cpp` runtime via [`yzma`](https://github.com/hybridgroup/yzma) with support for **CPU**, **Vulkan**, **CUDA**, **Metal**, and **ROCm** backends and configurable idle auto-unload.
- One-click download for **`tencent/Hy-MT3-1.8B-GGUF`** (`Hy-MT3-1.8B-Q4_K_M.gguf`, SHA-256 verified) or point to your own local `.gguf` model.
- Supports 36 target languages in both EPUB and Online Novel readers with streaming progress, **Translated** and **Bilingual** display modes, and on-disk chapter caching.

### Local Offline Read Aloud / TTS (`Kokoro-82M`)
- Shares the same local `llama.cpp` runtime (`libllama` + `libmtmd`) and idle-unload lifecycle as translation.
- One-click download for **`ggml-org/Kokoro-82M-GGUF`** (`Kokoro-82M-F32.gguf` + `mmproj-Kokoro-82M-F16.gguf`) with 28 built-in English voices (American & British), or configure a custom GGUF + mmproj pair.
- Includes sentence chunking, lookahead pre-synthesis, active-segment highlighting, adjustable playback speed (`0.75x–2.0x`), auto-advance, and a floating mini-player in both EPUB and Online Novel readers.

---

## Tech Stack

| Layer | Technologies |
| --- | --- |
| **Desktop Framework** | [Wails v3](https://v3.wails.io/) |
| **Backend** | Go 1.26, `modernc.org/sqlite` (CGo-free SQLite), `yzma` (`llama.cpp` / `libmtmd`), `prose/v3` |
| **Frontend** | React 19, TypeScript, Vite 8, `@base-ui/react`, `foliate-js`, `lucide-react` |
| **Online Sources (Optional)** | Node.js 22+, `@lnreader/cli`, `@lnreader/cli-browser` |

---

## Getting Started

### Prerequisites

- **Go** `1.26+`
- **Node.js** `22+` and `npm` (for building the frontend, and optionally for online webnovel sources)
- **Wails v3 CLI** — see the [Wails v3 installation guide](https://v3.wails.io/getting-started/installation/)
- Platform WebView dependencies (WebView2 on Windows, WebKitGTK on Linux, or Xcode Command Line Tools on macOS)

### Clone & Run in Development Mode

```bash
git clone https://github.com/trietng/theia-reader.git
cd theia-reader
wails3 dev
```

`wails3 dev` builds the Go backend, generates TypeScript bindings, starts the Vite dev server with hot reload, and launches the desktop window.

### Build for Production

```bash
# Build a production binary into ./bin
wails3 build

# Or package a platform installer / app bundle
wails3 task package
```

### Running Tests & Frontend Checks

```bash
# Go backend unit tests
go test ./...

# Frontend typecheck and production bundle
cd frontend
npm install
npm run build
```

---

## Keyboard Shortcuts

On macOS, substitute `⌘` for `Ctrl` and `⇧` for `Shift`.

| Scope | Shortcut | Action |
| --- | --- | --- |
| **General** | `Ctrl + ,` | Open Settings |
| **General** | `Ctrl + /` | Show Keyboard Shortcuts |
| **General** | `F11` | Toggle Fullscreen |
| **General** | `Ctrl + Shift + H` | Toggle App Bar & Tabs |
| **General** | `Ctrl + Shift + D` | Dictionary Lookup |
| **Library & Tabs** | `Ctrl + O` | Import Book (`EPUB`, `CBZ`, `MOBI`, `AZW3`, `FB2`) |
| **Library & Tabs** | `Ctrl + Shift + O` | Open Standalone Book Reader |
| **Library & Tabs** | `Ctrl + Shift + N` | New Bookshelf |
| **Library & Tabs** | `Ctrl + B` | Toggle Sidebar |
| **Library & Tabs** | `Ctrl + Shift + B` | Browse Online Sources |
| **Library & Tabs** | `Ctrl + W` | Close Active Tab |
| **Library & Tabs** | `Ctrl + Shift + R` | Reload Library |
| **Reader** | `Ctrl + F` | Find in Book / Chapter |
| **Reader** | `Ctrl + D` | Bookmark Current Page (EPUB) |
| **Reader** | `Shift + F11` / `Esc` | Toggle / Exit Focus Mode |
| **Reader** | `Ctrl + +` / `Ctrl + -` / `Ctrl + 0` | Increase / Decrease / Reset Font Size |
| **Reader** | `←` / `→` | Previous / Next Page or Chapter |

---

## Local Data Directory

Theia Reader stores all user data locally under `~/.theia-reader/`:

```text
~/.theia-reader/
├── config.json          # App settings, reading appearance, LLM/translation/TTS config
├── bookshelf.sqlite     # Bookshelves, books, reading progress, bookmarks, highlights
├── kv.sqlite            # Key-value cache (Wiktionary lookups, online source metadata)
├── books/               # Managed local e-book files
├── covers/              # Extracted book cover thumbnails
├── llm/
│   ├── lib/             # Shared llama.cpp / libmtmd runtime libraries
│   └── models/          # Downloaded GGUF models (translation/ and tts/)
├── lnreader/            # Managed @lnreader/cli & @lnreader/cli-browser (when installed)
└── logs/                # Rotating application logs (theia.log)
```

---

## Project Structure

```text
theia-reader/
├── main.go              # Wails v3 application entry point and service wiring
├── internal/
│   ├── logging/         # Structured slog + rotating file logger
│   ├── service/         # Backend services (bookshelf, config, kv, online sources, LLM runtime, translation, TTS, dictionary)
│   └── utils/           # Image processing utilities
├── frontend/
│   ├── src/
│   │   ├── components/  # Reader views, bookshelf, online browser, settings, modals, shared UI
│   │   ├── hooks/       # Reading appearance, LLM, translation, and TTS state hooks
│   │   ├── screens/     # Main workspace screen
│   │   └── utils/       # Format registry, EPUB parsing, highlights, DOM search, shortcuts
│   └── bindings/        # Auto-generated Wails v3 TypeScript bindings
├── build/               # Wails v3 build configuration, icons, and platform Taskfiles
├── DESIGN.md            # Folio design system specification
└── ROADMAP.md           # Planned features and roadmap
```

---

## Roadmap

See [`ROADMAP.md`](ROADMAP.md) for planned features and ongoing work, including offline chapter downloads, EPUB export for online novels, per-book translation glossaries, and vocabulary export.

---

## License

This project is licensed under the **GNU General Public License v3.0** — see [`LICENSE`](LICENSE) for details.
