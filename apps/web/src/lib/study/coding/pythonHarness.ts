import { base64EncodeUtf8 } from './encoding';

/**
 * Python executed once when Pyodide starts. It disables the common Pyodide
 * network bridges and prepares a persistent namespace for notebook cells.
 */
export const PYTHON_SANDBOX_INIT = `
import io, sys, json, traceback, base64

def _goosh_network_blocked(*args, **kwargs):
    raise RuntimeError("Network access is disabled in this practice sandbox.")

try:
    import pyodide.http as _goosh_http
    _goosh_http.pyfetch = _goosh_network_blocked
    _goosh_http.open_url = _goosh_network_blocked
except Exception:
    pass

try:
    import js as _goosh_js
    _goosh_js.fetch = _goosh_network_blocked
except Exception:
    pass

class _GooshLimitedWriter(io.StringIO):
    def __init__(self, limit=8000):
        super().__init__()
        self._goosh_limit = limit
        self.truncated = False
    def write(self, text):
        text = str(text)
        current = self.tell()
        if current >= self._goosh_limit:
            self.truncated = True
            return len(text)
        remaining = self._goosh_limit - current
        if len(text) > remaining:
            self.truncated = True
            text = text[:remaining]
        return super().write(text)

__goosh_ns = {"__name__": "__main__"}
`;

function pythonResultPrelude(code: string, stdin: string): string {
  return `_goosh_code = base64.b64decode("${base64EncodeUtf8(code)}").decode("utf-8")
_goosh_input = base64.b64decode("${base64EncodeUtf8(stdin)}").decode("utf-8")
_goosh_out = _GooshLimitedWriter()
_goosh_err = _GooshLimitedWriter()
_goosh_old_stdin, _goosh_old_stdout, _goosh_old_stderr = sys.stdin, sys.stdout, sys.stderr
sys.stdin, sys.stdout, sys.stderr = io.StringIO(_goosh_input), _goosh_out, _goosh_err
_goosh_error = None
`;
}

const PYTHON_RESULT_EPILOGUE = `
sys.stdin, sys.stdout, sys.stderr = _goosh_old_stdin, _goosh_old_stdout, _goosh_old_stderr
__goosh_result = json.dumps({
    "stdout": _goosh_out.getvalue(),
    "stderr": _goosh_err.getvalue(),
    "error": _goosh_error,
    "truncated": bool(_goosh_out.truncated or _goosh_err.truncated),
})
__goosh_result
`;

/** Fresh namespace per test: user state never leaks between tests. */
export function buildPythonTestProgram(code: string, stdin: string): string {
  return `${pythonResultPrelude(code, stdin)}
try:
    exec(compile(_goosh_code, "<solution>", "exec"), {"__name__": "__main__"})
except BaseException:
    _goosh_error = traceback.format_exc(limit=4)
finally:
    sys.stdin, sys.stdout, sys.stderr = _goosh_old_stdin, _goosh_old_stdout, _goosh_old_stderr
${PYTHON_RESULT_EPILOGUE}`;
}

/** Notebook cell: reuses the persistent namespace across cells. */
export function buildPythonSessionProgram(code: string, stdin = ''): string {
  return `${pythonResultPrelude(code, stdin)}
try:
    exec(compile(_goosh_code, "<cell>", "exec"), __goosh_ns)
except BaseException:
    _goosh_error = traceback.format_exc(limit=4)
finally:
    sys.stdin, sys.stdout, sys.stderr = _goosh_old_stdin, _goosh_old_stdout, _goosh_old_stderr
${PYTHON_RESULT_EPILOGUE}`;
}

export interface PythonProgramOutput {
  stdout: string;
  stderr: string;
  error?: string;
  truncated?: boolean;
}

export function parsePythonProgramOutput(raw: unknown): PythonProgramOutput | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return null;
    const stdout = typeof parsed.stdout === 'string' ? parsed.stdout : '';
    const stderr = typeof parsed.stderr === 'string' ? parsed.stderr : '';
    const error =
      typeof parsed.error === 'string' && parsed.error.trim()
        ? parsed.error.trim()
        : undefined;
    return {
      stdout,
      stderr,
      ...(error ? { error } : {}),
      ...(parsed.truncated === true ? { truncated: true } : {}),
    };
  } catch {
    return null;
  }
}
