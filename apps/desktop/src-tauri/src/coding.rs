//! Local code runner for Go, Rust, and uv-backed Python coding exercises.
//!
//! User code never reaches a shell: the language is checked against a fixed
//! allowlist, sources are written into a unique temporary directory, the
//! compiler is invoked directly with a sanitized environment and offline
//! flags, and every process has a wall-clock timeout, output cap and
//! cancellation flag. Temporary directories are always removed.

use std::collections::HashMap;
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

pub const MAX_OUTPUT_BYTES: u64 = 64 * 1024;
pub const MAX_CODE_BYTES: usize = 128 * 1024;
pub const MAX_TESTS: usize = 12;
pub const MAX_STDIN_BYTES: usize = 64 * 1024;
pub const COMPILE_TIMEOUT: Duration = Duration::from_secs(20);
pub const RUN_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodingTestRequest {
    pub test_id: String,
    pub input: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodingRunRequest {
    pub language: String,
    pub run_id: String,
    pub code: String,
    pub tests: Vec<CodingTestRequest>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodingTestResult {
    pub test_id: String,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub truncated: bool,
    pub duration_ms: u64,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodingRunResponse {
    pub language: String,
    pub compile_error: Option<String>,
    pub results: Vec<CodingTestResult>,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainInfo {
    pub available: bool,
    pub version: Option<String>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ToolchainStatus {
    pub go: ToolchainInfo,
    #[serde(rename = "rust")]
    pub rust_lang: ToolchainInfo,
    pub uv: ToolchainInfo,
}

#[derive(Debug, Clone)]
struct Toolchain {
    /// Compiler binary invoked directly; never a shell or user-chosen path.
    program: PathBuf,
    version: String,
    root: Option<PathBuf>,
}

#[derive(Debug, Clone, Default)]
struct ProbedToolchains {
    go: Option<Toolchain>,
    rust: Option<Toolchain>,
    uv: Option<Toolchain>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CodingRunOutcome {
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub timed_out: bool,
    pub cancelled: bool,
    pub truncated: bool,
    pub duration_ms: u64,
    pub output_limit_reached: bool,
    pub error: Option<String>,
}

static RUNS: LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct RunRegistration {
    run_id: String,
    flag: Arc<AtomicBool>,
}

impl RunRegistration {
    fn new(run_id: &str) -> Self {
        let flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut runs) = RUNS.lock() {
            runs.insert(run_id.to_string(), Arc::clone(&flag));
        }
        Self {
            run_id: run_id.to_string(),
            flag,
        }
    }

    fn flag(&self) -> &Arc<AtomicBool> {
        &self.flag
    }
}

impl Drop for RunRegistration {
    fn drop(&mut self) {
        if let Ok(mut runs) = RUNS.lock() {
            runs.remove(&self.run_id);
        }
    }
}

/// Marks an in-flight native run as cancelled; its process is killed shortly.
pub fn cancel_run(run_id: &str) {
    let flag = RUNS.lock().ok().and_then(|runs| runs.get(run_id).cloned());
    if let Some(flag) = flag {
        flag.store(true, Ordering::SeqCst);
    }
}

fn executable_name(base: &str) -> String {
    if cfg!(windows) {
        format!("{base}.exe")
    } else {
        base.to_string()
    }
}

fn find_in_path(name: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    for entry in std::env::split_paths(&path) {
        let candidate = entry.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn find_toolchain_binary(base: &str) -> Option<PathBuf> {
    let exe = executable_name(base);
    if let Some(found) = find_in_path(&exe) {
        return Some(found);
    }
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        let home = PathBuf::from(home);
        candidates.push(home.join(".cargo").join("bin").join(&exe));
        candidates.push(home.join("go").join("bin").join(&exe));
        candidates.push(home.join(".local").join("bin").join(&exe));
    }
    if let Some(cargo_home) = std::env::var_os("CARGO_HOME") {
        candidates.push(PathBuf::from(cargo_home).join("bin").join(&exe));
    }
    if let Some(go_root) = std::env::var_os("GOROOT") {
        candidates.push(PathBuf::from(go_root).join("bin").join(&exe));
    }
    for fixed in [
        "/usr/local/go/bin/go",
        "/opt/homebrew/bin/go",
        "/usr/local/bin/rustc",
        "/opt/homebrew/bin/rustc",
        "/usr/local/bin/uv",
        "/opt/homebrew/bin/uv",
    ] {
        candidates.push(PathBuf::from(fixed));
    }
    candidates.into_iter().find(|candidate| candidate.is_file())
}

fn probe_version(program: &Path, args: &[&str]) -> Option<String> {
    let output = Command::new(program).args(args).output().ok()?;
    if !output.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text.lines().next().unwrap_or("").trim().to_string())
    }
}

fn probe_go() -> Option<Toolchain> {
    let program = find_toolchain_binary("go")?;
    let version = probe_version(&program, &["version"])?;
    let root = probe_version(&program, &["env", "GOROOT"])
        .map(PathBuf::from)
        .filter(|path| path.is_dir());
    Some(Toolchain {
        program,
        version,
        root,
    })
}

fn probe_rust() -> Option<Toolchain> {
    let found = find_toolchain_binary("rustc")?;
    let version = probe_version(&found, &["--version"])?;
    let sysroot = probe_version(&found, &["--print", "sysroot"]).map(PathBuf::from);
    // A rustup shim needs HOME/RUSTUP_HOME to resolve its default toolchain.
    // When possible, invoke the sysroot compiler directly with a clean env.
    let program = sysroot
        .as_ref()
        .map(|root| root.join("bin").join(executable_name("rustc")))
        .filter(|path| path.is_file())
        .unwrap_or(found);
    Some(Toolchain {
        program,
        version,
        root: sysroot,
    })
}

fn probe_uv() -> Option<Toolchain> {
    let program = find_toolchain_binary("uv")?;
    let version = probe_version(&program, &["--version"])?;
    Some(Toolchain {
        program,
        version,
        root: None,
    })
}

fn probe_toolchains() -> ProbedToolchains {
    ProbedToolchains {
        go: probe_go(),
        rust: probe_rust(),
        uv: probe_uv(),
    }
}

fn toolchain_hint(base: &str, path_name: &str) -> String {
    if find_toolchain_binary(base).is_some() {
        format!("{path_name} was found but could not be run.")
    } else if path_name == "Go" {
        "Go was not found on your PATH.".to_string()
    } else if path_name == "uv" {
        "uv was not found on your PATH. Install uv from https://docs.astral.sh/uv/ and reopen Settings → Study; Python falls back to the built-in sandbox until then.".to_string()
    } else {
        "Rust (rustc) was not found on your PATH.".to_string()
    }
}

fn toolchain_info(probe: &Option<Toolchain>, base: &str, label: &str) -> ToolchainInfo {
    match probe {
        Some(toolchain) => ToolchainInfo {
            available: true,
            version: Some(toolchain.version.clone()),
            hint: None,
        },
        None => ToolchainInfo {
            available: false,
            version: None,
            hint: Some(toolchain_hint(base, label)),
        },
    }
}

/// Probes the locally installed Go, Rust, and uv toolchains for Settings → Study.
pub fn detect_toolchains() -> ToolchainStatus {
    let probed = probe_toolchains();
    ToolchainStatus {
        go: toolchain_info(&probed.go, "go", "Go"),
        rust_lang: toolchain_info(&probed.rust, "rustc", "Rust"),
        uv: toolchain_info(&probed.uv, "uv", "uv"),
    }
}

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn create() -> Result<Self, String> {
        let base = std::env::temp_dir();
        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        for _ in 0..16 {
            let sequence = TEMP_COUNTER.fetch_add(1, Ordering::SeqCst);
            let path = base.join(format!("goosh-coding-{pid}-{nanos}-{sequence}"));
            match fs::create_dir(&path) {
                Ok(()) => {
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::PermissionsExt;
                        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o700));
                    }
                    return Ok(Self { path });
                }
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(error) => {
                    return Err(format!(
                        "Could not create a temporary work directory: {error}"
                    ));
                }
            }
        }
        Err("Could not create a unique temporary work directory.".to_string())
    }

    fn path(&self) -> &Path {
        &self.path
    }

    fn join(&self, name: &str) -> PathBuf {
        self.path.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn sanitized_path_env() -> OsString {
    std::env::var_os("PATH").unwrap_or_else(|| OsString::from("/usr/local/bin:/usr/bin:/bin"))
}

/// Builds a command with no inherited environment except the minimal bits a
/// linker needs. App keys, HOME credentials and provider settings never leak.
fn sanitized_command(program: &Path, cwd: &Path, home: &Path) -> Command {
    let mut command = Command::new(program);
    command.current_dir(cwd);
    command.env_clear();
    command.env("PATH", sanitized_path_env());
    command.env("HOME", home);
    command.env("TMPDIR", home);
    command.env("TEMP", home);
    command.env("TMP", home);
    #[cfg(windows)]
    {
        for key in ["SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT"] {
            if let Some(value) = std::env::var_os(key) {
                command.env(key, value);
            }
        }
    }
    command
}

fn kill_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

fn read_capped(path: &Path, limit: u64) -> (String, bool) {
    let Ok(mut file) = File::open(path) else {
        return (String::new(), false);
    };
    let metadata = file.metadata().ok();
    let total = metadata.as_ref().map(|meta| meta.len()).unwrap_or(0);
    let mut bytes = Vec::new();
    let mut limited = file.by_ref().take(limit);
    let _ = limited.read_to_end(&mut bytes);
    let text = String::from_utf8_lossy(&bytes).to_string();
    (text, total > limit)
}

fn run_process(
    command: &mut Command,
    stdin_path: &Path,
    stdout_path: &Path,
    stderr_path: &Path,
    timeout: Duration,
    cancel: Option<&Arc<AtomicBool>>,
) -> Result<CodingRunOutcome, String> {
    let stdin = File::open(stdin_path)
        .map_err(|error| format!("Could not prepare standard input: {error}"))?;
    let stdout = File::create(stdout_path)
        .map_err(|error| format!("Could not prepare standard output: {error}"))?;
    let stderr = File::create(stderr_path)
        .map_err(|error| format!("Could not prepare standard error: {error}"))?;
    command
        .stdin(Stdio::from(stdin))
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::from(stderr));
    let started = Instant::now();
    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start the compiler or program: {error}"))?;
    let mut timed_out = false;
    let mut cancelled = false;
    let mut output_limit_reached = false;
    let mut exit_code: Option<i32> = None;
    let mut error: Option<String> = None;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                exit_code = status.code();
                break;
            }
            Ok(None) => {}
            Err(io_error) => {
                error = Some(format!("Could not monitor the program: {io_error}"));
                kill_child(&mut child);
                break;
            }
        }
        if cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            cancelled = true;
            kill_child(&mut child);
            break;
        }
        if started.elapsed() >= timeout {
            timed_out = true;
            kill_child(&mut child);
            break;
        }
        let too_much_output = [stdout_path, stderr_path].iter().any(|path| {
            fs::metadata(path)
                .map(|meta| meta.len() > MAX_OUTPUT_BYTES)
                .unwrap_or(false)
        });
        if too_much_output {
            output_limit_reached = true;
            error = Some(format!(
                "Output limit reached ({} KB). The run was stopped.",
                MAX_OUTPUT_BYTES / 1024
            ));
            kill_child(&mut child);
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    let (stdout, stdout_truncated) = read_capped(stdout_path, MAX_OUTPUT_BYTES);
    let (stderr, stderr_truncated) = read_capped(stderr_path, MAX_OUTPUT_BYTES);
    Ok(CodingRunOutcome {
        exit_code,
        stdout,
        stderr,
        timed_out,
        cancelled,
        truncated: output_limit_reached || stdout_truncated || stderr_truncated,
        duration_ms: started.elapsed().as_millis().min(u64::MAX as u128) as u64,
        output_limit_reached,
        error,
    })
}

fn sanitize_compiler_output(text: &str, temp: &TempDir) -> String {
    let root = temp.path().to_string_lossy();
    let cleaned = text.replace(root.as_ref(), "<workdir>");
    let trimmed = cleaned.trim();
    if trimmed.chars().count() > 4_000 {
        format!("{}…", trimmed.chars().take(4_000).collect::<String>())
    } else {
        trimmed.to_string()
    }
}

fn compile_program(
    language: &str,
    toolchain: &Toolchain,
    code: &str,
    temp: &TempDir,
    cancel: Option<&Arc<AtomicBool>>,
    compile_timeout: Duration,
) -> Result<PathBuf, String> {
    let home = temp.join("home");
    fs::create_dir_all(&home).map_err(|error| format!("Could not prepare work dirs: {error}"))?;
    let stdin_path = temp.join("compile-stdin.txt");
    fs::write(&stdin_path, b"")
        .map_err(|error| format!("Could not prepare compiler input: {error}"))?;
    let stdout_path = temp.join("compile-stdout.txt");
    let stderr_path = temp.join("compile-stderr.txt");
    let binary = temp.join(if cfg!(windows) { "prog.exe" } else { "prog" });
    let mut command;
    if language == "go" {
        let go_cache = temp.join("gocache");
        let gopath = temp.join("gopath");
        fs::create_dir_all(&go_cache)
            .map_err(|error| format!("Could not prepare Go cache: {error}"))?;
        fs::create_dir_all(&gopath)
            .map_err(|error| format!("Could not prepare Go path: {error}"))?;
        fs::write(temp.join("go.mod"), "module gooshsolution\n\ngo 1.20\n")
            .map_err(|error| format!("Could not write Go module: {error}"))?;
        fs::write(temp.join("main.go"), code)
            .map_err(|error| format!("Could not write the program: {error}"))?;
        command = sanitized_command(&toolchain.program, temp.path(), &home);
        command.args(["build", "-trimpath", "-o"]);
        command.arg(&binary);
        command.arg(".");
        command.env("GOCACHE", &go_cache);
        command.env("GOPATH", &gopath);
        command.env("GOMODCACHE", gopath.join("pkg").join("mod"));
        command.env("GOENV", "off");
        command.env("GOPROXY", "off");
        command.env("GOSUMDB", "off");
        command.env("GOTOOLCHAIN", "local");
        command.env("GOFLAGS", "-mod=mod");
        command.env("CGO_ENABLED", "0");
        if let Some(root) = &toolchain.root {
            command.env("GOROOT", root);
        }
    } else if language == "rust" {
        fs::write(temp.join("main.rs"), code)
            .map_err(|error| format!("Could not write the program: {error}"))?;
        command = sanitized_command(&toolchain.program, temp.path(), &home);
        command.args(["--edition=2021", "-O", "-o"]);
        command.arg(&binary);
        command.arg("main.rs");
    } else {
        return Err("Unsupported language.".to_string());
    }
    let outcome = run_process(
        &mut command,
        &stdin_path,
        &stdout_path,
        &stderr_path,
        compile_timeout,
        cancel,
    )?;
    if outcome.cancelled {
        return Err("__cancelled__".to_string());
    }
    if outcome.timed_out {
        return Err("Compilation timed out.".to_string());
    }
    if outcome.output_limit_reached {
        return Err(format!(
            "Compilation output limit reached ({} KB).",
            MAX_OUTPUT_BYTES / 1024
        ));
    }
    let ok = outcome.exit_code == Some(0) && binary.is_file();
    if !ok {
        let mut detail = String::new();
        let stderr = sanitize_compiler_output(&outcome.stderr, temp);
        let stdout = sanitize_compiler_output(&outcome.stdout, temp);
        if !stderr.is_empty() {
            detail.push_str(&stderr);
        }
        if !stdout.is_empty() {
            if !detail.is_empty() {
                detail.push('\n');
            }
            detail.push_str(&stdout);
        }
        if detail.is_empty() {
            detail = "The compiler did not produce a program.".to_string();
        }
        if outcome.truncated {
            detail.push_str("\n… compiler output truncated");
        }
        return Err(detail);
    }
    Ok(binary)
}

fn python_executable(venv: &Path) -> PathBuf {
    if cfg!(windows) {
        venv.join("Scripts").join("python.exe")
    } else {
        venv.join("bin").join("python")
    }
}

/// Provisions a private Python virtual environment through `uv` inside the
/// sanitized temporary directory. Offline mode plus a temp cache/interpreter
/// directory keep uv away from user state and the network; if no local Python
/// is available the setup fails with a clear message instead of downloading.
fn prepare_python_env(
    uv: &Toolchain,
    code: &str,
    temp: &TempDir,
    cancel: Option<&Arc<AtomicBool>>,
    setup_timeout: Duration,
) -> Result<PathBuf, String> {
    let home = temp.join("home");
    fs::create_dir_all(&home).map_err(|error| format!("Could not prepare work dirs: {error}"))?;
    let cache = temp.join("uv-cache");
    let python_dir = temp.join("uv-python");
    fs::create_dir_all(&cache).map_err(|error| format!("Could not prepare uv cache: {error}"))?;
    fs::create_dir_all(&python_dir)
        .map_err(|error| format!("Could not prepare uv dir: {error}"))?;
    fs::write(temp.join("main.py"), code)
        .map_err(|error| format!("Could not write the program: {error}"))?;
    let stdin_path = temp.join("setup-stdin.txt");
    fs::write(&stdin_path, b"")
        .map_err(|error| format!("Could not prepare setup input: {error}"))?;
    let stdout_path = temp.join("setup-stdout.txt");
    let stderr_path = temp.join("setup-stderr.txt");
    let venv = temp.join("venv");
    let mut command = sanitized_command(&uv.program, temp.path(), &home);
    command.args(["venv", "--no-project", "--offline"]);
    command.arg(&venv);
    command.env("UV_CACHE_DIR", &cache);
    command.env("UV_PYTHON_INSTALL_DIR", &python_dir);
    command.env("UV_OFFLINE", "1");
    command.env("UV_PYTHON_DOWNLOADS", "never");
    command.env("UV_NO_CONFIG", "1");
    command.env("UV_NO_PROGRESS", "1");
    let outcome = run_process(
        &mut command,
        &stdin_path,
        &stdout_path,
        &stderr_path,
        setup_timeout,
        cancel,
    )?;
    if outcome.cancelled {
        return Err("__cancelled__".to_string());
    }
    if outcome.timed_out {
        return Err("Setting up the Python environment with uv timed out.".to_string());
    }
    if outcome.output_limit_reached {
        return Err(format!(
            "Python setup output limit reached ({} KB).",
            MAX_OUTPUT_BYTES / 1024
        ));
    }
    let python = python_executable(&venv);
    if outcome.exit_code != Some(0) || !python.is_file() {
        let mut detail = String::new();
        let stderr = sanitize_compiler_output(&outcome.stderr, temp);
        let stdout = sanitize_compiler_output(&outcome.stdout, temp);
        if !stderr.is_empty() {
            detail.push_str(&stderr);
        }
        if !stdout.is_empty() {
            if !detail.is_empty() {
                detail.push('\n');
            }
            detail.push_str(&stdout);
        }
        if detail.is_empty() {
            detail = "uv did not create a Python environment.".to_string();
        }
        return Err(format!("Could not prepare Python with uv: {detail}"));
    }
    Ok(python)
}

fn format_toolchain_args(language: &str) -> Result<(&'static str, Vec<&'static str>), String> {
    match language {
        "go" => Ok(("gofmt", Vec::new())),
        "rust" => Ok(("rustfmt", vec!["--edition", "2021"])),
        _ => Err(format!(
            "Formatting {language} is not available in the desktop app."
        )),
    }
}

fn find_format_program(name: &str, language: &str) -> Option<PathBuf> {
    // Prefer the real sysroot binary over rustup shims, which need HOME and
    // RUSTUP_HOME that the sanitized runner environment deliberately drops.
    let probed = match language {
        "go" => probe_go(),
        "rust" => probe_rust(),
        _ => None,
    };
    if let Some(probed) = probed {
        if let Some(root) = probed.root {
            let candidate = root.join("bin").join(executable_name(name));
            if candidate.is_file() {
                return Some(candidate);
            }
        }
        let sibling = probed.program.parent()?.join(executable_name(name));
        if sibling.is_file() {
            return Some(sibling);
        }
    }
    find_toolchain_binary(name)
}

/// Formats Go or Rust source with the locally installed `gofmt`/`rustfmt`.
/// Runs with no shell, a sanitized environment, a timeout, and a unique
/// temporary directory that is removed afterwards.
pub fn format_code(language: &str, code: &str) -> Result<String, String> {
    if code.len() > MAX_CODE_BYTES {
        return Err(format!(
            "The source is too long to format (limit {} KB).",
            MAX_CODE_BYTES / 1024
        ));
    }
    let (program_name, args) = format_toolchain_args(language)?;
    let program = find_format_program(program_name, language).ok_or_else(|| {
        format!(
            "{program_name} was not found on your PATH. Install the {} toolchain and try again.",
            if language == "go" { "Go" } else { "Rust" }
        )
    })?;
    let temp = TempDir::create()?;
    let home = temp.join("home");
    fs::create_dir_all(&home).map_err(|error| format!("Could not prepare work dirs: {error}"))?;
    let stdin_path = temp.join("format-input.txt");
    fs::write(&stdin_path, code.as_bytes())
        .map_err(|error| format!("Could not prepare format input: {error}"))?;
    let stdout_path = temp.join("format-stdout.txt");
    let stderr_path = temp.join("format-stderr.txt");
    let mut command = sanitized_command(&program, temp.path(), &home);
    command.args(&args);
    let outcome = run_process(
        &mut command,
        &stdin_path,
        &stdout_path,
        &stderr_path,
        RUN_TIMEOUT,
        None,
    )?;
    if outcome.timed_out {
        return Err("Formatting timed out.".to_string());
    }
    if outcome.output_limit_reached {
        return Err("The formatted code exceeded the output limit.".to_string());
    }
    if outcome.exit_code != Some(0) {
        let detail = sanitize_compiler_output(&outcome.stderr, &temp);
        return Err(if detail.is_empty() {
            "The formatter could not format this code.".to_string()
        } else {
            detail
        });
    }
    if outcome.stdout.trim().is_empty() && !code.trim().is_empty() {
        return Err("The formatter returned no output.".to_string());
    }
    Ok(outcome.stdout)
}

fn error_response(language: &str, message: String) -> CodingRunResponse {
    CodingRunResponse {
        language: language.to_string(),
        compile_error: None,
        results: Vec::new(),
        cancelled: false,
        error: Some(message),
    }
}

fn run_code_with_toolchains(
    request: &CodingRunRequest,
    toolchains: &ProbedToolchains,
    cancel: Option<&Arc<AtomicBool>>,
    run_timeout: Duration,
    compile_timeout: Duration,
) -> CodingRunResponse {
    if request.language != "go" && request.language != "rust" && request.language != "python" {
        return error_response(
            &request.language,
            "Only Go, Rust, and uv-backed Python run through the native desktop runner."
                .to_string(),
        );
    }
    if request.code.len() > MAX_CODE_BYTES {
        return error_response(
            &request.language,
            format!(
                "The program is too long (limit {} KB).",
                MAX_CODE_BYTES / 1024
            ),
        );
    }
    if request.tests.len() > MAX_TESTS {
        return error_response(
            &request.language,
            format!("Too many tests (limit {MAX_TESTS})."),
        );
    }
    if request
        .tests
        .iter()
        .any(|test| test.input.len() > MAX_STDIN_BYTES)
    {
        return error_response(
            &request.language,
            format!(
                "Test input is too long (limit {} KB).",
                MAX_STDIN_BYTES / 1024
            ),
        );
    }
    let toolchain = match request.language.as_str() {
        "go" => toolchains.go.as_ref(),
        "rust" => toolchains.rust.as_ref(),
        "python" => toolchains.uv.as_ref(),
        _ => None,
    };
    let Some(toolchain) = toolchain else {
        let message = match request.language.as_str() {
            "go" => {
                "Go was not found on this device. Install it and reopen Settings → Study."
                    .to_string()
            }
            "rust" => {
                "Rust was not found on this device. Install it and reopen Settings → Study."
                    .to_string()
            }
            _ => "uv was not found on this device. Install uv from https://docs.astral.sh/uv/ to run Python locally; Python still runs in the built-in sandbox."
                .to_string(),
        };
        return error_response(&request.language, message);
    };
    let temp = match TempDir::create() {
        Ok(temp) => temp,
        Err(message) => return error_response(&request.language, message),
    };
    let binary = if request.language == "python" {
        match prepare_python_env(toolchain, &request.code, &temp, cancel, compile_timeout) {
            Ok(python) => python,
            Err(message) if message == "__cancelled__" => {
                return CodingRunResponse {
                    language: request.language.clone(),
                    compile_error: None,
                    results: Vec::new(),
                    cancelled: true,
                    error: None,
                };
            }
            Err(message) => {
                return CodingRunResponse {
                    language: request.language.clone(),
                    compile_error: Some(message),
                    results: Vec::new(),
                    cancelled: false,
                    error: None,
                };
            }
        }
    } else {
        match compile_program(
            &request.language,
            toolchain,
            &request.code,
            &temp,
            cancel,
            compile_timeout,
        ) {
            Ok(binary) => binary,
            Err(message) if message == "__cancelled__" => {
                return CodingRunResponse {
                    language: request.language.clone(),
                    compile_error: None,
                    results: Vec::new(),
                    cancelled: true,
                    error: None,
                };
            }
            Err(message) => {
                return CodingRunResponse {
                    language: request.language.clone(),
                    compile_error: Some(message),
                    results: Vec::new(),
                    cancelled: false,
                    error: None,
                };
            }
        }
    };
    let home = temp.join("home");
    let mut results = Vec::with_capacity(request.tests.len());
    for (index, test) in request.tests.iter().enumerate() {
        if cancel
            .map(|flag| flag.load(Ordering::SeqCst))
            .unwrap_or(false)
        {
            return CodingRunResponse {
                language: request.language.clone(),
                compile_error: None,
                results,
                cancelled: true,
                error: None,
            };
        }
        let stdin_path = temp.join(&format!("input-{index}.txt"));
        if let Err(error) = fs::write(&stdin_path, test.input.as_bytes()) {
            results.push(CodingTestResult {
                test_id: test.test_id.clone(),
                stdout: String::new(),
                stderr: String::new(),
                exit_code: None,
                timed_out: false,
                truncated: false,
                duration_ms: 0,
                error: Some(format!("Could not write test input: {error}")),
            });
            continue;
        }
        let stdout_path = temp.join(&format!("stdout-{index}.txt"));
        let stderr_path = temp.join(&format!("stderr-{index}.txt"));
        let mut command = sanitized_command(&binary, temp.path(), &home);
        if request.language == "python" {
            command.arg("main.py");
            command.env("PYTHONDONTWRITEBYTECODE", "1");
            command.env("PYTHONNOUSERSITE", "1");
            command.env("PYTHONIOENCODING", "utf-8");
        }
        let outcome = run_process(
            &mut command,
            &stdin_path,
            &stdout_path,
            &stderr_path,
            run_timeout,
            cancel,
        );
        match outcome {
            Ok(outcome) => {
                if outcome.cancelled {
                    return CodingRunResponse {
                        language: request.language.clone(),
                        compile_error: None,
                        results,
                        cancelled: true,
                        error: None,
                    };
                }
                let error = outcome.error.clone().or_else(|| {
                    if outcome.timed_out {
                        Some("Time limit exceeded. The run was stopped.".to_string())
                    } else {
                        None
                    }
                });
                results.push(CodingTestResult {
                    test_id: test.test_id.clone(),
                    stdout: outcome.stdout,
                    stderr: outcome.stderr,
                    exit_code: outcome.exit_code,
                    timed_out: outcome.timed_out,
                    truncated: outcome.truncated,
                    duration_ms: outcome.duration_ms,
                    error,
                });
            }
            Err(message) => {
                results.push(CodingTestResult {
                    test_id: test.test_id.clone(),
                    stdout: String::new(),
                    stderr: String::new(),
                    exit_code: None,
                    timed_out: false,
                    truncated: false,
                    duration_ms: 0,
                    error: Some(message),
                });
            }
        }
    }
    CodingRunResponse {
        language: request.language.clone(),
        compile_error: None,
        results,
        cancelled: false,
        error: None,
    }
}

/// Runs a fixed-language Go, Rust, or uv-backed Python request with registered cancellation.
pub fn run_code(request: &CodingRunRequest) -> CodingRunResponse {
    let registration = RunRegistration::new(&request.run_id);
    let toolchains = probe_toolchains();
    run_code_with_toolchains(
        request,
        &toolchains,
        Some(registration.flag()),
        RUN_TIMEOUT,
        COMPILE_TIMEOUT,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn go_request(code: &str, input: &str) -> CodingRunRequest {
        CodingRunRequest {
            language: "go".to_string(),
            run_id: "test-go".to_string(),
            code: code.to_string(),
            tests: vec![CodingTestRequest {
                test_id: "t1".to_string(),
                input: input.to_string(),
            }],
        }
    }

    fn rust_request(code: &str, input: &str) -> CodingRunRequest {
        CodingRunRequest {
            language: "rust".to_string(),
            run_id: "test-rust".to_string(),
            code: code.to_string(),
            tests: vec![CodingTestRequest {
                test_id: "t1".to_string(),
                input: input.to_string(),
            }],
        }
    }

    fn python_request(code: &str, input: &str) -> CodingRunRequest {
        CodingRunRequest {
            language: "python".to_string(),
            run_id: "test-python".to_string(),
            code: code.to_string(),
            tests: vec![CodingTestRequest {
                test_id: "t1".to_string(),
                input: input.to_string(),
            }],
        }
    }

    #[test]
    fn probe_reports_versions_or_hints() {
        let status = detect_toolchains();
        for (info, label) in [
            (&status.go, "go"),
            (&status.rust_lang, "rust"),
            (&status.uv, "uv"),
        ] {
            if info.available {
                let version = info.version.as_deref().unwrap_or("");
                assert!(
                    version.to_lowercase().contains(label),
                    "version was {version}"
                );
                assert!(info.hint.is_none());
            } else {
                assert!(info.version.is_none());
                assert!(info.hint.as_deref().unwrap_or("").len() > 4);
            }
        }
    }

    #[test]
    fn temp_directory_is_removed_on_drop() {
        let temp = TempDir::create().unwrap();
        let path = temp.path().to_path_buf();
        fs::write(temp.join("file.txt"), b"hello").unwrap();
        assert!(path.is_dir());
        drop(temp);
        assert!(!path.exists());
    }

    #[test]
    fn missing_toolchains_report_clear_errors() {
        let prober = ProbedToolchains::default();
        let go = run_code_with_toolchains(
            &go_request("package main\nfunc main(){}", ""),
            &prober,
            None,
            Duration::from_millis(500),
            Duration::from_millis(500),
        );
        assert!(go
            .error
            .as_deref()
            .unwrap_or("")
            .contains("Go was not found"));
        assert!(go.results.is_empty());
        let rust = run_code_with_toolchains(
            &rust_request("fn main(){}", ""),
            &prober,
            None,
            Duration::from_millis(500),
            Duration::from_millis(500),
        );
        assert!(rust
            .error
            .as_deref()
            .unwrap_or("")
            .contains("Rust was not found"));
        let python = run_code_with_toolchains(
            &python_request("print('no')", ""),
            &prober,
            None,
            Duration::from_millis(500),
            Duration::from_millis(500),
        );
        assert!(python
            .error
            .as_deref()
            .unwrap_or("")
            .contains("uv was not found"));
    }

    #[test]
    fn unsafe_language_is_rejected_without_running() {
        let prober = probe_toolchains();
        let response = run_code_with_toolchains(
            &CodingRunRequest {
                language: "ruby".to_string(),
                run_id: "bad".to_string(),
                code: "puts 'no'".to_string(),
                tests: vec![],
            },
            &prober,
            None,
            Duration::from_millis(200),
            Duration::from_millis(200),
        );
        assert!(response.error.is_some());
    }

    #[test]
    fn go_program_runs_with_stdin_and_reports_output() {
        let prober = probe_toolchains();
        if prober.go.is_none() {
            return;
        }
        let code = r#"package main
import (
  "bufio"
  "fmt"
  "os"
  "strings"
)
func main() {
  line, _ := bufio.NewReader(os.Stdin).ReadString('\n')
  fmt.Println("hello", strings.TrimSpace(line))
}
"#;
        let response = run_code_with_toolchains(
            &go_request(code, "world\n"),
            &prober,
            None,
            Duration::from_secs(3),
            Duration::from_secs(15),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert!(!result.timed_out);
        assert_eq!(result.stdout, "hello world\n");
        assert_eq!(result.exit_code, Some(0));
    }

    #[test]
    fn rust_program_runs_with_stdin_and_reports_output() {
        let prober = probe_toolchains();
        if prober.rust.is_none() {
            return;
        }
        let code = r#"use std::io::{self, Read};
fn main() {
    let mut input = String::new();
    io::stdin().read_to_string(&mut input).unwrap();
    println!("hello {}", input.trim());
}
"#;
        let response = run_code_with_toolchains(
            &rust_request(code, "world\n"),
            &prober,
            None,
            Duration::from_secs(3),
            Duration::from_secs(15),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert!(!result.timed_out);
        assert_eq!(result.stdout, "hello world\n");
    }

    #[test]
    fn compile_errors_are_separate_from_test_results() {
        let prober = probe_toolchains();
        if prober.go.is_some() {
            let response = run_code_with_toolchains(
                &go_request("package main\nfunc main() { this is not go", ""),
                &prober,
                None,
                Duration::from_secs(2),
                Duration::from_secs(10),
            );
            assert!(response.compile_error.is_some());
            assert!(response.results.is_empty());
        }
        if prober.rust.is_some() {
            let response = run_code_with_toolchains(
                &rust_request("fn main() { let x = ; }", ""),
                &prober,
                None,
                Duration::from_secs(2),
                Duration::from_secs(10),
            );
            assert!(response.compile_error.is_some());
            assert!(response.results.is_empty());
        }
    }

    #[test]
    fn infinite_loop_times_out_and_is_killed() {
        let prober = probe_toolchains();
        if prober.go.is_some() {
            let response = run_code_with_toolchains(
                &go_request("package main\nfunc main() { for {} }", ""),
                &prober,
                None,
                Duration::from_millis(180),
                Duration::from_secs(10),
            );
            assert_eq!(response.results.len(), 1);
            assert!(response.results[0].timed_out);
            assert!(response.results[0].duration_ms >= 150);
        }
        if prober.rust.is_some() {
            let response = run_code_with_toolchains(
                &rust_request("fn main() { loop {} }", ""),
                &prober,
                None,
                Duration::from_millis(180),
                Duration::from_secs(10),
            );
            assert_eq!(response.results.len(), 1);
            assert!(response.results[0].timed_out);
        }
    }

    #[test]
    fn output_is_capped_for_runaway_printing() {
        let prober = probe_toolchains();
        if prober.go.is_none() {
            return;
        }
        let code = r#"package main
import "fmt"
func main() {
  for i := 0; i < 20000; i++ { fmt.Println("0123456789012345678901234567890123456789") }
}
"#;
        let response = run_code_with_toolchains(
            &go_request(code, ""),
            &prober,
            None,
            Duration::from_secs(3),
            Duration::from_secs(15),
        );
        assert!(response.compile_error.is_none());
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert!(result.truncated);
        assert!(result.stdout.len() as u64 <= MAX_OUTPUT_BYTES);
    }

    #[test]
    fn cancellation_stops_an_infinite_program() {
        let prober = probe_toolchains();
        if prober.go.is_none() {
            return;
        }
        let flag = Arc::new(AtomicBool::new(false));
        let thread_flag = Arc::clone(&flag);
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(120));
            thread_flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let response = run_code_with_toolchains(
            &go_request("package main\nfunc main() { for {} }", ""),
            &prober,
            Some(&flag),
            Duration::from_secs(5),
            Duration::from_secs(10),
        );
        let _ = handle.join();
        assert!(response.cancelled);
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn registered_cancel_reaches_an_active_run_id() {
        let registration = RunRegistration::new("cancel-me");
        cancel_run("cancel-me");
        assert!(registration.flag().load(Ordering::SeqCst));
        drop(registration);
        cancel_run("cancel-me");
    }

    #[test]
    fn python_program_runs_with_stdin_via_uv() {
        let prober = probe_toolchains();
        if prober.uv.is_none() {
            return;
        }
        let code =
            "import sys\nline = sys.stdin.readline().strip()\nprint('hello', line.upper())\n";
        let response = run_code_with_toolchains(
            &python_request(code, "world\n"),
            &prober,
            None,
            Duration::from_secs(3),
            Duration::from_secs(20),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert!(!result.timed_out);
        assert_eq!(result.stdout, "hello WORLD\n");
        assert_eq!(result.exit_code, Some(0));
    }

    #[test]
    fn python_errors_are_reported_per_test() {
        let prober = probe_toolchains();
        if prober.uv.is_none() {
            return;
        }
        let response = run_code_with_toolchains(
            &python_request("def broken(:\n", ""),
            &prober,
            None,
            Duration::from_secs(3),
            Duration::from_secs(20),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert_eq!(result.exit_code, Some(1));
        assert!(result.stderr.contains("SyntaxError"));
    }

    #[test]
    fn python_infinite_loop_times_out_and_is_killed() {
        let prober = probe_toolchains();
        if prober.uv.is_none() {
            return;
        }
        let response = run_code_with_toolchains(
            &python_request("while True:\n    pass\n", ""),
            &prober,
            None,
            Duration::from_millis(400),
            Duration::from_secs(20),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        assert!(response.results[0].timed_out);
    }

    #[test]
    fn python_cancellation_stops_an_infinite_program() {
        let prober = probe_toolchains();
        if prober.uv.is_none() {
            return;
        }
        let flag = Arc::new(AtomicBool::new(false));
        let thread_flag = Arc::clone(&flag);
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(150));
            thread_flag.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let response = run_code_with_toolchains(
            &python_request("while True:\n    pass\n", ""),
            &prober,
            Some(&flag),
            Duration::from_secs(5),
            Duration::from_secs(20),
        );
        let _ = handle.join();
        assert!(response.cancelled);
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn python_output_is_capped() {
        let prober = probe_toolchains();
        if prober.uv.is_none() {
            return;
        }
        let code =
            "for _ in range(20000):\n    print('0123456789012345678901234567890123456789')\n";
        let response = run_code_with_toolchains(
            &python_request(code, ""),
            &prober,
            None,
            Duration::from_secs(5),
            Duration::from_secs(20),
        );
        assert!(
            response.compile_error.is_none(),
            "{:?}",
            response.compile_error
        );
        assert_eq!(response.results.len(), 1);
        let result = &response.results[0];
        assert!(result.truncated);
        assert!(result.stdout.len() as u64 <= MAX_OUTPUT_BYTES);
    }

    #[test]
    fn native_format_formats_go_and_rust_when_installed() {
        let prober = probe_toolchains();
        if prober.go.is_some() && find_toolchain_binary("gofmt").is_some() {
            let formatted = format_code("go", "package main\nfunc main(){println(1)}\n")
                .expect("gofmt should format valid Go");
            assert!(formatted.contains("func main() {"));
        }
        if prober.rust.is_some() && find_toolchain_binary("rustfmt").is_some() {
            let formatted = format_code("rust", "fn main(){println!(\"x\");}\n")
                .expect("rustfmt should format valid Rust");
            assert!(formatted.contains("fn main() {"));
        }
        assert!(format_code("python", "x=1").is_err());
    }

    #[test]
    fn native_format_reports_invalid_code() {
        if find_toolchain_binary("gofmt").is_some() {
            let error = format_code("go", "package main\nfunc {").unwrap_err();
            assert!(!error.is_empty());
        }
    }
}
