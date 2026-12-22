"""A strict reader for the YAML subset used in infra/monitoring (standard library only).

No YAML library is assumed to be installed, so the monitoring files keep to a
small, unambiguous subset that this module reads exactly:

  * block mappings ("key: value", "key:" followed by a nested block) and
    block sequences ("- item"), indented with spaces only;
  * scalars: plain, 'single-quoted', "double-quoted", true, false, null and
    numbers; literal block scalars ("|", "|-") for long text and expressions;
  * flow sequences of scalars ("[a, b, 'c']") and the empty "[]" and "{}";
  * comments on their own line or after a space.

Anything else (anchors, aliases, tags, flow mappings, folded scalars, several
documents, tabs, duplicate keys, the YAML 1.1 words yes/no/on/off, a plain
scalar holding ": " or " #") is refused with the line number, so a file
that reads here reads the same in any YAML parser.
"""
import re


class YamlError(ValueError):
    pass


_NUM_INT = re.compile(r"^[-+]?[0-9]+$")
_NUM_FLOAT = re.compile(r"^[-+]?([0-9]+\.[0-9]*|\.[0-9]+|[0-9]+)([eE][-+]?[0-9]+)?$")
_AMBIGUOUS = {"yes", "no", "on", "off", "y", "n", "Yes", "No", "On", "Off", "YES", "NO", "ON", "OFF", "True", "False", "TRUE", "FALSE", "Null", "NULL"}


def _strip_comment(line):
    """The line without a trailing comment; quotes are respected."""
    out, q, i = [], None, 0
    while i < len(line):
        c = line[i]
        if q:
            out.append(c)
            if q == '"' and c == "\\" and i + 1 < len(line):
                out.append(line[i + 1])
                i += 2
                continue
            if c == q:
                if q == "'" and i + 1 < len(line) and line[i + 1] == "'":
                    out.append("'")
                    i += 2
                    continue
                q = None
        else:
            if c == "#" and (i == 0 or line[i - 1] in " \t"):
                break
            if c in "'\"" and (i == 0 or line[i - 1] in " [,:-"):
                q = c
            out.append(c)
        i += 1
    return "".join(out).rstrip()


def _scalar(text, lineno):
    t = text.strip()
    if t == "":
        return None
    if t[0] in "&*!%@`|>{" and t != "{}":
        raise YamlError(f"line {lineno}: unsupported YAML construct: {t[:20]!r}")
    if t == "{}":
        return {}
    if t[0] == "[":
        if not t.endswith("]"):
            raise YamlError(f"line {lineno}: unterminated flow sequence")
        inner = t[1:-1].strip()
        if not inner:
            return []
        items, cur, q = [], [], None
        for c in inner:
            if q:
                cur.append(c)
                if c == q:
                    q = None
            elif c in "'\"":
                q = c
                cur.append(c)
            elif c in "[]{}":
                raise YamlError(f"line {lineno}: nested flow collections are not supported")
            elif c == ",":
                items.append("".join(cur))
                cur = []
            else:
                cur.append(c)
        items.append("".join(cur))
        return [_scalar(x, lineno) for x in items]
    if t[0] == '"':
        if len(t) < 2 or not t.endswith('"'):
            raise YamlError(f"line {lineno}: unterminated double-quoted string")
        body = t[1:-1]
        out, i = [], 0
        while i < len(body):
            c = body[i]
            if c == "\\":
                if i + 1 >= len(body):
                    raise YamlError(f"line {lineno}: bad escape")
                n = body[i + 1]
                out.append({"n": "\n", "t": "\t", '"': '"', "\\": "\\", "/": "/"}.get(n) or _bad_escape(n, lineno))
                i += 2
                continue
            if c == '"':
                raise YamlError(f"line {lineno}: unescaped double quote inside a string")
            out.append(c)
            i += 1
        return "".join(out)
    if t[0] == "'":
        if len(t) < 2 or not t.endswith("'"):
            raise YamlError(f"line {lineno}: unterminated single-quoted string")
        body = t[1:-1]
        if re.search(r"(?<!')'(?!')", body.replace("''", "")):
            raise YamlError(f"line {lineno}: unescaped single quote inside a string")
        return body.replace("''", "'")
    if t in ("true", "false"):
        return t == "true"
    if t in ("null", "~"):
        return None
    if t in _AMBIGUOUS:
        raise YamlError(f"line {lineno}: {t!r} is read differently by YAML 1.1 and 1.2 parsers; quote it")
    if ": " in t or t.endswith(":") or " #" in t:
        raise YamlError(f"line {lineno}: a plain scalar may not contain ': ' or ' #'; quote it: {t[:40]!r}")
    if _NUM_INT.match(t):
        return int(t)
    if _NUM_FLOAT.match(t) and any(ch.isdigit() for ch in t):
        return float(t)
    return t


def _bad_escape(n, lineno):
    raise YamlError(f"line {lineno}: unsupported escape \\{n}")


class _Lines:
    def __init__(self, text):
        self.raw = text.split("\n")
        self.items = []   # (lineno, indent, content) for meaningful lines
        for n, line in enumerate(self.raw, 1):
            if "\t" in line[: len(line) - len(line.lstrip())]:
                raise YamlError(f"line {n}: tabs are not allowed for indentation")
            if line.strip() in ("---", "..."):
                if n == 1 and line.strip() == "---":
                    continue
                raise YamlError(f"line {n}: only one YAML document per file")
            content = _strip_comment(line)
            if content.strip() == "":
                continue
            self.items.append((n, len(content) - len(content.lstrip(" ")), content.strip()))


def loads(text):
    lines = _Lines(text)
    if not lines.items:
        return None
    pos, value = _block(lines, 0, lines.items[0][1])
    if pos != len(lines.items):
        n = lines.items[pos][0]
        raise YamlError(f"line {n}: unexpected indentation")
    return value


def _key_value(content, lineno):
    """Split 'key: value' / 'key:'; None if the content is not a mapping entry."""
    m = re.match(r'^("(?:[^"\\]|\\.)*"|\'(?:[^\']|\'\')*\'|[^\s"\'#\-\[\]{},&*!|>%@`][^:#]*?|-[^\s:][^:#]*?)\s*:(\s+(.*))?$', content)
    if not m:
        return None
    key = _scalar(m.group(1), lineno) if m.group(1)[0] in "'\"" else m.group(1).strip()
    if not isinstance(key, str) or not key:
        raise YamlError(f"line {lineno}: mapping keys must be strings")
    return key, (m.group(3) if m.group(2) else "")


def _block(lines, pos, indent):
    n, ind, content = lines.items[pos]
    if ind != indent:
        raise YamlError(f"line {n}: bad indentation")
    if content == "-" or content.startswith("- "):
        return _sequence(lines, pos, indent)
    if _key_value(content, n) is not None:
        return _mapping(lines, pos, indent)
    if pos + 1 < len(lines.items) and lines.items[pos + 1][1] >= indent:
        raise YamlError(f"line {n}: a scalar cannot be followed by more content at this level")
    return pos + 1, _scalar(content, n)


def _value_after(lines, pos, indent, rest, lineno, allow_same_indent_seq):
    """The value of a key or item whose inline part is rest; pos is the next line."""
    r = rest.strip()
    if r in ("|", "|-"):
        return _literal(lines, pos, indent, keep_final=(r == "|"), lineno=lineno)
    if r.startswith(">") or (r.startswith("|") and r not in ("|", "|-")):
        raise YamlError(f"line {lineno}: only the literal block scalars | and |- are supported")
    if r != "":
        return pos, _scalar(r, lineno)
    if pos < len(lines.items):
        n2, ind2, c2 = lines.items[pos]
        if ind2 > indent:
            return _block(lines, pos, ind2)
        if allow_same_indent_seq and ind2 == indent and (c2 == "-" or c2.startswith("- ")):
            return _sequence(lines, pos, indent)
    return pos, None


def _literal(lines, pos, indent, keep_final, lineno):
    # Block scalars are read from the raw lines (comments and blank lines kept).
    start_line = lines.items[pos - 1][0]           # line holding the indicator
    raw = lines.raw
    body, i = [], start_line                        # raw index of the next line
    block_indent = None
    while i < len(raw):
        line = raw[i]
        if line.strip() == "":
            body.append("")
            i += 1
            continue
        ind = len(line) - len(line.lstrip(" "))
        if ind <= indent:
            break
        if block_indent is None:
            block_indent = ind
        if ind < block_indent:
            raise YamlError(f"line {i + 1}: block scalar line indented less than its first line")
        body.append(line[block_indent:])
        i += 1
    while body and body[-1] == "":
        body.pop()
    if not body:
        raise YamlError(f"line {lineno}: empty block scalar")
    text = "\n".join(body) + ("\n" if keep_final else "")
    # Skip the meaningful lines that belonged to the block.
    while pos < len(lines.items) and lines.items[pos][0] <= i:
        pos += 1
    return pos, text


def _mapping(lines, pos, indent):
    out = {}
    while pos < len(lines.items):
        n, ind, content = lines.items[pos]
        if ind < indent:
            break
        if ind > indent:
            raise YamlError(f"line {n}: unexpected indentation")
        if content == "-" or content.startswith("- "):
            break
        kv = _key_value(content, n)
        if kv is None:
            raise YamlError(f"line {n}: expected 'key: value'")
        key, rest = kv
        if key in out:
            raise YamlError(f"line {n}: duplicate key {key!r}")
        pos, out[key] = _value_after(lines, pos + 1, indent, rest, n, allow_same_indent_seq=True)
    return pos, out


def _sequence(lines, pos, indent):
    out = []
    while pos < len(lines.items):
        n, ind, content = lines.items[pos]
        if ind < indent:
            break
        if ind > indent:
            raise YamlError(f"line {n}: unexpected indentation")
        if not (content == "-" or content.startswith("- ")):
            break
        rest = content[1:].lstrip(" ")
        item_indent = ind + (len(content) - len(rest))
        if rest == "":
            pos, item = _value_after(lines, pos + 1, indent, "", n, allow_same_indent_seq=False)
            out.append(item)
            continue
        kv = _key_value(rest, n) if not rest.startswith(("'", '"', "[")) or re.match(r'^("[^"]*"|\'[^\']*\')\s*:', rest) else None
        if kv is not None:
            # A mapping that starts on the item's line and continues at item_indent.
            item = {}
            key, val = kv
            pos, item[key] = _value_after(lines, pos + 1, item_indent, val, n, allow_same_indent_seq=True)
            if pos < len(lines.items) and lines.items[pos][1] == item_indent and not lines.items[pos][2].startswith("- "):
                pos, more = _mapping(lines, pos, item_indent)
                for k, v in more.items():
                    if k in item:
                        raise YamlError(f"line {n}: duplicate key {k!r}")
                    item[k] = v
            out.append(item)
            continue
        if rest.startswith("- "):
            raise YamlError(f"line {n}: nested sequences on one line are not supported")
        out.append(_scalar(rest, n))
        pos += 1
    return pos, out
