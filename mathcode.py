"""Run the short Python programs the assistant writes to do maths exactly.

Small models get multi-step arithmetic wrong, so the assistant writes a few lines of Python
and this runs them. The code is checked first (only maths-style modules, no files, network,
system access, or dunder tricks), then run in a separate, isolated Python process with a
time limit (plus CPU and file-size limits where the OS supports them). Works on macOS,
Windows and Linux.
"""
from __future__ import annotations

import ast
import os
import subprocess
import sys
import tempfile

TIMEOUT = 5            # seconds
MAX_OUTPUT = 2000      # characters of printed output kept
MAX_CODE = 4000        # characters of code accepted

MODULES = {"math", "cmath", "statistics", "fractions", "decimal", "random", "itertools",
           "functools", "operator", "collections", "datetime", "calendar", "re", "string"}
BLOCKED_NAMES = {"open", "exec", "eval", "compile", "__import__", "input", "globals", "locals",
                 "vars", "getattr", "setattr", "delattr", "breakpoint", "exit", "quit", "help",
                 "memoryview", "classmethod", "staticmethod", "super", "type", "object",
                 "__builtins__", "__loader__", "__spec__"}
# Attributes that lead from a generator, coroutine, traceback or function to stack frames,
# and from there to the runner's own globals.
BLOCKED_PREFIXES = ("_", "gi_", "cr_", "ag_", "f_", "tb_", "co_")


def check(code: str) -> str:
    """Why this code isn't allowed to run ('' = it's fine)."""
    if len(code) > MAX_CODE:
        return "the code is too long"
    try:
        tree = ast.parse(code)
    except SyntaxError as e:
        return f"syntax error: {e.msg} (line {e.lineno})"
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            bad = [a.name for a in node.names if a.name.split(".")[0] not in MODULES]
            if bad:
                return f"importing {', '.join(bad)} isn't allowed (only maths modules)"
        elif isinstance(node, ast.ImportFrom):
            if (node.module or "").split(".")[0] not in MODULES or node.level:
                return f"importing from {node.module} isn't allowed (only maths modules)"
        elif isinstance(node, ast.Name) and node.id in BLOCKED_NAMES:
            return f"{node.id} isn't allowed"
        elif isinstance(node, ast.Attribute) and node.attr.startswith(BLOCKED_PREFIXES):
            return f"the attribute .{node.attr} isn't allowed"
        elif isinstance(node, (ast.Global, ast.Nonlocal, ast.AsyncFunctionDef, ast.Await)):
            return "that statement isn't allowed"
    return ""


# Runs inside the child process: limits first, then the code with a trimmed set of builtins.
# If the code prints nothing and ends in an expression, its value is printed (like a REPL).
RUNNER = r'''
import ast, builtins, sys
try:
    import resource
    resource.setrlimit(resource.RLIMIT_CPU, (4, 4))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
except Exception:
    pass
code = sys.stdin.read()
allowed = %r
import types
def public(module):
    # A copy of the module's public names, minus other modules (calendar.sys would reach os).
    return types.SimpleNamespace(**{k: v for k, v in vars(module).items()
                                    if not k.startswith("_") and not isinstance(v, types.ModuleType)})
modules = {name: public(__import__(name)) for name in allowed}
def guarded_import(name, globals=None, locals=None, fromlist=(), level=0):
    if name not in modules or level:
        raise ImportError(name + " isn't allowed")
    return modules[name]
safe = {k: getattr(builtins, k) for k in (
    "abs all any bin bool chr dict divmod enumerate filter float format frozenset hex int "
    "isinstance len list map max min next oct ord pow print range repr reversed round set "
    "slice sorted str sum tuple zip ArithmeticError ZeroDivisionError ValueError TypeError "
    "OverflowError Exception True False None").split()}
safe["__import__"] = guarded_import
env = {"__builtins__": safe, "__name__": "__main__"}
tree = ast.parse(code)
last = tree.body.pop() if tree.body and isinstance(tree.body[-1], ast.Expr) else None
exec(compile(tree, "<math>", "exec"), env)
if last is not None:
    value = eval(compile(ast.Expression(last.value), "<math>", "eval"), env)
    if value is not None:
        print(repr(value) if isinstance(value, str) else value)
''' % (sorted(MODULES),)


def run(code: str) -> tuple[bool, str]:
    """(ok, output or error). Never raises."""
    code = code.strip().strip("`")
    if code.startswith("python\n"):
        code = code[7:]
    why = check(code)
    if why:
        return False, f"Not run: {why}."
    env = {"PYTHONIOENCODING": "utf-8", "PATH": os.environ.get("PATH", "")}
    if sys.platform == "win32":
        env["SYSTEMROOT"] = os.environ.get("SYSTEMROOT", "")
    with tempfile.TemporaryDirectory() as tmp:
        try:
            p = subprocess.run([sys.executable, "-I", "-S", "-c", RUNNER], input=code,
                               capture_output=True, text=True, timeout=TIMEOUT, cwd=tmp,
                               env=env, encoding="utf-8")
        except subprocess.TimeoutExpired:
            return False, f"Stopped: it took longer than {TIMEOUT} seconds."
        except Exception as e:
            return False, f"Couldn't run it: {e}"
    out = (p.stdout or "").strip()
    if p.returncode < 0:
        return False, "Stopped: it used too much time or memory."
    if p.returncode != 0:
        err = (p.stderr or "").strip().splitlines()
        return False, (err[-1] if err else f"exited with code {p.returncode}")[:MAX_OUTPUT]
    if not out:
        return False, "It ran but printed nothing. Print the answer."
    return True, out[:MAX_OUTPUT]
