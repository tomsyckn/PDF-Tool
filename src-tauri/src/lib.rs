//! Native side of PDF Tool.
//!
//! Almost everything happens in the web front-end (pdf.js + pdf-lib). The
//! native layer only does what a web page can't: read/write files anywhere on
//! disk, hand files to Office / Outlook for conversion and e-mail, and route
//! "Open with…" requests from Windows Explorer into the running window.

use std::path::{Path, PathBuf};
use std::process::Command;

use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};

#[cfg(windows)]
use std::os::windows::process::CommandExt;

/// Don't flash a console window when we start PowerShell.
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

fn hidden_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

/// File paths passed on the command line (Explorer "Open with", double-click
/// on an associated .pdf, drag onto the .exe).
fn files_from_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .filter(|a| Path::new(a).is_file())
        .cloned()
        .collect()
}

#[tauri::command]
fn startup_files() -> Vec<String> {
    let args: Vec<String> = std::env::args().collect();
    files_from_args(&args)
}

#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path)
        .map(Response::new)
        .map_err(|e| format!("Could not read {path}: {e}"))
}

/// Raw binary body = file contents, `path` header = URI-encoded destination.
#[tauri::command]
fn write_file(request: Request<'_>) -> Result<(), String> {
    let path = request
        .headers()
        .get("path")
        .and_then(|v| v.to_str().ok())
        .map(percent_decode)
        .ok_or("Missing path")?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected binary body".into());
    };
    // Write to a temp file first, then rename, so a crash mid-save never
    // destroys the user's original document.
    let target = PathBuf::from(&path);
    let tmp = target.with_extension("pdftool-tmp");
    std::fs::write(&tmp, data).map_err(|e| format!("Could not save {path}: {e}"))?;
    std::fs::rename(&tmp, &target).or_else(|_| {
        // rename can fail across volumes or if the target is locked; fall back.
        let r = std::fs::copy(&tmp, &target).map(|_| ());
        let _ = std::fs::remove_file(&tmp);
        r
    })
    .map_err(|e| format!("Could not save {path}: {e}. Is it open in another program?"))
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(b) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(b);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A path inside %TEMP%\PDF Tool\ for files we hand to other programs.
#[tauri::command]
fn temp_path(name: String) -> Result<String, String> {
    let dir = std::env::temp_dir().join("PDF Tool");
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let safe: String = name
        .chars()
        .map(|c| if "<>:\"/\\|?*".contains(c) || c.is_control() { '_' } else { c })
        .collect();
    Ok(dir.join(safe).to_string_lossy().into_owned())
}

const OFFICE_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$in = $env:PT_IN; $out = $env:PT_OUT; $kind = $env:PT_KIND
if ($kind -eq 'word') {
  $app = New-Object -ComObject Word.Application; $app.Visible = $false; $app.DisplayAlerts = 0
  try { $d = $app.Documents.Open($in, $false, $true); $d.ExportAsFixedFormat($out, 17); $d.Close($false) } finally { $app.Quit() }
} elseif ($kind -eq 'excel') {
  $app = New-Object -ComObject Excel.Application; $app.Visible = $false; $app.DisplayAlerts = $false
  try { $b = $app.Workbooks.Open($in, 0, $true); $b.ExportAsFixedFormat(0, $out); $b.Close($false) } finally { $app.Quit() }
} elseif ($kind -eq 'powerpoint') {
  $app = New-Object -ComObject PowerPoint.Application
  try { $p = $app.Presentations.Open($in, -1, 0, 0); $p.SaveAs($out, 32); $p.Close() } finally { $app.Quit() }
}
"#;

fn office_kind(ext: &str) -> Option<&'static str> {
    match ext {
        "doc" | "docx" | "docm" | "rtf" | "odt" | "wpd" => Some("word"),
        "xls" | "xlsx" | "xlsm" | "ods" | "csv" => Some("excel"),
        "ppt" | "pptx" | "pptm" | "odp" | "pps" | "ppsx" => Some("powerpoint"),
        _ => None,
    }
}

/// Convert an Office document to PDF using whatever is installed:
/// Microsoft Office (via COM) first, then LibreOffice if present.
#[tauri::command]
async fn convert_office(path: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || convert_office_blocking(&path))
        .await
        .map_err(|e| e.to_string())?
}

fn convert_office_blocking(path: &str) -> Result<String, String> {
    let src = Path::new(path);
    let ext = src
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let kind = office_kind(&ext).ok_or("Not an Office document")?;
    let stem = src.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or("document".into());
    let out = temp_path(format!("{stem}.pdf"))?;
    let _ = std::fs::remove_file(&out);

    // 1. Microsoft Office
    let ms = hidden_command("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", OFFICE_SCRIPT])
        .env("PT_IN", path)
        .env("PT_OUT", &out)
        .env("PT_KIND", kind)
        .output();
    if Path::new(&out).is_file() {
        return Ok(out);
    }

    // 2. LibreOffice
    let candidates = [
        r"C:\Program Files\LibreOffice\program\soffice.exe",
        r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
        "soffice",
    ];
    let out_dir = Path::new(&out).parent().unwrap().to_path_buf();
    for exe in candidates {
        let ok = hidden_command(exe)
            .args(["--headless", "--convert-to", "pdf", "--outdir"])
            .arg(&out_dir)
            .arg(path)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        if ok && Path::new(&out).is_file() {
            return Ok(out);
        }
    }

    let detail = ms
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stderr).trim().to_string())
        .filter(|s| !s.is_empty())
        .map(|s| format!("\n\nDetails: {}", s.lines().next().unwrap_or("")))
        .unwrap_or_default();
    Err(format!(
        "Opening this file needs Microsoft Office or the free LibreOffice installed on this computer.{detail}"
    ))
}

const OUTLOOK_SCRIPT: &str = r#"
$ErrorActionPreference = 'Stop'
$o = New-Object -ComObject Outlook.Application
$m = $o.CreateItem(0)
$m.Subject = $env:PT_SUBJECT
$null = $m.Attachments.Add($env:PT_FILE)
$m.Display()
"#;

/// Open a new Outlook (classic) message with the file attached.
/// Returns Err if Outlook isn't available so the UI can fall back.
#[tauri::command]
async fn email_with_outlook(path: String, subject: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let out = hidden_command("powershell.exe")
            .args(["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", OUTLOOK_SCRIPT])
            .env("PT_FILE", &path)
            .env("PT_SUBJECT", &subject)
            .output()
            .map_err(|e| e.to_string())?;
        if out.status.success() {
            Ok(())
        } else {
            Err(String::from_utf8_lossy(&out.stderr).into_owned())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

pub fn run() {
    tauri::Builder::default()
        // Must be first: a second launch (e.g. double-clicking another PDF)
        // forwards its files to the window that's already open.
        .plugin(tauri_plugin_single_instance::init(|app: &AppHandle, argv, _cwd| {
            let files = files_from_args(&argv);
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            if !files.is_empty() {
                let _ = app.emit("open-files", files);
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            startup_files,
            read_file,
            write_file,
            temp_path,
            convert_office,
            email_with_outlook
        ])
        .run(tauri::generate_context!())
        .expect("error while running PDF Tool");
}
