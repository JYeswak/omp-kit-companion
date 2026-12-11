"""Frontmatter and section extraction, shared by the corpus builder and the query path."""

def frontmatter(text: str) -> tuple[dict, int]:
    """Return (frontmatter dict, char offset after the block).

    Handles folded (>) and literal (|) values, and strips YAML quoting from scalars: 12 live
    skills write `name: "focused-fix"`, and 291 use a folded description. Keeping either as text
    made sections.py drop the skill by name and fed the abstention vocabulary a bare `>`.
    """
    if not text.startswith("---\n"):
        return {}, 0
    end = text.find("\n---", 4)
    if end < 0:
        return {}, 0
    meta: dict[str, str] = {}
    key = None
    for line in text[4:end].splitlines():
        if line.startswith((" ", "\t")):
            if key:
                meta[key] = (meta.get(key, "") + " " + line.strip()).strip()
            continue
        if ":" not in line or line.startswith("#"):
            continue
        k, _, v = line.partition(":")
        key = k.strip()
        v = v.strip()
        meta[key] = "" if v in (">", "|", ">-", "|-", ">+", "|+") else v
    for k, v in list(meta.items()):
        if len(v) >= 2 and v[0] == v[-1] and v[0] in "\"'":
            meta[k] = v[1:-1]
    after = text.find("\n", end + 4)
    return meta, (after + 1 if after >= 0 else len(text))
