"""A PR review on GitHub, as a draft on its task's card: a session writes it (a ```draft block with `via: GitHub`),
the user edits it and says on the board how it goes out. messages.py keeps drafts and runs the countdown."""
import json
import os
import re
import shutil
import subprocess

from .cards import append_log, parse_card, set_fields
from .comments import Unsure
from .core import OPEN_STATUSES
from .feeds import FeedError

VERDICTS = {"request_changes": "REQUEST_CHANGES", "changes_requested": "REQUEST_CHANGES", "comment": "COMMENT", "approve": "APPROVE"}
REVIEW_PR_RE = re.compile(r"https://github\.com/([\w.-]+/[\w.-]+)/pull/(\d+)(?![\w-])", re.I)
REVIEW_MAX_CHARS = 60000        # GitHub takes 65536
SHA_RE = re.compile(r"[0-9a-f]{7,40}")
# Told to every session on a card a review request made, whenever it is bound: its prompt is long gone when
# the author's next commits come.
REVIEW_RULES = """
For GitHub, on this task: when the review is done, put the outcome and each comment (must fix, suggestion or minor, with file and line) in `state:`, write `status: waiting-on-me`, and the review itself, in English, in your reply:

```draft
to: <the PR's URL>
via: GitHub
verdict: request changes | comment | approve
commit: <the commit you reviewed>

<the text of the review>
```
(````draft … ```` when the review has a code block of its own; a new draft only if the review itself changes.) The user edits it on the card and clicks how it goes out: don't ask whether to post it, no @me todo either, and post nothing on GitHub yourself, not with gh either. `request changes` when something must be fixed, `approve` only when nothing is left to do."""


def reviews_here():
    """Whether the board on this machine can post one: the Windows app has no drafts."""
    return os.name != "nt"


def verdict_of(text):
    return VERDICTS.get(re.sub(r"[\s_-]+", "_", str(text or "").strip().strip("`").lower()))


def review_target(text):
    """What a draft's `to:` names: {type, repo, number, key, url}, or None when that is no PR on github.com."""
    m = REVIEW_PR_RE.search(str(text or ""))
    return m and {"type": "github", "repo": m[1], "number": int(m[2]), "key": f"{m[1]}#{m[2]}", "url": f"https://github.com/{m[1]}/pull/{m[2]}"}


def _gh(args, data=None, partial=False):
    """`gh <args>` → its JSON; `partial`: a GraphQL answer too that has only some of what was asked for. Raises FeedError, or Unsure when a POST (`data`) may have worked."""
    if not shutil.which("gh"):
        raise FeedError("gh is not installed (https://cli.github.com)")
    try:
        r = subprocess.run(["gh"] + args, input=None if data is None else json.dumps(data), capture_output=True, text=True, encoding="utf-8", timeout=45)
    except subprocess.TimeoutExpired:
        raise (FeedError if data is None else Unsure)("no answer in 45 s")
    except OSError as e:
        raise FeedError(str(e))
    try:
        d = json.loads(r.stdout or "null")
    except ValueError:
        d = None
    if isinstance(d, dict) and (r.returncode == 0 or partial and isinstance(d.get("data"), dict) and any(d["data"].values())):
        return d
    said = (r.stderr.strip().splitlines() or ["failed"])[0].removeprefix("gh: ")
    # {"message": "Unprocessable Entity", "errors": ["Can not approve your own pull request"]}
    errs = (d.get("errors") or []) if isinstance(d, dict) else []
    more = [e.get("message") if isinstance(e, dict) else str(e) for e in (errs if isinstance(errs, list) else [errs])]
    said = "; ".join([said] + [m for m in more if m and m not in said])
    http = re.search(r"\(HTTP (\d+)\)", said)
    if http and int(http[1]) < 500:
        raise FeedError(said, code=int(http[1]))
    if data is None or not http and re.search(r"error connecting to|no such host|auth login", r.stderr):
        raise FeedError(said)
    raise Unsure(said)


def review_post(to, body, verdict, commit=None):
    """Posts the review, on the commit that was looked at. Returns a link to it. Raises FeedError or Unsure."""
    v = _gh(["pr", "view", to["url"], "--json", "state,headRefOid,commits"])
    if v.get("state") != "OPEN" and verdict != "COMMENT":
        raise FeedError(f"the PR is {str(v.get('state')).lower()} already", code=409)
    oids = [c.get("oid") or "" for c in v.get("commits") or []] + [v.get("headRefOid") or ""]
    # Of a commit that is gone (a force push) GitHub takes none: then the review is on the newest. Not an
    # approval: that would be of code nobody looked at.
    on = next((x for x in oids if commit and x.startswith(commit)), None)
    if commit and not on and verdict == "APPROVE":
        raise FeedError(f"commit {commit[:9]}, which was looked at, is no longer in the PR: have it looked at again before you approve", code=409)
    d = _gh(["api", "--method", "POST", f"repos/{to['repo']}/pulls/{to['number']}/reviews", "--input", "-"],
            dict({"event": verdict, "body": body}, **({"commit_id": on} if on else {})))
    return d.get("html_url") or to["url"]


# ---- on the card
def _zh(card):
    from .projects import intake_lang
    return intake_lang(card) == "zh"


def review_drafted(card):
    """A draft came in: the card waits on the user, closed or not."""
    if parse_card(card).get("status") != "waiting-on-me":
        set_fields(card, {"status": "waiting-on-me"})


def review_ended(d):
    """The user has posted the review, or won't: the card says so, and no longer waits on them for it."""
    from .asks import on_user, settle_status
    from .intake import card_by_id
    card = d.get("task") and card_by_id(d["task"])
    if not card:
        return
    zh, key = _zh(card), d["to"]["key"]
    if d["state"] == "sent":
        said = {"REQUEST_CHANGES": "Request changes", "COMMENT": "评论" if zh else "comment", "APPROVE": "批准" if zh else "approval"}[d["verdict"]]
        append_log(card, (f"已发到 GitHub（{key}）：{said} {d['link']}" if zh else f"posted on GitHub ({key}): {said} {d['link']}"))
        meta = parse_card(card)
        if meta.get("status") in OPEN_STATUSES and not on_user(meta):
            # It is the author's move; HQ waits for it (waits.py) since the PR is on the card.
            then = (("已批准，等合并" if zh else "Approved: waits to be merged") if d["verdict"] == "APPROVE" else
                    ("等作者处理 review 意见" if zh else "The author's move: they have the review"))
            set_fields(card, {"status": "blocked", "next": then})
    else:
        append_log(card, f"review 草稿没有发（{key}）" if zh else f"the review draft was not posted ({key})")
        settle_status(card, "board")
