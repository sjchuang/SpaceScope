<p align="center"><img src="assets/icon.png" width="128" alt="SpaceScope icon" /></p>

# SpaceScope

**SpaceScope** shows what is filling your disk as an interactive sunburst chart, helps you clean it up safely, and can ask an AI model running on your own computer which files are safe to delete.

![SpaceScope Screenshot](assets/screenshot.png)

## ✨ Features

### See where the space went
- **Sunburst chart** of any folder or drive: every ring is one level deeper, every slice is sized by what it holds
- **Fast scanning** with live progress and a cancel button. On Windows a native scanner reads sizes straight from the folder listings: a whole drive with a million files takes about 5 seconds on an SSD
- **Hidden files are counted**, links are not followed, and folders that cannot be read are reported instead of silently ignored
- **Contents list** sorted by size next to the chart, plus a **Largest files** tab for the whole folder
- **Look inside** any folder with a double-click; breadcrumbs, the chart centre and Backspace take you back up
- **Previews** for text and images, and details such as size, share of the folder and dates

### Tidy up safely
- **Move to the Recycle Bin / Trash**, always after a confirmation and never permanently
- Sizes update in place after deleting, without scanning again
- **Open**, **Show in Explorer / Finder** and **Copy path** for every item

### Ask a local AI what can go
SpaceScope can ask a language model running on your own computer through [Ollama](https://ollama.com) how important each item is. Nothing is uploaded.

| Colour by importance | Cleanup suggestions |
|---|---|
| ![Chart coloured by importance](assets/screenshot-importance.png) | ![Cleanup suggestions](assets/screenshot-cleanup.png) |

- Every item gets a **score from 0 (safe to delete) to 100 (keep)**, a category and a one-sentence reason
- The model follows a dedicated judging guide ([SKILL.md](electron/skills/file-importance/SKILL.md)) and sees facts about each item: name, size, dates, a sample of text content and what a folder contains
- **Cleanup suggestions** list everything from least to most important; tick what you agree with and delete it in one go
- The chart can be **coloured by importance** instead of by folder
- Models are **chosen for you** among the ones your Ollama has installed, or picked from a menu that shows what each model can do (tools, vision, reasoning). Suggested models can be **downloaded from that menu**
- Optional: let a vision model look at images first (slower, more accurate)
- Add **your own rules** in plain words, for example "Anything under Clients is important"
- Results are remembered until the file changes

### Talk to a data management expert
The panel on the left is a conversation with the same local model. It folds away to a narrow strip and comes back with `Ctrl/⌘ + E`. Drag its right edge to make it wider or narrower; the width is remembered, and a double-click on the edge resets it.

- **Conversations are kept**: browse, search, rename, continue or delete earlier ones. They are stored on your computer only
- **Attach files to analyse** with the paperclip or by dropping them on the panel: text, CSV, Excel, Word and PowerPoint files, and pictures. Long files are given to the model in part, and it is told so
- **Switch models** right under the question box
- It also works before a folder is open, for questions and attached files
- Ask in your own words: *What is taking up the most space? What can I safely delete? Are there duplicates? How should I organise this?*
- The expert **looks things up in your scan** before it answers: it can list folders, find the largest or oldest files, search by name or type, add up file types, spot likely duplicates and read the start of a text file
- Paths in its answers are **links**: click one to jump to that item in the chart
- It can **work the app for you**: "go to the biggest folder", "open that in Explorer", "delete those installers". Deleting always shows the usual confirmation first and goes to the Recycle Bin / Trash, so nothing disappears without your say
- It follows its own guide ([SKILL.md](electron/skills/data-expert/SKILL.md)), which you can read and adapt

### Everyday comfort
- **English and Traditional Chinese (繁體中文)**, following the system language by default
- Reopens the last folder on start and remembers recent folders
- Drag a folder onto the window to scan it
- **Scanning again is quick** on Linux and macOS: folders that nothing was added to or removed from since the last scan are not read again (measured on half a million files: 43 s down to under 3 s). A file rewritten in place can then show its old size until `Shift + F5` reads everything. Windows scans with a native scanner that is as fast either way, so it always reads everything
- **Updates itself** on Windows: new versions download in the background and install with one click
- Runs on **Windows, macOS and Linux**

### Keyboard shortcuts

| Key | Action |
|---|---|
| `Ctrl/⌘ + O` | Choose a folder |
| `F5` or `Ctrl/⌘ + R` | Scan again |
| `Shift + F5` | Scan again, reading every folder (Linux and macOS) |
| `Enter` | Look inside the selected folder |
| `Backspace` | Go up one level |
| `Delete` | Move the selected item to the Recycle Bin / Trash |
| `Ctrl/⌘ + E` | Show or hide the conversation |
| `Ctrl/⌘ + ,` | Settings |
| `Esc` | Close a dialog or clear the selection |

## 🛠️ Tech Stack

| Category | Technology |
|----------|-----------|
| **Framework** | Electron (sandboxed renderer, isolated context) |
| **Frontend** | React, TypeScript, Tailwind CSS |
| **Build Tool** | Vite, esbuild |
| **Visualization** | Custom sunburst layout, drawn with D3 shapes |
| **Database** | better-sqlite3 |
| **AI Integration** | Ollama (local language and vision models) |
| **Tests** | Vitest (unit), Playwright (end-to-end on the real app) |

## 📦 Installation

Install the latest release with a single command.

### Windows

Open **PowerShell** and run:

```powershell
irm https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.ps1 | iex
```

This downloads the prebuilt app into `%LOCALAPPDATA%\Programs\SpaceScope` and adds a **SpaceScope** shortcut to the Start Menu. No administrator rights, Node.js or build tools are needed.

Prefer a regular installer? Download `SpaceScope-Setup-<version>.exe` from the [latest release](https://github.com/sjchuang/SpaceScope/releases/latest) and run it.

> The app is not code-signed, so Windows SmartScreen may ask for confirmation the first time you start it.

**Updates install themselves on Windows.** From 0.2.2 on, SpaceScope downloads a new version in the background while you work. When it is ready, the title bar shows **Restart to update**: one click installs it and reopens the app. If you just close the app instead, the update is installed then. Versions before 0.2.2 need one last manual install.

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.sh | sh
```

This builds the latest release from source and adds a `spacescope` launcher to `~/.local/bin` (make sure that directory is on your `PATH`). It requires **git**, **curl** and **Node.js 18+**.

- **macOS**: you get a regular **SpaceScope** app in `/Applications` (or `~/Applications` if your account cannot write there), which you can open from Launchpad or Spotlight and keep in the Dock
- **Linux**: the app lives in `~/.spacescope` and is added to the applications menu

The build takes a few minutes, most of it downloading Electron. The installer shows each step with a dot every five seconds; if a step fails it prints the end of the output and keeps all of it in `~/.spacescope/install.log`.

Start it like any other app, or with `spacescope`. Run the install command again to update; the app tells you when a new version is out.

#### Linux: the sandbox

Ubuntu 23.10 and later, and some other distributions, do not let ordinary programs create the isolated environment that Electron's sandbox needs. On such a system `spacescope` starts **without the sandbox** and says so in the terminal. To turn the sandbox on, run this once:

```bash
sudo chown root:root ~/.spacescope/app/node_modules/electron/dist/chrome-sandbox
sudo chmod 4755 ~/.spacescope/app/node_modules/electron/dist/chrome-sandbox
```

Updating replaces that file, so run the two commands again after each update.

If you installed before this was handled and see `The SUID sandbox helper binary was found, but is not configured correctly`, run the install command again or use the two commands above.

### Installer options

Both installers read optional environment variables:

| Variable | Applies to | Purpose |
|----------|-----------|---------|
| `SPACESCOPE_VERSION` | both | Install a specific version (e.g. `0.1.0`) instead of the latest |
| `SPACESCOPE_INSTALL_DIR` | Windows | Install location |
| `SPACESCOPE_HOME` | macOS / Linux | Build and log location; on Linux also where the app is installed |
| `SPACESCOPE_APPS_DIR` | macOS | Where `SpaceScope.app` is placed |
| `SPACESCOPE_BIN_DIR` | macOS / Linux | Where the `spacescope` launcher is placed |

```powershell
# Windows: install a specific version
$env:SPACESCOPE_VERSION = '0.1.0'; irm https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.ps1 | iex
```

```bash
# macOS / Linux: install a specific version
curl -fsSL https://raw.githubusercontent.com/sjchuang/SpaceScope/main/install.sh | SPACESCOPE_VERSION=0.1.0 sh
```

### Uninstalling

- **Windows**: delete `%LOCALAPPDATA%\Programs\SpaceScope` and the **SpaceScope** shortcut in the Start Menu
- **macOS**: move **SpaceScope** from Applications to the Trash, then `rm -rf ~/.spacescope ~/.local/bin/spacescope`
- **Linux**: `rm -rf ~/.spacescope ~/.local/bin/spacescope ~/.local/share/applications/spacescope.desktop`

### Optional extras

- [Ollama](https://ollama.com) with at least one language model for the AI analysis and the expert. SpaceScope suggests models and can download them for you; good choices in December 2026 are `qwen3.8:27b` or `gemma4:26b` (24 GB of memory), `gpt-oss:20b`, `gemma4:12b` or `qwen3.5:9b` (16 GB), and `gemma4:e4b` or `qwen3.5:4b` (8 GB)

## 🚀 Building from Source

### Prerequisites

- Node.js (v18 or higher)
- npm
- [Ollama](https://ollama.com) (optional, for the AI analysis)

### Setup

Clone the repository and install dependencies:

```bash
git clone https://github.com/sjchuang/SpaceScope.git
cd SpaceScope
npm install
```

### Running Locally

Start the application in development mode:

```bash
npm start
```

This command builds both the React frontend and Electron main process, then launches the app.

`npm install` also fetches the native SQLite module that matches Electron, so no compiler is needed on Windows, macOS or Linux.

### Packaging

To package the application for your OS:

```bash
npm run dist
```

The output will be available in the `release` directory.

> On Windows, packaging needs permission to create symbolic links: enable **Developer Mode** in Windows Settings, or run the command from an elevated terminal.

### Tests

```bash
npm run typecheck   # TypeScript, renderer and main process
npm test            # unit tests
npm run test:e2e    # builds the app, then drives the real window through 26 user scenarios
```

The end-to-end tests use a temporary folder, a temporary profile and a stand-in for Ollama, so they never touch your files or need a model. Screenshots of every step are written to `test-results/`.

### Publishing a Release

Bump `version` in `package.json`, then push a matching tag. GitHub Actions runs the tests, builds the Windows packages and publishes the release that the installers and the in-app update check use:

```bash
git tag v0.2.0
git push origin v0.2.0
```

## 🎮 How to Use

1. **Choose a folder** on the welcome screen, drop one onto the window, or pick a recent one
2. **Explore**: hover for details, click to select, double-click a folder to look inside, click the centre to go back up
3. **Clean up**: select an item and press **Delete**; it goes to the Recycle Bin / Trash after you confirm
4. **Ask the AI** (optional): start Ollama, press **Analyze with AI**, then review the cleanup suggestions. Models, image analysis and your own rules are in **Settings**
5. **Ask the expert** (optional): open the panel on the left and type a question about what you see, or attach a file

> AI scores are advice from a language model, not a guarantee. Deleted items go to the Recycle Bin / Trash, so a mistake can be undone.

## 📁 Project Structure

```
SpaceScope/
├── electron/
│   ├── main.ts          # Main process: window, IPC, file operations
│   ├── preload.ts       # The only bridge between the page and the main process
│   ├── scanner.ts       # File system scanner (JavaScript, all systems)
│   ├── scanner-native.ts # Reads the result of the fast Windows scanner
│   ├── expert.ts        # Conversation with the data management expert
│   ├── attachments.ts   # Reads files attached to a question (text, Office documents, pictures)
│   ├── updater.ts       # In-app updates
│   ├── database.ts      # SQLite: saved AI results, conversations, settings, app state
│   ├── ai-service.ts    # Ollama integration and judging
│   └── skills/          # The guides given to the language model
├── native/
│   └── scan-helper.cs   # Fast Windows scanner, built with the C# compiler that ships with Windows
├── src/
│   ├── App.tsx          # Application shell
│   ├── components/      # Chart, details panel, dialogs
│   ├── lib/             # Formatting, tree helpers, the expert's tools, suggested models
│   └── i18n.tsx         # English and Traditional Chinese strings
├── tests/               # Unit and end-to-end tests
├── assets/              # Icon and screenshots
├── install.sh           # One-line installer (macOS / Linux)
└── install.ps1          # One-line installer (Windows)
```

## 📄 License

MIT License - feel free to use and modify!

---

*Visualization inspired by various disk usage tools, re-imagined with a focus on aesthetics, interactivity, and intelligent file analysis.*