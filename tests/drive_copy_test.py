"""drive_copy.py: updates in place, deletes nothing, never invents the shared folder."""
import contextlib
import io
import os
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)
import drive_copy as d  # noqa: E402


def put(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w") as fh:
        fh.write(text)


def read(path):
    with open(path) as fh:
        return fh.read()


def run(*args):
    err = io.StringIO()
    with contextlib.redirect_stdout(io.StringIO()) as out, contextlib.redirect_stderr(err):
        code = d.main(list(args))
    return code, out.getvalue() + err.getvalue()


with tempfile.TemporaryDirectory() as t:
    exp = os.path.join(t, "2026-12-29")
    for w in d.WORKBOOKS:
        put(os.path.join(exp, w), "new " + w)
    put(os.path.join(exp, "Photos/1 A/barrel.jpg"), "one")
    put(os.path.join(exp, "Photos/2 B/lock.jpg"), "two")

    drive = os.path.join(t, "Library/CloudStorage/GoogleDrive-someone@example.com/My Drive")
    os.makedirs(drive)
    try:
        d.shared_folder(t)
        raise SystemExit("a missing shared folder was accepted")
    except d.NotFound:
        pass
    assert os.listdir(drive) == [], "the shared folder must never be created"

    into = os.path.join(drive, d.FOLDER)
    put(os.path.join(into, "How to use it.pdf"), "manual")
    put(os.path.join(into, "2026-12-17", d.WORKBOOKS[0]), "old copy")
    put(os.path.join(into, d.WORKBOOKS[0]), "a much longer workbook from last week")
    put(os.path.join(into, "Photos/1 A/barrel.jpg"), "one")
    assert d.shared_folder(t) == into
    inode = os.stat(os.path.join(into, d.WORKBOOKS[0])).st_ino

    assert d.update(exp, into) == (3, 1, 1)
    assert d.update(exp, into) == (3, 0, 2), "a second run adds no photo"
    for w in d.WORKBOOKS:
        assert read(os.path.join(into, w)) == "new " + w
    assert os.stat(os.path.join(into, d.WORKBOOKS[0])).st_ino == inode, "the same file is kept, not a new one"
    assert read(os.path.join(into, "How to use it.pdf")) == "manual"
    assert read(os.path.join(into, "2026-12-17", d.WORKBOOKS[0])) == "old copy"

    code, said = run(exp, "--into", into)
    assert code == 0 and "example.com" not in said
    assert run(exp, "--into", os.path.join(t, "nowhere"))[0] == 3

    # Workbooks kept in a folder inside (Sarge's "2026-12-17 Data") are updated there, not doubled.
    nested = os.path.join(t, "nested")
    for w in d.WORKBOOKS:
        put(os.path.join(nested, "2026-12-17 Data", w), "old")
    assert d.update(exp, nested) == (3, 2, 0)
    assert sorted(os.listdir(nested)) == ["2026-12-17 Data", "Photos"]
    assert read(os.path.join(nested, "2026-12-17 Data", d.WORKBOOKS[2])) == "new " + d.WORKBOOKS[2]
    put(os.path.join(nested, "another", d.WORKBOOKS[2]), "copy")
    code, said = run(exp, "--into", nested)
    assert code == 1 and "2 folders" in said, "two copies: say so, guess nothing"

    # A broken export leaves last week's copies alone.
    put(os.path.join(exp, d.WORKBOOKS[1]), "")
    put(os.path.join(exp, d.WORKBOOKS[0]), "newer")
    assert run(exp, "--into", into)[0] == 1
    assert read(os.path.join(into, d.WORKBOOKS[0])) == "new " + d.WORKBOOKS[0]
print("drive copy: ok")
