# PDF Tool

A free, private, ad‑free PDF viewer, editor and signer for Windows.
No accounts, no subscriptions, no tracking. Your documents never leave your computer.

![PDF Tool marking up a document](docs/screenshot-markup.png)

## Features

**View**
- Fast, accurate rendering (Mozilla's pdf.js, the engine inside Firefox)
- Page thumbnails, zoom (Ctrl + mouse wheel, fit width / whole page), rotate, find (Ctrl+F)
- Dark theme by default, light theme toggle
- Opens password‑protected PDFs

**Mark up**
- Highlighter: select text, or drag a box over anything (scans, images)
- Pen, text boxes, rectangles, ellipses, lines and arrows, in any color and thickness
- Date / time stamp, insert images
- Move, resize, recolor or delete anything you've added; undo / redo everything

**Sign**
- Draw, type or upload your signature; it's remembered for next time
- Optional date & time stamp printed under each signature
- Optional **tamper‑evident Digital ID seal** (toggle per signature): the same kind of
  certificate signature Adobe Acrobat makes. Anyone can check who signed, when, and
  whether anything changed afterwards, either in this app (*Sign ▸ Verify signatures*)
  or in Adobe Reader. Create your own ID in the app, or import a `.pfx` / `.p12` from work.
- Fill in PDF forms

**Pages & files**
- Drag thumbnails to reorder; rotate, delete, insert blank pages
- Insert pages from other files, extract pages, split into single pages
- Combine many files into one PDF
- Opens PDF, images (JPG, PNG, GIF, BMP, WebP, multi‑page TIFF), text files, and
  Word / Excel / PowerPoint (converted with Microsoft Office or LibreOffice if installed)

**Share**
- Print, or use *Microsoft Print to PDF*
- Windows Share panel (Teams, Outlook, Mail, Nearby Share and other apps)
- Email as attachment (opens a new Outlook message with the PDF attached)
- Show in folder, to drag into Teams, a chat or a website

**Works everywhere.** Markup and signatures are drawn into the page itself, so saved
files look identical in Edge, Chrome, Firefox, Adobe Reader, phones and printers.

## Install

1. Open the repository's **Releases** page (or the latest **Actions** run, see below).
2. Download `PDF Tool_x.y.z_x64-setup.exe` and run it. No admin rights needed.
3. Windows may show **"Windows protected your PC"** because the installer isn't signed
   with a paid code-signing certificate. Click **More info ▸ Run anyway**.

To make PDF Tool your default PDF app: right-click any PDF ▸ **Open with** ▸
**Choose another app** ▸ **PDF Tool** ▸ **Always**.

Requires Windows 10 or 11 (64-bit). The installer is under 10 MB.

## Building the installer with GitHub (no tools needed on your PC)

Every push to `main` builds the Windows installer automatically
(`.github/workflows/build.yml`).

- **Test build:** push your changes, open the **Actions** tab, click the newest run,
  and download **PDF-Tool-Windows** under *Artifacts*. It's a zip with the
  `-setup.exe` (and an `.msi`) inside.
- **Release:** create and push a version tag. The installer is attached to a new
  GitHub Release that anyone with access can download:
  ```
  git tag v0.1.0
  git push origin v0.1.0
  ```

Before tagging a new version, bump `version` in `package.json` and
`src-tauri/tauri.conf.json` (and `src-tauri/Cargo.toml`).

## Developing locally

Requirements: [Node.js 20+](https://nodejs.org). For the desktop app also
[Rust](https://rustup.rs) and the Microsoft C++ Build Tools (see the
[Tauri prerequisites](https://v2.tauri.app/start/prerequisites/)).

```bash
npm install
npm run dev          # runs the app in your browser at http://localhost:5173
npx tauri dev        # runs the real desktop app with hot reload
npx tauri build      # builds the installer into src-tauri/target/release/bundle/
```

In the browser version, Office conversion, Outlook email and "Show in folder" aren't
available, and saving downloads the file. Everything else works the same.

### Project layout

| Path | What it does |
| --- | --- |
| `src/main.js` | App start-up, toolbar, keyboard shortcuts, open / save |
| `src/viewer.js` | pdf.js viewer (rendering, zoom, find, passwords) |
| `src/overlay.js` | Markup layer: drawing, selecting, moving, text editing |
| `src/markup.js` | Markup geometry shared by the screen and the saved file |
| `src/exporter.js` | Writes markup into the PDF (pdf-lib) |
| `src/signature.js` | Signature pad, Sign menu, Digital ID dialogs |
| `src/certificate.js` | Digital ID creation / import, PKCS#7 signing and verification |
| `src/pages.js` | Thumbnails and page operations |
| `src/importer.js` | Images / text / Office → PDF, combining files |
| `src/share.js` | Print, Share panel, email |
| `src/platform.js` | Desktop (Tauri) vs. browser differences |
| `src-tauri/` | The Windows app shell (Rust): file access, Office conversion, Outlook |

## Privacy & security

- Nothing is uploaded anywhere. The app makes no network requests.
- Saved signatures and your Digital ID are stored only on your computer, in the app's
  local data. The Digital ID is encrypted with the password you choose.
- PDFs' embedded JavaScript is never run.

## Known limitations

- **Restricted PDFs** (password‑protected or "no editing" files): you can view, fill
  forms and print them, but markup can't be saved into them. Print to
  *Microsoft Print to PDF* to make an editable copy.
- **Saving a digitally signed PDF** with changes breaks the existing signature. The
  app warns you first; use *Save a copy* to keep the original intact.
- **Tamper-evident seals** use the signing computer's clock for the time (no online
  time-stamp authority). A self-signed Digital ID shows as "identity unknown" in Adobe
  until the recipient chooses to trust it; the seal still detects any change.
- **Send-for-signature workflows** (DocuSign-style emailing a document to others and
  tracking who has signed) would need a server, so they're out of scope. Sign, then share.
- **Office files** need Microsoft Office or the free LibreOffice installed to open.
- Typed text uses Helvetica; characters outside Western European languages show as `?`
  in the saved file.

## Credits

Built with [Tauri](https://tauri.app), [pdf.js](https://mozilla.github.io/pdf.js/)
(Apache-2.0), [pdf-lib](https://pdf-lib.js.org) (MIT),
[node-forge](https://github.com/digitalbazaar/forge) (BSD-3-Clause),
[@signpdf](https://github.com/vbuch/node-signpdf) (MIT),
[Lucide icons](https://lucide.dev) (ISC) and [UTIF](https://github.com/photopea/UTIF.js) (MIT).

## License

MIT. See [LICENSE](LICENSE).
