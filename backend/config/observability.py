"""Error reporting — the one thing an unattended deploy cannot do without (Wave 2).

`config.settings.base` already routes every unhandled request exception to stderr, and the prod
overlay caps and rotates that stream. That is enough to DIAGNOSE a failure once someone thinks to
look. It is not enough to LEARN about one: nobody tails `docker compose logs` from a beach, and a
500 that only five people hit on a Tuesday evening is invisible until the balances come out wrong.

So: Sentry, wired here rather than inline in the settings module, for three reasons.

  * It has to be a TRUE no-op without a DSN. This project runs on sqlite-fast locally, in Docker
    against Postgres, and (soon) on a VPS; an observability import that opens a socket, starts a
    background thread, or fails an import when a key is missing would break the first two to serve
    the third. `init_sentry` returns False and touches nothing when there is no DSN.
  * Two of the kwargs are SECURITY decisions, not preferences, and they need somewhere to be
    argued and pinned by a test. See `init_sentry`.
  * A settings module full of conditional third-party wiring is where such decisions go to be
    forgotten.

Called from `config.settings.prod` ONLY — never from base or dev. Reporting a developer's local
tracebacks to a shared project is noise at best, and dev settings deliberately carry looser cookie
and host rules whose errors say nothing about production.
"""

from __future__ import annotations


def init_sentry(env, *, service: str = "web") -> bool:
    """Initialise Sentry if ``SENTRY_DSN`` is set. Returns True iff it actually initialised.

    Args:
        env: the ``django-environ`` ``Env`` instance the settings module already built (passed in
            rather than constructed here, so this reads the same ``.env`` as everything else).
        service: tagged on every event. The web container is not the only thing that will send
            events once the GC sidecar and the Telegram bot exist, and "which process was this?"
            is the first question asked of any traceback.

    Returns:
        ``False`` when no DSN is configured — the deploy runs completely unchanged, with no
        import-time side effect and no network call.
    """
    dsn = env("SENTRY_DSN", default="").strip()
    if not dsn:
        return False

    # Imported INSIDE the guard on purpose: an unconfigured deploy should not pay the import, and
    # more importantly should not fail to boot if the package is ever absent from the image.
    import sentry_sdk
    from sentry_sdk.integrations.django import DjangoIntegration

    sentry_sdk.init(
        dsn=dsn,
        integrations=[DjangoIntegration()],
        environment=env("SENTRY_ENVIRONMENT", default="production"),
        release=env("SENTRY_RELEASE", default=None),
        # Tracing OFF by default. It is the expensive half of the free tier, and this app's
        # performance question ("is recompute-on-read still fast enough?") is answered by the
        # scalability audit's own triggers, not by APM.
        traces_sample_rate=env.float("SENTRY_TRACES_SAMPLE_RATE", default=0.0),
        # ── The two settings below are HARD-CODED. They are not preferences. ──
        #
        # No PII: in this app that means participants' email addresses and IP addresses attached to
        # every event. A shared-expense ledger for six friends has no reason to ship them anywhere.
        send_default_pii=False,
        # No request bodies, ever. MEMBER-02 deliberately carries invitation tokens in POST BODIES
        # rather than URLs, precisely so a token can never land in an access log — and Sentry's
        # default body capture would post those same tokens to a third party on any 500 during an
        # accept. Anyone raising this to "medium"/"always" is undoing that decision.
        max_request_body_size="never",
        # No stack-frame LOCALS either — and this one is the reason the line above is not enough
        # on its own. sentry-sdk defaults `include_local_variables=True`, so every frame in a
        # traceback arrives with its local variables attached. `resolve_invitation(raw_token)` and
        # `accept_invitation(raw_token=...)` hold the token in a local literally named
        # `raw_token`; the SDK's EventScrubber matches exact lower-cased keys against its denylist,
        # which contains "token" but NOT "raw_token", so it passes straight through. The same is
        # true of any local holding a password in the auth views. Turning the whole feature off is
        # the only guarantee that survives someone renaming a variable.
        #
        # The cost is real — no local values in a traceback — and worth paying: this app's bugs are
        # arithmetic, and the arithmetic inputs are already in the audit log.
        include_local_variables=False,
    )
    sentry_sdk.set_tag("service", service)
    return True
